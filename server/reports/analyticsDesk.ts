import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import { canonical, type Registry } from "../extensions/extensions.ts";
import type { Holds } from "../workspace/holds.ts";
import type { ToolReads } from "../extensions/toolReads.ts";
import {
  remoteAnalytics,
  validGateway,
  type AnalyticsCatalog,
  type AnalyticsConnection,
} from "../extensions/remoteAnalytics.ts";

type Host = AnalyticsConnection & { account: string };
export function configuredAnalytics(o: Office): Host | undefined {
  const field = (suffix: string) =>
    process.env["COMPANYOS_" + o.toUpperCase() + "_ANALYTICS_" + suffix] ?? "";
  if (field("DESK") !== "1") return;
  return {
    office: o,
    account: field("ACCOUNT"),
    employee: field("EMPLOYEE"),
    id: field("ID"),
    endpoint: field("ENDPOINT"),
    token: field("TOKEN"),
    property: field("PROPERTY"),
    nonce: field("NONCE"),
    publisher: field("PUBLISHER"),
  };
}
const sampleSend: typeof fetch = async (_, init) => {
  const msg = JSON.parse(String(init?.body));
  if (msg.method === "notifications/initialized")
    return new Response(null, { status: 202 });
  const result =
    msg.method === "initialize"
      ? {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "Practice gateway", version: "1" },
        }
      : msg.method === "tools/list"
        ? {
            tools: [
              {
                name: "analytics_summary",
                inputSchema: {
                  type: "object",
                  properties: { property: { type: "string" } },
                  required: ["property"],
                  additionalProperties: false,
                },
                annotations: { readOnlyHint: true },
              },
              {
                name: "publish_report",
                inputSchema: {
                  type: "object",
                  properties: {},
                  additionalProperties: false,
                },
                annotations: { readOnlyHint: false },
              },
            ],
          }
        : {
            content: [],
            structuredContent: {
              property: msg.params.arguments.property,
              metrics: ["5", "4", "3", "2"],
            },
          };
  return Response.json({ jsonrpc: "2.0", id: msg.id, result });
};
const command = z
  .object({
    op: z.enum(["inspect", "read"]),
    id: z.string().min(1).max(64),
    hash: z.string().length(64),
    binding: z.string().length(64),
    ticket: z.string().uuid().optional(),
  })
  .strict();
type Scope = {
  office: Office;
  id: string;
  hash: string;
  stamp: string;
  expires: number;
};
type Job = Scope & { abort: AbortController };
export class AnalyticsDesk {
  private secret = randomBytes(32);
  private tickets = new Map<string, Scope & { digest: string }>();
  private jobs = new Set<Job>();
  private tails = new Map<string, Promise<void>>();
  constructor(
    private registry: Registry,
    private reads: ToolReads,
    private holds: Holds,
    readonly sample: boolean,
    private config: (o: Office) => Host | undefined = configuredAnalytics,
    private send: typeof fetch = fetch,
  ) {}
  private resolve(office: Office, id: string, hash: string) {
    const app = this.registry
      .list(office)
      .installed.find((x) => x.spec.id === id && x.hash === hash);
    if (
      !app?.enabled ||
      !app.publisher ||
      !app.property ||
      app.spec.tool !== "analytics_report"
    )
      throw Error("Refresh the signed Analytics grant.");
    const { employee, property, publisher } = app;
    const host = this.sample
      ? {
          office,
          id,
          nonce: hash,
          employee,
          property,
          publisher,
          endpoint: "https://practice.invalid/mcp",
          token: "sample",
          account: "Practice account",
        }
      : this.config(office);
    if (
      !host ||
      host.office !== office ||
      host.id !== id ||
      host.employee !== employee ||
      host.nonce !== hash ||
      host.property !== property ||
      host.publisher !== publisher ||
      !host.token ||
      !/^[a-zA-Z0-9 .@_-]{1,80}$/.test(host.account) ||
      !validGateway(host)
    )
      throw Error(
        "Ask your operator to bind this installation to its read-only gateway.",
      );
    const company = this.holds.state(office),
      person = this.holds.employee(office, employee);
    if (company.held || person.held)
      throw Error("Resume this office and employee before reading.");
    const stamp = createHmac("sha256", this.secret)
      .update(canonical([host, company.revision, person.revision]))
      .digest("hex");
    return { host, stamp };
  }
  describe(o: Office) {
    return this.registry
      .list(o)
      .installed.filter((x) => x.enabled && x.spec.tool === "analytics_report")
      .map((x) => {
        const company = this.holds.state(o).held;
        if (company || this.holds.employee(o, x.employee).held)
          return {
            id: x.spec.id,
            paused: true,
            error: company
              ? "Resume the office in Run controls to inspect this connection."
              : "Resume the assigned employee in Team to inspect this connection.",
          };
        try {
          const { host, stamp } = this.resolve(o, x.spec.id, x.hash);
          return {
            id: x.spec.id,
            binding: stamp,
            sample: this.sample,
            account: host.account,
            origin: new URL(host.endpoint).origin,
          };
        } catch (e) {
          return {
            id: x.spec.id,
            error:
              e instanceof Error && e.constructor === Error
                ? e.message
                : "Check the gateway configuration.",
          };
        }
      });
  }
  private valid(s: Scope) {
    try {
      return (
        s.expires > Date.now() &&
        this.resolve(s.office, s.id, s.hash).stamp === s.stamp
      );
    } catch {
      return false;
    }
  }
  reconcile(all = false, jobsOnly = false) {
    if (!jobsOnly)
      for (const [id, t] of this.tickets)
        if (all || !this.valid(t)) this.tickets.delete(id);
    for (const job of this.jobs) if (all || !this.valid(job)) job.abort.abort();
  }
  async act(office: Office, raw: unknown, cancel: AbortSignal) {
    const { id, hash, op, ticket, binding } = command.parse(raw);
    this.reconcile();
    const { host, stamp } = this.resolve(office, id, hash);
    if (binding !== stamp)
      throw Error("Connection changed. Refresh Extensions.");
    const grant = ticket ? this.tickets.get(ticket) : undefined;
    if (
      op === "read" &&
      (!grant ||
        grant.office !== office ||
        grant.id !== id ||
        grant.hash !== hash ||
        grant.stamp !== stamp)
    )
      throw Error(
        "Inspect the tools again. The prior review is no longer valid.",
      );
    if (op === "inspect" && ticket) throw Error("Start a new inspection.");
    if ([...this.jobs].filter((x) => x.office === office).length >= 4)
      throw Error("Four checks are already waiting. Try again shortly.");
    if (ticket) this.tickets.delete(ticket);
    const abort = new AbortController(),
      expires = Math.min(Date.now() + 15000, grant?.expires ?? Infinity);
    const job = { office, id, hash, stamp, expires, abort };
    const signal = AbortSignal.any([
      abort.signal,
      cancel,
      AbortSignal.timeout(Math.max(0, expires - Date.now())),
    ]);
    this.jobs.add(job);
    const key = JSON.stringify([office, id]);
    const before = this.tails.get(key) ?? Promise.resolve();
    const check = () => {
      if (signal.aborted || !this.valid(job))
        throw Error("Access changed or timed out. Inspect again.");
    };
    const start = (async () => {
      check();
      let catalog: AnalyticsCatalog | undefined;
      const value = await this.reads.read(
        office,
        host.employee,
        id,
        "analytics_report",
        signal,
        async (ctx) => {
          const result = await remoteAnalytics(
            this.registry,
            office,
            host.employee,
            id,
            () => {
              check();
              return host;
            },
            (...args) => {
              check();
              ctx.check();
              return (this.sample ? sampleSend : this.send)(...args);
            },
            ctx.signal,
            grant
              ? { digest: grant.digest }
              : { inspect: (c) => (catalog = c) },
          );
          check();
          return { metrics: result, operation: ctx.operation };
        },
        { before, purpose: op, binding: stamp, validate: check },
      );
      check();
      if (op === "read")
        return {
          untrusted: true,
          operation: value.operation,
          account: host.account,
          property: host.property,
          metrics: value.metrics,
          sample: this.sample,
        };
      if (!catalog) throw Error("No tool list received.");
      const permit = catalog.tools.some((t) => t.allowed)
        ? randomUUID()
        : undefined;
      const until = Date.now() + 120000;
      if (permit) {
        if (this.tickets.size >= 100)
          this.tickets.delete(this.tickets.keys().next().value!);
        this.tickets.set(permit, {
          id,
          office,
          hash,
          stamp,
          expires: until,
          digest: catalog.digest,
        });
      }
      return { catalog, ticket: permit, until };
    })();
    const tail = start.then(
      () => {},
      () => {},
    );
    this.tails.set(key, tail);
    try {
      return await start;
    } finally {
      this.jobs.delete(job);
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}
