import type { Conversations } from "../conversation/conversations.ts";
import type { Office } from "../../src/contracts.ts";
import { z } from "zod";
const change = z.object({
  department: z.string().trim().min(1).max(42),
  person: z.string(),
  revision: z.number().int().nonnegative(),
});
// A lead is a suggestion for the next hire, never a membership or permission.
export class DepartmentLeads {
  constructor(private c: Conversations) {
    c.r.db
      .exec(`CREATE TABLE IF NOT EXISTS department_leads(office TEXT,department TEXT,person TEXT,revision INTEGER,PRIMARY KEY(office,department));
 CREATE TRIGGER IF NOT EXISTS invalidate_moved_lead AFTER INSERT ON reporting BEGIN
 UPDATE department_leads SET person='',revision=revision+1 WHERE office=NEW.office AND person=NEW.id AND department<>NEW.department;
 END;
 CREATE TRIGGER IF NOT EXISTS invalidate_edited_lead AFTER UPDATE OF department ON reporting BEGIN
 UPDATE department_leads SET person='',revision=revision+1 WHERE office=NEW.office AND person=NEW.id AND department<>NEW.department;
 END;
 CREATE TRIGGER IF NOT EXISTS invalidate_departed_lead AFTER DELETE ON reporting BEGIN
 UPDATE department_leads SET person='',revision=revision+1 WHERE office=OLD.office AND person=OLD.id;
 END;`);
  }
  list(o: Office) {
    return Object.fromEntries(
      this.c.r.db
        .prepare(
          "SELECT department,person,revision FROM department_leads WHERE office=?",
        )
        .all(o)
        .map((d) => [
          String(d.department),
          { person: String(d.person), revision: Number(d.revision) },
        ]),
    );
  }
  set(o: Office, input: unknown) {
    const { department: requested, person, revision } = change.parse(input);
    const db = this.c.r.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      // Retain exact legacy spellings when two older departments differ only by case.
      const matches = db.prepare(
        "SELECT department FROM reporting WHERE office=? AND department=? COLLATE NOCASE UNION SELECT department FROM department_leads WHERE office=? AND department=? COLLATE NOCASE",
      ).all(o, requested, o, requested).map(d => String(d.department));
      const department = matches.length === 1 ? matches[0] : requested;
      const current = db
        .prepare(
          "SELECT revision,person FROM department_leads WHERE office=? AND department=?",
        )
        .get(o, department);
      if (
        Number(current?.revision ?? 0) !== revision ||
        (current?.person ?? "") === person
      )
        throw Error("The lead changed. Reload Team to review.");
      if (
        person &&
        (!this.c.people(o).some((e) => e.id === person) ||
          !db
            .prepare(
              "SELECT 1 FROM reporting WHERE office=? AND department=? AND id=?",
            )
            .get(o, department, person))
      )
        throw Error("Select a current member of this department.");
      db.prepare("INSERT OR IGNORE INTO named_departments VALUES(?,?)").run(
        o,
        department,
      );
      db.prepare("INSERT OR REPLACE INTO department_leads VALUES(?,?,?,?)").run(
        o,
        department,
        person,
        revision + 1,
      );
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}
