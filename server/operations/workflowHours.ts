import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const schema = z
  .object({
    enabled: z.boolean(),
    start: time,
    end: time,
    zone: z
      .string()
      .min(1)
      .max(96)
      .regex(/^[A-Za-z][A-Za-z0-9_+./-]*$/),
    revision: z.number().int().min(0).safe(),
  })
  .strict()
  .refine((x) => x.start !== x.end);
export type Hours = z.infer<typeof schema>;
export class HoursError extends Error {}
export function isQuiet(rule: Hours, at = Date.now()) {
  const clock = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: rule.zone,
  }).format(at);
  return (
    rule.enabled &&
    (rule.start < rule.end
      ? clock >= rule.start && clock < rule.end
      : clock >= rule.start || clock < rule.end)
  );
}
export class WorkflowHours {
  constructor(private db: DatabaseSync) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS workflow_hours(office TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL)",
    );
  }
  read(o: string) {
    const row = this.db
      .prepare("SELECT body FROM workflow_hours WHERE office=?")
      .get(o);
    const rule: Hours = row
      ? schema.parse(JSON.parse(String(row.body)))
      : {
          enabled: false,
          start: "18:00",
          end: "09:00",
          zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
          revision: 0,
        };
    return { ...rule, quiet: rule.enabled && isQuiet(rule) };
  }
  save(o: string, input: unknown) {
    let rule: Hours;
    try {
      rule = schema.parse(input);
      isQuiet(rule);
    } catch {
      throw new HoursError("Use two different times and a valid time zone.");
    }
    const next = { ...rule, revision: rule.revision + 1 };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.read(o).revision !== rule.revision)
        throw new HoursError(
          "Quiet hours changed. Reload before editing again.",
        );
      this.db
        .prepare("INSERT OR REPLACE INTO workflow_hours VALUES(?,?,?)")
        .run(o, next.revision, JSON.stringify(next));
      this.db
        .prepare(
          "INSERT INTO journal(office,at,actor,action,ref) VALUES(?,?,'Owner',?,?)",
        )
        .run(
          o,
          Date.now(),
          rule.enabled
            ? "Automatic workflow quiet hours set"
            : "Automatic workflow quiet hours off",
          JSON.stringify(next),
        );
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}
