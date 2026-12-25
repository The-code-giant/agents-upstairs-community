import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { inspectReport } from "../../sdk/reports/report.ts";
import { summary, type Registry } from "../extensions/extensions.ts";
import type { ToolReads } from "../extensions/toolReads.ts";
import type { Holds } from "../workspace/holds.ts";
import type { Office } from "../../src/contracts.ts";
import { boundedJson } from "../runtime/bounded.ts";

const uuid = z.string().uuid();
const install = z
  .object({
    op: z.literal("install"),
    employee: z.string(),
    file: z.unknown(),
    publisher: z.string(),
    digest: z.string(),
    revision: uuid.optional(),
  })
  .strict();
const change = z
  .object({
    op: z.enum(["enable", "disable", "remove", "rollback"]),
    revision: uuid,
  })
  .strict();
type Host = {
  origin: string;
  business: string;
  key: string;
  employee: string;
  nonce: string;
};
function host(o: Office): Host | undefined {
  const field = (suffix: string) =>
    process.env["COMPANYOS_" + o.toUpperCase() + "_CRM_" + suffix] ?? "";
  if (field("REPORT") !== "1") return;
  return {
    origin: process.env.COMPANYOS_CRM_ORIGIN ?? "",
    business: field("NAME"),
    key: field("KEY"),
    employee: field("EMPLOYEE"),
    nonce: field("NONCE"),
  };
}
function newer(a: string, b: string) {
  const next = a.split(".").map(Number),
    old = b.split(".").map(Number);
  const i = next.findIndex((n, j) => n !== old[j]);
  return i !== -1 && next[i] > old[i];
}
export class ReportPacks {
  private secret = randomBytes(32);
  private pending = new Map<
    string,
    { o: Office; revision: string; binding: string; expires: number }
  >();
  constructor(
    private db: DatabaseSync,
    private registry: Registry,
    private reads: ToolReads,
    private holds: Holds,
    private sample: boolean,
    private config = host,
    private send = fetch,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS weekly_reports(office TEXT PRIMARY KEY,employee TEXT,file TEXT,previous TEXT,revision TEXT UNIQUE,enabled INTEGER);
 CREATE TABLE IF NOT EXISTS weekly_publishers(office TEXT,id TEXT,publisher TEXT,PRIMARY KEY(office,id));
 CREATE TABLE IF NOT EXISTS weekly_changes(office TEXT,revision TEXT,action TEXT,digest TEXT,at INTEGER);`);
  }
  private row(o: Office) {
    const row = this.db
      .prepare("SELECT * FROM weekly_reports WHERE office=?")
      .get(o);
    if (!row) return;
    const file = JSON.parse(String(row.file)),
      info = inspectReport(file);
    const previous = row.previous
      ? JSON.parse(String(row.previous))
      : undefined;
    return {
      file,
      info,
      previous,
      employee: String(row.employee),
      revision: String(row.revision),
      enabled: !!row.enabled,
    };
  }
  private connection(o: Office) {
    const row = this.row(o);
    if (!row?.enabled || this.sample) return;
    const c = this.config(o);
    if (
      !c ||
      !c.business.trim() ||
      c.business.length > 100 ||
      !/^([A-Za-z0-9_-]{43})$/.test(c.key) ||
      c.employee !== row.employee
    )
      return;
    try {
      const url = new URL(c.origin);
      if (url.protocol !== "https:" || url.origin !== c.origin) return;
      const grant = this.registry.check(o, "pipeline-summary", row.employee);
      const office = this.holds.state(o),
        person = this.holds.employee(o, row.employee);
      if (
        grant.nonce !== c.nonce ||
        grant.version !== row.info.spec.dependency.version ||
        office.held ||
        person.held
      )
        return;
      const binding = createHmac("sha256", this.secret)
        .update(
          JSON.stringify([
            o,
            row.revision,
            row.info.digest,
            c,
            office.revision,
            person.revision,
          ]),
        )
        .digest("hex");
      return { c, binding, revision: row.revision };
    } catch {
      return;
    }
  }
  view(o: Office) {
    const row = this.row(o);
    if (!row) return null;
    const active = this.registry.canAssign(o, row.employee);
    const dep = this.registry
      .list(o)
      .installed.find((x) => x.spec.id === "pipeline-summary");
    const ready = this.connection(o);
    const granted = !!dep?.enabled && dep.employee === row.employee;
    const status = !active
      ? "Former specialist. Remove this report and reinstall it for an active specialist."
      : !row.enabled
        ? "Report off. Enable it to see the practice draft."
        : this.sample
          ? "Sample workspace. Only fictional data is available."
          : this.holds.state(o).held
            ? "Company paused. Check Run controls before requesting a read."
            : this.holds.employee(o, row.employee).held
              ? "Specialist paused. Check their profile in Team."
              : !granted
                ? "Grant CRM pipeline summary to this specialist for real counts."
                : !ready
                  ? "CRM host setup needed. Check the business and current grant with your operator."
                  : "CRM configured. Each read requires your approval.";
    return {
      status,
      signedFile: row.file === "starter" ? undefined : JSON.stringify(row.file),
      revision: row.revision,
      employee: row.employee,
      active,
      info: row.info,
      enabled: row.enabled,
      previous: row.previous
        ? inspectReport(row.previous).spec.version
        : undefined,
      granted,
      sample: this.sample,
      resource: ready
        ? { business: ready.c.business, origin: ready.c.origin }
        : undefined,
    };
  }
  act(o: Office, raw: unknown) {
    const parsed = z.union([install, change]).safeParse(raw);
    if (!parsed.success)
      throw Error("Check the report selection and try again.");
    const a = parsed.data;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const old = this.row(o);
      if (a.revision !== old?.revision)
        throw Error("Report changed. Refresh Extensions.");
      const rev = randomUUID();
      if (a.op === "install") {
        const info = inspectReport(a.file);
        if (
          info.publisher !== a.publisher ||
          info.digest !== a.digest ||
          !this.registry.canAssign(o, a.employee)
        )
          throw Error("Verify the publisher, report and specialist.");
        if (
          old &&
          (old.employee !== a.employee ||
            old.info.spec.id !== info.spec.id ||
            !newer(info.spec.version, old.info.spec.version))
        )
          throw Error(
            "Choose a newer version of the same report for this specialist, or remove the current report.",
          );
        const pin = this.db
          .prepare(
            "SELECT publisher FROM weekly_publishers WHERE office=? AND id=?",
          )
          .get(o, info.spec.id);
        if (pin && pin.publisher !== info.publisher)
          throw Error("Publisher changed. Check the signing key.");
        this.db
          .prepare("INSERT OR IGNORE INTO weekly_publishers VALUES(?,?,?)")
          .run(o, info.spec.id, info.publisher);
        this.db
          .prepare("INSERT OR REPLACE INTO weekly_reports VALUES(?,?,?,?,?,0)")
          .run(
            o,
            a.employee,
            JSON.stringify(a.file),
            old ? JSON.stringify(old.file) : null,
            rev,
          );
      } else if (!old) throw Error("Install a report first.");
      else if (a.op === "remove")
        this.db.prepare("DELETE FROM weekly_reports WHERE office=?").run(o);
      else if (a.op === "rollback") {
        if (!old.previous) throw Error("No earlier version.");
        this.db
          .prepare(
            "UPDATE weekly_reports SET file=previous,previous=NULL,revision=?,enabled=0 WHERE office=?",
          )
          .run(rev, o);
      } else {
        const on = a.op === "enable";
        if (
          on === old.enabled ||
          (on && !this.registry.canAssign(o, old.employee))
        )
          throw Error("Check the specialist and report status.");
        this.db
          .prepare(
            "UPDATE weekly_reports SET enabled=?,revision=? WHERE office=?",
          )
          .run(+on, rev, o);
      }
      this.db
        .prepare("INSERT INTO weekly_changes VALUES(?,?,?,?,?)")
        .run(o, rev, a.op, (this.row(o) ?? old)!.info.digest, Date.now());
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  review(o: Office, revision: unknown) {
    const now = Date.now(),
      ready = this.connection(o);
    if (!ready || ready.revision !== revision)
      throw Error("Review the CRM connection and specialist first.");
    for (const [k, v] of this.pending)
      if (v.expires <= now || v.o === o) this.pending.delete(k);
    if (this.pending.size >= 128) throw Error("Too many pending reviews.");
    const ticket = randomUUID(),
      expires = now + 120000;
    this.pending.set(ticket, {
      o,
      revision: ready.revision,
      binding: ready.binding,
      expires,
    });
    return {
      ticket,
      expires,
      origin: ready.c.origin,
      business: ready.c.business,
      revision: ready.revision,
    };
  }
  async read(o: Office, ticket: unknown, signal: AbortSignal) {
    const approval =
      typeof ticket === "string" ? this.pending.get(ticket) : undefined;
    if (!approval || approval.o !== o) throw Error("Request a fresh review.");
    this.pending.delete(String(ticket));
    const validate = () => {
      const current = this.connection(o);
      if (
        !current ||
        approval.binding !== current.binding ||
        approval.expires <= Date.now()
      )
        throw Error("Report permission changed or expired.");
      return current.c;
    };
    const c = validate();
    const counts = await this.reads.read(
      o,
      c.employee,
      "pipeline-summary",
      "pipeline_leads",
      signal,
      (ctx) =>
        summary(this.registry, o, c.employee, c.business, async () => {
          ctx.check();
          const response = await this.send(c.origin + "/api/business-agent", {
            method: "POST",
            redirect: "error",
            headers: {
              authorization: "Bearer " + c.key,
              "content-type": "application/json",
            },
            body: JSON.stringify({ task: "leads", offset: 0 }),
            signal: ctx.signal,
          });
          if (!response.ok) throw Error("CRM unavailable.");
          return boundedJson(response);
        }),
      {
        purpose: "read",
        binding: approval.binding,
        before: Promise.resolve(),
        validate,
      },
    );
    validate();
    return {
      counts,
      revision: approval.revision,
      at: Date.now(),
      business: c.business,
    };
  }
}
