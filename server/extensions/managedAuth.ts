import { NativeAuth } from "./nativeAuth.ts";
import { randomBytes } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  renameSync,
  lstatSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import { boundedJson } from "../runtime/bounded.ts";
import { authorizationOrigin } from "./authorizationOrigin.ts";

const nonce = () => randomBytes(32).toString("base64url");
const random = z.string().regex(/^[\w-]{43}$/);
const grant = z.object({
  office: z.string(),
  manager: z.string(),
  id: z.string(),
  ref: random,
  secret: random,
  metadata: z.unknown().optional(),
  revoking: z.boolean().optional(),
});
type Grant = z.infer<typeof grant>;
type Pending = Grant & {
  until: number;
  epoch: string;
  busy: boolean;
  error?: string;
};
const access = z.object({
  accessToken: z
    .string()
    .min(8)
    .max(8192)
    .regex(/^[!-~]+$/),
  expiresAt: z.number().int().positive(),
});
const failed = "Sign-in did not finish. Try connecting again.";
const unavailable =
  "Could not renew access. Retry or disconnect and sign in again.";
export function installedAuth(
  root: string,
  allowed: (o: Office, m: string) => boolean,
  epoch: (o: Office, m: string) => string,
) {
  if (!authorizationOrigin) return new NativeAuth(root, allowed, epoch);
  return new ManagedAuth(authorizationOrigin, root, allowed, epoch);
}
export class ManagedAuth {
  readonly native = false;
  private flows = new Map<string, Pending>();
  private records: Grant[] = [];
  private errors = new Map<string, string>();
  private providers = new Set<string>();
  private nextCheck = 0;
  private checking?: Promise<void>;
  private file: string;
  constructor(
    public readonly origin: string,
    root: string,
    private allowed: (o: Office, m: string) => boolean,
    private epoch: (o: Office, m: string) => string,
    private http: typeof fetch = fetch,
    private now = Date.now,
  ) {
    const u = new URL(origin);
    if (u.origin !== origin || u.protocol !== "https:" || u.port)
      throw Error("Invalid connection service origin");
    this.file = join(root, "private-connections.json");
    const stat = lstatSync(this.file, { throwIfNoEntry: false });
    if (stat) {
      if (
        !stat.isFile() ||
        stat.size > 4 * 1024 * 1024 ||
        stat.uid !== process.getuid?.() ||
        stat.mode & 0o077
      )
        throw Error("Protect the office connection file before opening it.");
      this.records = z
        .object({ origin: z.literal(origin), records: z.array(grant) })
        .parse(JSON.parse(readFileSync(this.file, "utf8"))).records;
    }
  }
  private save(records: Grant[]) {
    const tmp = this.file + "." + nonce();
    const data = JSON.stringify({ origin: this.origin, records });
    if (Buffer.byteLength(data) > 4 * 1024 * 1024)
      throw Error("Connection store full");
    writeFileSync(tmp, data, { flag: "wx", mode: 0o600, flush: true });
    try {
      renameSync(tmp, this.file);
    } catch (e) {
      unlinkSync(tmp);
      throw e;
    }
    this.records = records;
  }
  private async call(path: string, body?: object) {
    const r = await this.http(this.origin + path, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(body ? 18000 : 4000),
    });
    if (!r.ok) {
      void r.body?.cancel().catch(() => {});
      throw Error(r.status === 401 ? "revoked" : "unavailable");
    }
    return boundedJson(r, 32768);
  }
  async discover() {
    if (this.checking) return this.checking;
    if (this.nextCheck > this.now()) return;
    this.checking = (async () => {
      try {
        this.providers = new Set(
          z
            .array(z.string())
            .max(128)
            .parse((await this.call("/providers")).providers),
        );
        this.nextCheck = this.now() + 300000;
        for (const g of this.records.filter((g) => g.revoking))
          void this.revoke(g).catch(() => {});
      } catch {
        this.nextCheck = this.now() + 15000;
      }
    })().finally(() => {
      this.checking = undefined;
    });
    return this.checking;
  }
  enabled(id: string) {
    return this.providers.has(id);
  }
  grants(o: Office) {
    return this.records
      .filter((g) => g.office === o && !g.revoking)
      .map((g) => ({
        id: g.id,
        manager: g.manager,
        ref: g.ref,
        metadata: g.metadata,
        error: this.errors.get(g.ref),
      }));
  }
  private current(o: Office, id: string) {
    for (const [state, p] of this.flows) {
      if (p.until <= this.now()) {
        this.flows.delete(state);
        continue;
      }
      if (p.office === o && p.id === id) return p;
    }
  }
  pending(o: Office, id: string) {
    const p = this.current(o, id);
    return p ? { manager: p.manager, error: p.error } : undefined;
  }
  private valid(p: Pending) {
    const o = p.office as Office;
    return (
      this.current(o, p.id) === p &&
      !p.error &&
      this.allowed(o, p.manager) &&
      this.epoch(o, p.manager) === p.epoch
    );
  }
  async start(
    o: Office,
    manager: string,
    id: string,
    port: number,
    metadata?: unknown,
  ) {
    const prior = this.current(o, id);
    if (
      !this.enabled(id) ||
      !this.allowed(o, manager) ||
      (prior && !prior.error) ||
      this.grants(o).some((g) => g.manager === manager && g.id === id)
    )
      throw Error(failed);
    if (prior)
      for (const [k, row] of this.flows)
        if (row === prior) this.flows.delete(k);
    const state = nonce(),
      secret = nonce();
    const p: Pending = {
      office: o,
      manager,
      id,
      metadata,
      secret,
      ref: nonce(),
      until: this.now() + 600000,
      epoch: this.epoch(o, manager),
      busy: true,
    };
    this.flows.set(state, p);
    try {
      const { authorizationUrl } = await this.call("/start", {
        id,
        secret,
        state,
        port,
      });
      const url = new URL(authorizationUrl);
      if (
        !this.valid(p) ||
        url.origin !== this.origin ||
        url.pathname !== "/authorize" ||
        url.password ||
        url.username ||
        !random.safeParse(url.searchParams.get("state")).success
      )
        throw Error();
      p.busy = false;
      return url.href;
    } catch {
      this.flows.delete(state);
      throw Error(failed);
    }
  }
  async callback(
    params: URLSearchParams,
    activate: (o: Office, m: string, id: string) => Promise<void>,
  ) {
    const state = params.get("state") ?? "",
      p = this.flows.get(state);
    if (!p || p.busy || !this.valid(p) || params.getAll("state").length !== 1)
      return false;
    p.busy = true;
    const { id, secret, manager } = p,
      o = p.office as Office;
    try {
      if (params.has("error") || params.getAll("ticket").length !== 1)
        throw Error();
      const ticket = random.parse(params.get("ticket"));
      const token = access.parse(
        await this.call("/claim", { id, secret, ticket }),
      );
      if (token.expiresAt <= this.now() || !this.valid(p)) throw Error();
      const record = grant.parse(p);
      this.save([...this.records, record]);
      await activate(o, manager, id);
      if (!this.valid(p) || !this.records.includes(record)) throw Error();
      this.flows.delete(state);
      return true;
    } catch {
      p.error = failed;
      try {
        await this.disconnect(o, manager, id, p.ref);
      } catch {}
      if (!this.current(o, id) && p.until > this.now())
        this.flows.set(state, p);
      return false;
    }
  }
  async access(o: Office, manager: string, id: string) {
    const row = this.records.find(
      (g) =>
        !g.revoking && g.office === o && g.id === id && g.manager === manager,
    );
    if (!row || !this.allowed(o, manager)) throw Error(unavailable);
    const before = this.epoch(o, manager);
    try {
      const token = access.parse(
        await this.call("/access", { id, secret: row.secret }),
      );
      if (
        !this.records.includes(row) ||
        !this.allowed(o, manager) ||
        before !== this.epoch(o, manager) ||
        token.expiresAt <= this.now()
      )
        throw Error();
      this.errors.delete(row.ref);
      return token;
    } catch (e) {
      this.errors.set(
        row.ref,
        e instanceof Error && e.message === "revoked"
          ? "Access was revoked. Disconnect and sign in again."
          : unavailable,
      );
      throw Error(unavailable);
    }
  }
  private async revoke(row: Grant) {
    const res = await this.call("/revoke", { id: row.id, secret: row.secret });
    if (res.ok !== true) throw Error();
    this.save(this.records.filter((g) => g.ref !== row.ref));
    this.errors.delete(row.ref);
  }
  async disconnect(o: Office, manager: string, id: string, ref?: string) {
    const match = (g: Grant) =>
      g.office === o &&
      g.id === id &&
      g.manager === manager &&
      (!ref || ref === g.ref);
    const row = this.records.find(match);
    let target = row;
    for (const [k, p] of this.flows)
      if (match(p)) {
        target ??= grant.parse(p);
        this.flows.delete(k);
      }
    if (!target) return;
    const closing = { ...target, revoking: true };
    this.save([...this.records.filter((g) => g.ref !== closing.ref), closing]);
    try {
      await this.revoke(closing);
    } catch {
      this.nextCheck = 0;
      throw Error(
        "Local access ended. Remote disconnection will retry when Tools opens.",
      );
    }
  }
}
