import { assignmentSnapshot } from "../team/capacity.ts";
import type { Runner } from "../runtime/runner.ts";
import type { Office } from "../../src/contracts.ts";
import { z } from "zod";
const request = z.object({
  person: z.string(),
  minutes: z.union([
    z.literal(0),
    z.literal(5),
    z.literal(15),
    z.literal(60),
    z.literal(240),
  ]),
  delegate: z
    .object({ manager: z.string().min(1), confirm: z.literal(true) })
    .strict()
    .optional(),
  decision: z.enum(["keep-off", "restart"]).optional(),
  revision: z.number().int().nonnegative(),
});
// No catch-up burst. A delegated check always waits a full interval after a late tick.
function nextHeartbeat(now: number, openWork: boolean) {
  const minutes = openWork ? 60 : 240;
  return { minutes, due: now + minutes * 60000 };
}
export class Heartbeats {
  checkManager?: (
    o: Office,
    manager: string,
    now: number,
    since: number,
  ) => string;

  constructor(private r: Runner) {
    r.db
      .exec(`CREATE TABLE IF NOT EXISTS manager_check_starts(office TEXT,person TEXT,since INTEGER,PRIMARY KEY(office,person));
 CREATE TABLE IF NOT EXISTS employee_checks(office TEXT,person TEXT,revision INTEGER,minutes INTEGER,due INTEGER,checked INTEGER,report TEXT,PRIMARY KEY(office,person));
 CREATE TABLE IF NOT EXISTS heartbeat_delegations(
 office TEXT NOT NULL, person TEXT NOT NULL, manager TEXT NOT NULL, granted INTEGER NOT NULL,
 changed INTEGER, previous INTEGER, PRIMARY KEY(office,person));
 CREATE TRIGGER IF NOT EXISTS revoke_check_on_stop AFTER UPDATE OF minutes ON employee_checks WHEN NEW.minutes=0 BEGIN
 DELETE FROM heartbeat_delegations WHERE office=NEW.office AND person=NEW.person;
 END;
 CREATE TRIGGER IF NOT EXISTS revoke_check_on_delete AFTER DELETE ON employee_checks BEGIN
 DELETE FROM heartbeat_delegations WHERE office=OLD.office AND person=OLD.person;
 END;
 CREATE TABLE IF NOT EXISTS heartbeat_reviews(
 office TEXT,person TEXT,revision INTEGER,checked INTEGER NOT NULL,
 due INTEGER,minutes INTEGER,missed INTEGER,decided INTEGER,restart INTEGER,
 PRIMARY KEY(office,person,revision));
 CREATE TRIGGER IF NOT EXISTS consume_heartbeat AFTER INSERT ON employee_checks BEGIN
 DELETE FROM proposed_heartbeats WHERE office=NEW.office AND person=NEW.person;
 END;
 CREATE INDEX IF NOT EXISTS check_due ON employee_checks(due) WHERE minutes>0`);
  }
  list(o: Office) {
    return Object.fromEntries(
      this.r.db
        .prepare(
          `WITH timers AS (
           SELECT *,0 AS proposed FROM employee_checks WHERE office=?
           UNION ALL SELECT office,person,0,0,0,0,'',minutes FROM proposed_heartbeats WHERE office=?
          )
          SELECT t.*,d.manager,d.granted,d.changed,d.previous,r.revision AS incident,r.missed,r.due AS original,r.minutes AS cadence,r.decided,r.restart
          FROM timers t LEFT JOIN heartbeat_delegations d ON t.office=d.office AND t.person=d.person LEFT JOIN heartbeat_reviews r ON r.office=t.office AND r.person=t.person AND
          r.revision=(SELECT MAX(revision) FROM heartbeat_reviews WHERE office=t.office AND person=t.person AND revision<=t.revision)`,
        )
        .all(o, o)
        .map((x) => {
          const pending = x.incident === x.revision && x.decided === null;
          // Older releases only stored the warning. Never invent timestamps or totals.
          const legacy =
            !x.minutes && String(x.report).includes("Review before restarting");
          const missed = x.missed == null ? null : Number(x.missed);
          return [
            String(x.person),
            {
              delegation: x.manager
                ? {
                    manager: String(x.manager),
                    granted: Number(x.granted),
                    paused: this.r.holds.employee(o, String(x.manager)).held,
                    changed: x.changed == null ? undefined : Number(x.changed),
                    previous:
                      x.previous == null ? undefined : Number(x.previous),
                  }
                : undefined,
              ...(x.proposed ? { proposed: Number(x.proposed) } : {}),
              review:
                pending || legacy
                  ? {
                      checked: Number(x.checked),
                      due: pending ? Number(x.original) : null,
                      minutes: pending ? Number(x.cadence) : null,
                      missed: pending ? missed : null,
                    }
                  : undefined,
              lastDecision:
                x.decided != null && !legacy
                  ? {
                      at: Number(x.decided),
                      minutes: Number(x.restart),
                      missed,
                    }
                  : undefined,
              minutes: Number(x.minutes),
              revision: Number(x.revision),
              due: Number(x.due),
              checked: Number(x.checked),
              report: String(x.report),
            },
          ];
        }),
    );
  }
  save(o: Office, input: unknown, now = Date.now()) {
    const { person, minutes, revision, decision, delegate } =
      request.parse(input);
    if (!this.r.team.get(o).employees.some((p) => p.id === person && p.active))
      throw Error("Select an active employee.");
    if (
      minutes === 5 &&
      (!this.checkManager ||
        !this.r.team
          .get(o)
          .employees.some(
            (e) => e.active && e.id === person && e.role === "Manager",
          ))
    )
      throw Error("Five-minute recovery checks require the active manager.");
    const db = this.r.db;
    db.exec("SAVEPOINT save_heartbeat");
    try {
      const current = this.list(o)[person];
      if ((current?.revision ?? 0) !== revision)
        throw Error("Heartbeat changed. Refresh before saving.");
      if (
        delegate &&
        (minutes !== 60 ||
          delegate.manager === person ||
          !this.r.team
            .get(o)
            .employees.some(
              (e) =>
                e.active && e.role === "Manager" && e.id === delegate.manager,
            ) ||
          this.r.holds.employee(o, delegate.manager).held)
      )
        throw Error("Choose the active manager and an hourly first check.");
      if (current?.review) {
        if (decision !== (minutes ? "restart" : "keep-off"))
          throw Error("Review the missed heartbeat first.");
        const saved = db
          .prepare(
            `INSERT INTO heartbeat_reviews(office,person,revision,checked,decided,restart)
        VALUES(?,?,?,?,?,?) ON CONFLICT(office,person,revision) DO UPDATE SET
        decided=excluded.decided,restart=excluded.restart WHERE heartbeat_reviews.decided IS NULL`,
          )
          .run(o, person, revision, current.checked, now, minutes);
        if (!saved.changes) throw Error("This review has already closed.");
        db.prepare(
          "UPDATE employee_checks SET report=? WHERE office=? AND person=? AND revision=?",
        ).run(
          minutes
            ? "Missed checks skipped. Timer restarted."
            : "Missed checks skipped. Timer kept off.",
          o,
          person,
          revision,
        );
      } else if (decision) throw Error("No missed heartbeat to review.");
      const res = this.r.db
        .prepare(
          `INSERT INTO employee_checks(office,person,revision,minutes,due,checked,report)
 SELECT ?,?,?,?,?,0,'' WHERE ?=0 OR EXISTS(SELECT 1 FROM employee_checks WHERE office=? AND person=? AND revision=?)
 ON CONFLICT(office,person) DO UPDATE SET revision=excluded.revision,minutes=excluded.minutes,due=excluded.due WHERE employee_checks.revision=?`,
        )
        .run(
          o,
          person,
          revision + 1,
          minutes,
          minutes ? now + minutes * 60000 : 0,
          revision,
          o,
          person,
          revision,
          revision,
        );
      if (!res.changes)
        throw Error("Heartbeat changed. Refresh before saving.");
      db.prepare(
        "DELETE FROM heartbeat_delegations WHERE office=? AND person=?",
      ).run(o, person);
      if (delegate)
        db.prepare(
          "INSERT INTO heartbeat_delegations(office,person,manager,granted) VALUES(?,?,?,?)",
        ).run(o, person, delegate.manager, now);
      if (minutes === 5)
        db.prepare(
          "INSERT OR REPLACE INTO manager_check_starts VALUES(?,?,?)",
        ).run(o, person, now);
      else
        db.prepare(
          "DELETE FROM manager_check_starts WHERE office=? AND person=?",
        ).run(o, person);
      db.exec("RELEASE save_heartbeat");
    } catch (e) {
      db.exec("ROLLBACK TO save_heartbeat; RELEASE save_heartbeat");
      throw e;
    }
  }
  tick(now = Date.now()) {
    const db = this.r.db;
    const due = db
      .prepare(
        "SELECT * FROM employee_checks WHERE minutes>0 AND due<=? ORDER BY due",
      )
      .all(now);
    let total = 0;
    for (const row of due) {
      const o = String(row.office) as Office;
      if (
        this.r.holds.state(o).held ||
        this.r.holds.recovery.blocked(o, "heartbeat", String(row.person)) ||
        this.r.holds.employee(o, String(row.person)).held
      )
        continue;
      db.exec("BEGIN IMMEDIATE");
      try {
        if (
          this.r.holds.state(o).held ||
          this.r.holds.recovery.blocked(o, "heartbeat", String(row.person)) ||
          this.r.holds.employee(o, String(row.person)).held
        ) {
          db.exec("ROLLBACK");
          continue;
        }
        const grant = db
          .prepare(
            "SELECT manager FROM heartbeat_delegations WHERE office=? AND person=?",
          )
          .get(o, row.person);
        const manager = grant && String(grant.manager);
        const departed =
          !!manager &&
          !this.r.team
            .get(o)
            .employees.some(
              (e) => e.active && e.id === manager && e.role === "Manager",
            );
        if (manager && !departed && this.r.holds.employee(o, manager).held) {
          db.exec("ROLLBACK");
          continue;
        }
        const active = this.r.team
          .get(o)
          .employees.some((p) => p.active && p.id === row.person);
        const elapsed = now - Number(row.due),
          period = Number(row.minutes) * 60000,
          missed = Math.floor(elapsed / period);
        const isManagerRecovery =
          Number(row.minutes) === 5 &&
          !manager &&
          !!this.checkManager &&
          this.r.team
            .get(o)
            .employees.some(
              (e) => e.active && e.role === "Manager" && e.id === row.person,
            );
        const stop =
          !active || departed || (elapsed >= 86400000 && !isManagerRecovery);
        let minutes = Number(row.minutes),
          due =
            isManagerRecovery && elapsed >= 86400000
              ? now + 300000
              : Number(row.due) + (missed + 1) * period;
        let report = !active
          ? "Employee inactive. Check disabled."
          : departed
            ? "Manager changed. Delegated check disabled."
            : "More than a day late. Review before restarting.";
        if (!stop) {
          const snapshot = assignmentSnapshot(this.r, o, String(row.person));
          report = snapshot.line;
          if (isManagerRecovery && this.checkManager) {
            const start = db
              .prepare(
                "SELECT since FROM manager_check_starts WHERE office=? AND person=?",
              )
              .get(o, row.person);
            if (start)
              report = this.checkManager(
                o,
                String(row.person),
                now,
                Number(start.since),
              );
          }
          if (manager) {
            ({ minutes, due } = nextHeartbeat(now, snapshot.busy));
            report += snapshot.busy
              ? " · Manager rule set hourly checks for open work."
              : " · Manager rule set the next check in four hours.";
          }
          if (missed)
            report +=
              missed === 1
                ? " · 1 missed check combined"
                : " · " + missed + " missed checks combined";
        }
        const changed = Number(
          db
            .prepare(
              "UPDATE employee_checks SET checked=?,report=?,due=?,minutes=?,revision=revision+? WHERE office=? AND person=? AND revision=? AND due=?",
            )
            .run(
              now,
              report,
              stop ? 0 : due,
              stop ? 0 : minutes,
              Number(stop || minutes !== row.minutes),
              o,
              row.person,
              row.revision,
              row.due,
            ).changes,
        );
        if (changed && manager && !stop && minutes !== row.minutes)
          db.prepare(
            "UPDATE heartbeat_delegations SET changed=?,previous=? WHERE office=? AND person=?",
          ).run(now, row.minutes, o, row.person);
        if (changed && active && !departed && stop) {
          db.prepare(
            "INSERT INTO heartbeat_reviews(office,person,revision,checked,due,minutes,missed) VALUES(?,?,?,?,?,?,?)",
          ).run(
            o,
            row.person,
            Number(row.revision) + 1,
            now,
            row.due,
            row.minutes,
            missed + 1,
          );
        }
        total += changed;
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    }
    return total;
  }
}
