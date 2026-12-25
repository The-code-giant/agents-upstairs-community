import { RecoveryQueue } from "./recoveryQueue.ts";
import { installDevices, waiting } from "./deviceSchema.ts";
import type { DatabaseSync } from "node:sqlite";

// Append-only so a stop immediately followed by resume still fences old work.
export class Holds {
  readonly recovery: RecoveryQueue;
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS execution_holds(
 revision INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL,
 held INTEGER NOT NULL, changed INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS hold_scope ON execution_holds(scope,revision);
 CREATE TABLE IF NOT EXISTS emergency_stops(
   revision INTEGER PRIMARY KEY REFERENCES execution_holds(revision),
   reviewed_revision INTEGER UNIQUE REFERENCES execution_holds(revision)
 )`);
    installDevices(db);
    this.recovery = new RecoveryQueue(db);
  }
  current(scope: string) {
    const row = this.db
      .prepare(
        "SELECT * FROM execution_holds WHERE scope=? ORDER BY revision DESC LIMIT 1",
      )
      .get(scope);
    return {
      scope,
      revision: Number(row?.revision ?? 0),
      held: !!row?.held,
      changed: Number(row?.changed ?? 0),
    };
  }
  state(office: string) {
    const global = this.current("*"),
      local = this.current(office);
    return {
      global,
      local,
      held: global.held || local.held,
      revision: Math.max(global.revision, local.revision),
    };
  }
  employee(office: string, employee: string) {
    return this.current("employee:" + JSON.stringify([office, employee]));
  }
  requireAvailable(office: string, employee: string) {
    if (this.employee(office, employee).held)
      throw Error(
        "Employee paused. Resume them in Team or choose an available teammate.",
      );
  }
  running(scope: string) {
    if (scope.startsWith("employee:")) {
      const [office, employee] = JSON.parse(scope.slice(9));
      return Number(
        this.db
          .prepare(
            "SELECT count(*) n FROM work WHERE office=? AND json_extract(body,'$.employee')=? AND json_extract(body,'$.state')='Running'",
          )
          .get(office, employee)?.n,
      );
    }
    return Number(
      this.db
        .prepare(
          "SELECT count(*) n FROM work WHERE (?='*' OR office=?) AND json_extract(body,'$.state')='Running'",
        )
        .get(scope, scope)?.n,
    );
  }
  private hasWorkers() {
    return !!this.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='worker_claims'",
      )
      .get();
  }
  // The claim is for a local result. Its closure never proves an external process stopped.
  evidence(scope: string) {
    const current = this.current(scope);
    if (!current.held) return [];
    const revision = this.incident(scope)?.stopRevision ?? current.revision;
    const workers = this.hasWorkers();
    const rows = this.db
      .prepare(
        `SELECT t.office,t.kind,t.reference,t.acknowledged,
      v.pending,v.revoked${workers ? ",c.ended,c.outcome,c.seen" : ""}
      FROM stop_targets t
      LEFT JOIN verifiers v ON t.kind='Verifier' AND v.office=t.office AND v.fingerprint=t.reference
      ${workers ? "LEFT JOIN worker_claims c ON t.kind='Worker' AND c.office=t.office AND c.handle=t.reference" : ""}
      WHERE t.revision=? AND (?='*' OR t.office=?) ORDER BY t.office,t.kind,t.reference`,
      )
      .all(revision, scope, scope);
    return rows.map((row) => {
      const state =
        row.kind === "Verifier"
          ? row.acknowledged
            ? "Signed stop"
            : row.revoked
              ? "Access revoked"
              : row.pending === revision
                ? "Pending"
                : row.pending
                  ? "Newer stop pending"
                  : "Unconfirmed"
          : row.ended
            ? String(row.outcome).startsWith("Interrupted")
              ? "Unconfirmed"
              : "Result closed"
            : Number(row.seen) > Date.now() - 30000
              ? "Pending"
              : "Unconfirmed";
      return {
        office: String(row.office),
        kind: String(row.kind),
        reference: String(row.reference).slice(0, 10),
        state,
      };
    });
  }
  incident(scope: string) {
    const current = this.current(scope);
    if (!current.held) return;
    const row = this.db
      .prepare(
        "SELECT revision,reviewed_revision FROM emergency_stops WHERE revision=? OR reviewed_revision=?",
      )
      .get(current.revision, current.revision);
    if (!row) return;
    return {
      stopRevision: Number(row.revision),
      reviewed: row.reviewed_revision !== null,
    };
  }
  change(
    scope: string,
    held: boolean,
    revision: number,
    action?: "emergency" | "review" | "check" | "release",
    receipt?: string,
    selected?: string[],
  ) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const old = this.current(scope);
      const incident = this.incident(scope);
      if (
        old.revision !== revision ||
        (action && scope.startsWith("employee:")) ||
        ((action === "emergency" || action === "review") && !held)
      )
        throw Error("Refresh controls before changing execution.");
      if (action === "check" || action === "release") {
        if (
          (old.held && !incident?.reviewed) ||
          (action === "check" ? held !== old.held : held) ||
          waiting(this.db, scope) ||
          (old.held && this.running(scope))
        )
          throw Error("Recovery not ready");
        if (action === "check") this.recovery.check(scope, revision, old.held);
        else {
          if (!receipt || !selected) throw Error("Explicit selection required");
          this.recovery.release(scope, revision, old.held, receipt, selected);
        }
        if (action === "check" || !old.held) {
          this.db.exec("COMMIT");
          return;
        }
      } else if (action === "review") {
        if (!incident || incident.reviewed)
          throw Error("No current emergency to review.");
      } else if (action !== "emergency" && (old.held === held || incident)) {
        throw Error("Refresh controls and review any active emergency first.");
      }
      if (!held || action === "review") {
        if (waiting(this.db, scope)) throw Error("Device stop pending");
        if (this.running(scope))
          throw Error("Wait for running jobs to settle before resuming.");
      }
      // 0 releases, 1 requests a stop, 2 retains the pause after an acknowledged
      // emergency. Only a fresh stop (1) should trigger another device challenge.
      const next = this.db
        .prepare(
          "INSERT INTO execution_holds(scope,held,changed) VALUES(?,?,?)",
        )
        .run(
          scope,
          action === "review" ? 2 : Number(held),
          Date.now(),
        ).lastInsertRowid;
      if (
        held &&
        action !== "review" &&
        !scope.startsWith("employee:") &&
        this.hasWorkers()
      ) {
        this.db
          .prepare(
            `INSERT INTO stop_targets(revision,office,kind,reference)
          SELECT ?,office,'Worker',handle FROM worker_claims
          WHERE ended IS NULL AND (?='*' OR office=?)`,
          )
          .run(next, scope, scope);
      }
      if (action === "emergency") {
        if (this.hasWorkers())
          this.db
            .prepare(
              "UPDATE worker_claims SET requested=? WHERE ended IS NULL AND requested IS NULL AND (office=? OR ?='*')",
            )
            .run(Date.now(), scope, scope);
        this.db
          .prepare("INSERT INTO emergency_stops(revision) VALUES(?)")
          .run(next);
      } else if (action === "review") {
        this.db
          .prepare(
            "UPDATE emergency_stops SET reviewed_revision=? WHERE revision=?",
          )
          .run(next, revision);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}
