import { z } from "zod";
import type { Runner } from "../runtime/runner.ts";
import type { Office } from "../../src/contracts.ts";
import type { Project } from "./projects.ts";

const edit = z
  .object({
    kind: z.literal("taskDeadline"),
    project: z.string().uuid(),
    ticket: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    version: z.number().int().nonnegative(),
    due: z
      .number()
      .int()
      .min(0)
      .max(253402300799999)
      .multipleOf(60000)
      .nullable(),
  })
  .strict();

export class DeadlineConflict extends Error {
  constructor() {
    super("The task or deadline changed. Refresh and review the latest time.");
  }
}
export type Deadline = {
  due: number | null;
  version: number;
  changed: number;
  late: boolean;
  history: { version: number; due: number | null; changed: number }[];
};

// Dates belong to the owner's planning view. Never rewrite a project body or step.
export class TaskDeadlines {
  constructor(private db: Runner["db"]) {
    db.exec(`CREATE TABLE IF NOT EXISTS task_deadlines(
 office TEXT NOT NULL,project TEXT NOT NULL,ticket TEXT NOT NULL,
 version INTEGER NOT NULL,due INTEGER,changed INTEGER NOT NULL,
 PRIMARY KEY(office,project,ticket,version))`);
  }
  forOffice(office: Office, now = Date.now()) {
    const current = new Map<string, Deadline>();
    for (const row of this.db
      .prepare(
        `SELECT project,ticket,version,due,changed FROM (
 SELECT project,ticket,version,due,changed,row_number() OVER (
 PARTITION BY project,ticket ORDER BY version DESC) AS position
 FROM task_deadlines WHERE office=?) WHERE position<=5 ORDER BY project,ticket,version DESC`,
      )
      .all(office)) {
      const due = row.due === null ? null : Number(row.due);
      const key = row.project + "/" + row.ticket;
      const entry = {
        due,
        version: Number(row.version),
        changed: Number(row.changed),
      };
      const latest = current.get(key);
      if (latest) latest.history.push(entry);
      else current.set(key, { ...entry, late: false, history: [entry] });
    }
    return (p: Project) => {
      const deadlines: Record<string, Deadline> = {};
      let lateTasks = 0;
      for (const t of p.tickets) {
        const saved = current.get(p.id + "/" + t.id);
        if (!saved) continue;
        const late =
          saved.due !== null &&
          saved.due <= now &&
          !t.accepted &&
          p.state !== "Complete" &&
          p.state !== "Canceled";
        deadlines[t.id] = { ...saved, late };
        if (late) lateTasks++;
      }
      return { deadlines, lateTasks };
    };
  }
  set(office: Office, raw: unknown) {
    const a = edit.parse(raw);
    const args = [office, a.project, a.ticket] as const;
    const last = this.db
      .prepare(
        "SELECT version,due FROM task_deadlines WHERE office=? AND project=? AND ticket=? ORDER BY version DESC LIMIT 1",
      )
      .get(...args);
    if (Number(last?.version ?? 0) !== a.version) throw new DeadlineConflict();
    if ((last?.due ?? null) === a.due)
      throw Error("Choose a different task deadline.");
    // Check both revisions in the same statement, even on first write and after clearing.
    const result = this.db
      .prepare(
        `INSERT INTO task_deadlines(office,project,ticket,version,due,changed)
 SELECT ?,?,?,?,?,? WHERE EXISTS (
 SELECT 1 FROM projects p,json_each(p.body,'$.tickets') t
 WHERE p.office=? AND p.id=? AND p.revision=? AND json_extract(t.value,'$.id')=?
 AND coalesce(json_extract(t.value,'$.accepted'),0)=0
 AND json_extract(p.body,'$.state') NOT IN ('Canceled','Complete'))
 AND coalesce((SELECT max(version) FROM task_deadlines WHERE office=? AND project=? AND ticket=?),0)=?`,
      )
      .run(
        ...args,
        a.version + 1,
        a.due,
        Date.now(),
        office,
        a.project,
        a.revision,
        a.ticket,
        ...args,
        a.version,
      );
    if (!result.changes) throw new DeadlineConflict();
  }
}
