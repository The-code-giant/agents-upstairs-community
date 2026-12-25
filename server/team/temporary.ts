import {
  validate,
  fallback,
  preferences,
  type Choices,
} from "../runtime/runSettings.ts";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import type { Runner } from "../runtime/runner.ts";
import { presets } from "../../src/team/specialties.ts";

const rule = z.object({
  settings: preferences.optional(),
  limit: z.number().int().min(0).max(2),
  hours: z.union([z.literal(1), z.literal(4), z.literal(24)]),
  revision: z.number().int().nonnegative(),
});
export class StaffingError extends Error {}
export type Temporary = {
  employee: string;
  name: string;
  settings: Required<Choices>;
  revision: number;
  hours: number;
  expires: number;
  skills: string[];
};
const pending = `json_extract(body,'$.state') IN ('Queued','Running','Budget paused','Waiting for quota')
AND json_extract(body,'$.temporary.employee')=json_extract(body,'$.grant.employees[1]')`;
export function temporaryCount(db: DatabaseSync, o: string) {
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='missions'",
      )
      .get()
  )
    return 0;
  return Number(
    db
      .prepare(
        `SELECT count(*) n FROM missions WHERE office=? AND ${pending} AND json_extract(body,'$.temporary.expires')>?`,
      )
      .get(o, Date.now())!.n,
  );
}
export function temporaryPermission(
  db: DatabaseSync,
  o: Office,
  id: string,
  mission: string,
  event: string,
) {
  return !!db
    .prepare(
      `SELECT 1 FROM missions m JOIN temporary_policy p ON p.office=m.office
 WHERE m.office=? AND m.id=? AND json_extract(body,'$.state')='Running'
 AND json_extract(body,'$.dispatch.event')=? AND json_extract(body,'$.temporary.employee')=?
 AND json_extract(body,'$.grant.generation')='manager'
 AND json_array_length(body,'$.artifacts')=1 AND json_extract(body,'$.grant.employees[1]')=?
 AND json_extract(body,'$.temporary.expires')>? AND p.revision=json_extract(body,'$.temporary.revision') AND p.seats>0`,
    )
    .get(o, mission, event, id, id, Date.now());
}
export class TemporaryStaff {
  constructor(private r: Runner) {
    r.db.exec(
      "CREATE TABLE IF NOT EXISTS temporary_policy(office TEXT PRIMARY KEY,seats INTEGER,hours INTEGER,revision INTEGER,settings TEXT)",
    );
    if (
      !r.db
        .prepare("PRAGMA table_info(temporary_policy)")
        .all()
        .some((row) => row.name === "settings")
    )
      r.db.exec("ALTER TABLE temporary_policy ADD COLUMN settings TEXT");
    r.db.exec(
      `CREATE INDEX IF NOT EXISTS temporary_deadline ON missions(json_extract(body,'$.temporary.expires'),office) WHERE ${pending}`,
    );
  }
  policy(o: Office) {
    const row = this.r.db
      .prepare(
        "SELECT seats,hours,revision,settings FROM temporary_policy WHERE office=?",
      )
      .get(o);
    const roster = this.r.team.get(o);
    const limit = Number(row?.seats ?? 0),
      active = temporaryCount(this.r.db, o);
    const available = Math.max(
      0,
      Math.min(
        limit,
        roster.limit - roster.employees.filter((p) => p.active).length,
      ) - active,
    );
    return {
      settings: {
        ...fallback,
        ...preferences.parse(JSON.parse(String(row?.settings ?? "{}"))),
      },
      limit,
      hours: Number(row?.hours ?? 4),
      revision: Number(row?.revision ?? 0),
      active,
      available,
    };
  }
  configure(o: Office, raw: unknown) {
    const a = rule.parse(raw);
    const db = this.r.db;
    db.exec("BEGIN IMMEDIATE");
    let events: string[] = [];
    try {
      const prev = this.policy(o);
      if (prev.revision !== a.revision)
        throw new StaffingError("The hiring policy changed. Reload Team.");
      const settings = {
        ...fallback,
        ...(a.limit ? validate(a.settings ?? prev.settings) : prev.settings),
      };
      if (
        prev.limit === a.limit &&
        prev.hours === a.hours &&
        JSON.stringify(settings) === JSON.stringify(prev.settings)
      )
        throw new StaffingError("Choose a different limit first.");
      db.prepare(
        "INSERT OR REPLACE INTO temporary_policy(office,seats,hours,revision,settings) VALUES(?,?,?,?,?)",
      ).run(o, a.limit, a.hours, a.revision + 1, JSON.stringify(settings));
      events = this.hold(o, Date.now(), true);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    for (const event of events) this.r.stop(o, event);
  }
  private hold(o: Office, now: number, all = false) {
    return this.r.db
      .prepare(
        `UPDATE missions SET body=json_set(body,'$.state','Needs reassignment','$.temporary.ended',?)
 WHERE office=? AND ${pending} AND (? OR json_extract(body,'$.temporary.expires')<=?)
 RETURNING json_extract(body,'$.dispatch.event') event`,
      )
      .all(all ? "Policy changed" : "Time expired", o, Number(all), now)
      .flatMap((row) => (typeof row.event === "string" ? [row.event] : []));
  }
  expire(now = Date.now()) {
    for (const row of this.r.db
      .prepare(
        `SELECT DISTINCT office FROM missions WHERE ${pending} AND json_extract(body,'$.temporary.expires')<=?`,
      )
      .all(now)) {
      const o = String(row.office) as Office;
      for (const event of this.hold(o, now)) this.r.stop(o, event);
    }
  }
  offer(o: Office, title: string) {
    const policy = this.policy(o);
    if (!policy.limit) return;
    if (!policy.available)
      throw new StaffingError(
        "No temporary seat is free. Use the current team or wait for a seat.",
      );
    return {
      settings: policy.settings,
      name: title + " specialist",
      revision: policy.revision,
      hours: policy.hours,
      skills: [...presets.Review, ...presets.Research],
    };
  }
}
