import { recordUse } from "./packageUse.ts";
import type { DatabaseSync } from "node:sqlite";
import { randomUUID, createHash } from "node:crypto";
import { Holds } from "../workspace/holds.ts";
import type { Office } from "../../src/contracts.ts";
import type { Registry, Manifest } from "./extensions.ts";

type Tool = Manifest["tool"];
type Grant = ReturnType<Registry["check"]>;
type ReadContext = {
  readonly run: string;
  readonly operation: string;
  readonly signal: AbortSignal;
  readonly check: () => void;
};
type ReadGate = {
  before: Promise<void>;
  purpose: "inspect" | "read";
  binding: string;
  validate: () => void;
};
type Receipt = {
  run: string;
  operation: string;
  employee: string;
  action: Tool | "analytics_inspect";
  resource: string;
  started: number;
  state: string;
};
export class ToolReads {
  private holds: Holds;
  private closed = new AbortController();
  private pending = new Set<Promise<unknown>>();
  async drain() {
    this.closed.abort();
    await Promise.allSettled([...this.pending]);
  }
  constructor(
    private db: DatabaseSync,
    private registry: Registry,
  ) {
    this.holds = new Holds(db);
    db.exec(`CREATE TABLE IF NOT EXISTS tool_reads(office TEXT,run TEXT PRIMARY KEY,operation TEXT UNIQUE,employee TEXT,action TEXT,resource TEXT,started INTEGER,state TEXT,proof TEXT);
 CREATE INDEX IF NOT EXISTS recent_reads ON tool_reads(office,started DESC)`);
  }
  recent(office: Office) {
    return this.db
      .prepare(
        `SELECT run,operation,employee,action,resource,started,CASE WHEN state IN ('Reading','Queued') AND started<=? THEN 'Interrupted' ELSE state END state FROM tool_reads WHERE office=? ORDER BY started DESC,rowid DESC LIMIT 20`,
      )
      .all(Date.now() - 15000, office) as Receipt[];
  }
  async read<T>(
    office: Office,
    employee: string,
    id: string,
    action: Tool,
    cancel: AbortSignal,
    request: (ctx: ReadContext, grant: Readonly<Grant>) => Promise<T>,
    gate?: ReadGate,
  ) {
    this.closed.signal.throwIfAborted();
    const result = Promise.resolve().then(() =>
      this.perform(office, employee, id, action, cancel, request, gate),
    );
    this.pending.add(result);
    try {
      return await result;
    } finally {
      this.pending.delete(result);
    }
  }
  private async perform<T>(
    office: Office,
    employee: string,
    id: string,
    action: Tool,
    cancel: AbortSignal,
    request: (ctx: ReadContext, grant: Readonly<Grant>) => Promise<T>,
    gate?: ReadGate,
  ) {
    const run = randomUUID(),
      operation = randomUUID(),
      started = Date.now();
    const signal = AbortSignal.any([
      cancel,
      this.closed.signal,
      AbortSignal.timeout(15000),
    ]);
    const officeRevision = this.holds.state(office).revision;
    const personRevision = this.holds.employee(office, employee).revision;
    const grant = this.registry.check(office, id, employee);
    if (grant.tool !== action) throw Error("Action not granted");
    if (gate && action !== "analytics_report" && !(action === "pipeline_leads" && gate.purpose === "read"))
      throw Error("Unsupported tool inspection");
    const recorded = gate?.purpose === "inspect" ? "analytics_inspect" : action;
    const { nonce } = grant;
    const proof = createHash("sha256")
      .update(
        JSON.stringify([
          office,
          employee,
          run,
          operation,
          recorded,
          gate?.binding,
          id,
          nonce,
          started,
          officeRevision,
          personRevision,
        ]),
      )
      .digest("hex");
    const insert = this.db.prepare(
      "INSERT INTO tool_reads VALUES(?,?,?,?,?,?,?,?,?)",
    );
    insert.run(
      office,
      run,
      operation,
      employee,
      recorded,
      id,
      started,
      gate ? "Queued" : "Reading",
      proof,
    );
    let open = true;
    const check = () => {
      signal.throwIfAborted();
      gate?.validate();
      const o = this.holds.state(office),
        p = this.holds.employee(office, employee);
      if (
        !open ||
        !this.db
          .prepare(
            "SELECT 1 FROM tool_reads WHERE office=? AND run=? AND operation=? AND employee=? AND action=? AND resource=? AND started=? AND proof=? AND state='Reading'",
          )
          .get(
            office,
            run,
            operation,
            employee,
            recorded,
            id,
            started,
            proof,
          ) ||
        Date.now() >= started + 15000 ||
        o.held ||
        p.held ||
        o.revision !== officeRevision ||
        p.revision !== personRevision ||
        this.registry.check(office, id, employee).nonce !== nonce
      )
        throw Error("Read authorization changed");
    };
    const finish = (state: string) => {
      if (
        this.db
          .prepare(
            "UPDATE tool_reads SET state=? WHERE office=? AND run=? AND operation=? AND proof=? AND state='Reading'",
          )
          .run(state, office, run, operation, proof).changes !== 1
      )
        throw Error("Operation changed");
    };
    let queued = !!gate;
    try {
      if (gate) {
        await gate.before;
        signal.throwIfAborted();
        gate.validate();
        if (
          !this.db
            .prepare(
              "UPDATE tool_reads SET state='Reading' WHERE office=? AND operation=? AND proof=? AND state='Queued'",
            )
            .run(office, operation, proof).changes
        )
          throw Error("Queue changed");
        queued = false;
      }
      check();
      const value = await request(
        Object.freeze({ run, operation, check, signal }),
        Object.freeze(grant),
      );
      this.db.exec("BEGIN IMMEDIATE");
      try {
        check();
        finish("Completed");
        if (gate?.purpose !== "inspect") recordUse(this.db, office, id, employee, nonce, "read");
        this.db.exec("COMMIT");
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
      return value;
    } catch (e) {
      this.db
        .prepare(
          "UPDATE tool_reads SET state=? WHERE office=? AND operation=? AND proof=? AND state=?",
        )
        .run(
          queued ? "Cancelled" : "Stopped",
          office,
          operation,
          proof,
          queued ? "Queued" : "Reading",
        );
      throw e;
    } finally {
      open = false;
    }
  }
}
