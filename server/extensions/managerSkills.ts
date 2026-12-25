import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Office } from "../../src/contracts.ts";
import type { Registry } from "./extensions.ts";
import type { Staff } from "../team/staff.ts";
import { matches } from "../../src/extensions/permissionMatch.ts";
export { matches } from "../../src/extensions/permissionMatch.ts";
import { z } from "zod";

export function policySchema(db: DatabaseSync) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS manager_permissions(office TEXT,id TEXT,employee TEXT,specialty TEXT,pin TEXT,token TEXT UNIQUE,PRIMARY KEY(office,id,employee));
 CREATE TABLE IF NOT EXISTS manager_permission_history(office TEXT,id TEXT,employee TEXT,pin TEXT,token TEXT PRIMARY KEY,reason TEXT,at INTEGER);
 CREATE TRIGGER IF NOT EXISTS archive_manager_permission BEFORE DELETE ON manager_permissions WHEN NOT EXISTS (SELECT 1 FROM manager_permission_history WHERE token=OLD.token) BEGIN
 INSERT OR IGNORE INTO manager_permission_history VALUES(OLD.office,OLD.id,OLD.employee,OLD.pin,OLD.token,'invalidated',unixepoch());
 END;
 CREATE TRIGGER IF NOT EXISTS invalidate_manager_install AFTER INSERT ON extensions BEGIN
 DELETE FROM manager_permissions WHERE office=NEW.office AND id=NEW.id;
 END;
 CREATE TRIGGER IF NOT EXISTS invalidate_manager_edit AFTER UPDATE ON extensions BEGIN
 DELETE FROM manager_permissions WHERE (office=OLD.office AND id=OLD.id) OR (office=NEW.office AND id=NEW.id);
 END;
 CREATE TRIGGER IF NOT EXISTS invalidate_manager_roster_replace AFTER INSERT ON staff_rosters BEGIN
 DELETE FROM manager_permissions WHERE office=NEW.office;
 END;
 CREATE TRIGGER IF NOT EXISTS invalidate_manager_remove AFTER DELETE ON extensions BEGIN
 DELETE FROM manager_permissions WHERE office=OLD.office AND id=OLD.id;
 END;
 CREATE TRIGGER IF NOT EXISTS invalidate_manager_share AFTER INSERT ON checklist_shares BEGIN
 DELETE FROM manager_permissions WHERE office=NEW.office AND id=NEW.id AND employee=NEW.employee;
 END;
 CREATE TRIGGER IF NOT EXISTS invalidate_manager_person AFTER UPDATE OF body ON staff_rosters BEGIN
 DELETE FROM manager_permissions WHERE office=NEW.office AND NOT EXISTS(
 SELECT 1 FROM json_each(NEW.body,'$.employees') e WHERE json_extract(e.value,'$.id')=manager_permissions.employee
 AND json_extract(e.value,'$.active')=1 AND json_extract(e.value,'$.role')='Researcher'
 AND coalesce(json_extract(e.value,'$.specialty'),'')=manager_permissions.specialty);
 END;`);
}
const allow = z
  .object({
    op: z.literal("allow"),
    employee: z.string(),
    id: z.string(),
    pin: z.string(),
    confirm: z.literal(true),
  })
  .strict();
const revoke = z
  .object({ op: z.literal("revoke"), token: z.string().uuid() })
  .strict();
export type Permission = {
  id: string;
  pin: string;
  employee: string;
  token: string;
  title: string;
  version: string;
  installed: boolean;
};
export class ManagerSkills {
  constructor(
    private db: DatabaseSync,
    private team: Staff,
    private reg: Registry,
  ) {}
  private snapshot(o: Office) {
    const lib = this.reg.list(o);
    return {
      lib,
      choices: this.reg.access(o, lib).choices,
      people: this.team.get(o).employees,
    };
  }
  private eligible(
    o: Office,
    id: string,
    employee: string,
    pin: string,
    snapshot = this.snapshot(o),
  ) {
    const person = snapshot.people.find(
      (p) => p.id === employee && p.active && p.role === "Researcher",
    );
    if (!person) return;
    const lib = snapshot.lib;
    const choice = snapshot.choices.find((x) => x.id === id);
    const installed = lib.installed.find((x) => x.spec.id === id);
    if (
      !choice ||
      !matches(choice, choice.title) ||
      choice.revision !== pin ||
      choice.permission !== "sample.read" ||
      choice.users.includes(employee) ||
      (installed &&
        (!installed.enabled ||
          installed.bundle ||
          installed.source ||
          installed.spec.tool !== "local_checklist"))
    )
      return;
    return { person, choice };
  }
  list(o: Office) {
    const rows = this.db
      .prepare(
        "SELECT * FROM manager_permissions WHERE office=? ORDER BY rowid",
      )
      .all(o);
    if (!rows.length) return [];
    const snapshot = this.snapshot(o);
    return rows.flatMap((row) => {
      const id = String(row.id),
        employee = String(row.employee),
        pin = String(row.pin);
      const current = this.eligible(o, id, employee, pin, snapshot);
      if (!current) return [];
      const { title, version, installed } = current.choice;
      return [
        {
          id,
          employee,
          pin,
          title,
          version,
          installed,
          token: String(row.token),
        },
      ];
    });
  }
  change(o: Office, input: unknown) {
    const a = z.union([allow, revoke]).parse(input);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (a.op === "revoke") {
        this.db
          .prepare(
            "INSERT INTO manager_permission_history SELECT office,id,employee,pin,token,'revoked',unixepoch() FROM manager_permissions WHERE office=? AND token=?",
          )
          .run(o, a.token);
        if (
          !this.db
            .prepare(
              "DELETE FROM manager_permissions WHERE office=? AND token=?",
            )
            .run(o, a.token).changes
        )
          throw Error("Approval changed. Reload the library.");
      } else {
        const current = this.eligible(o, a.id, a.employee, a.pin);
        if (!current)
          throw Error(
            "Check the specialist and approved local checklist again.",
          );
        if (
          !this.db
            .prepare(
              "INSERT OR IGNORE INTO manager_permissions VALUES(?,?,?,?,?,?)",
            )
            .run(
              o,
              a.id,
              a.employee,
              current.person.specialty || "",
              a.pin,
              randomUUID(),
            ).changes
        )
          throw Error("Already approved. Reload the library.");
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  // Called in the same transaction as the manager's assignment.
  consume(
    o: Office,
    token: string,
    employee: string,
    goal: string,
    task: string,
  ) {
    if (!this.db.isTransaction)
      throw Error("Expected an assignment transaction.");
    const p = this.list(o).find(
      (x) => x.token === token && x.employee === employee,
    );
    if (!p || !matches(p, goal, task)) return;
    const lib = this.reg.list(o);
    this.db
      .prepare(
        "INSERT INTO manager_permission_history VALUES(?,?,?,?,?,'consumed',unixepoch())",
      )
      .run(o, p.id, p.employee, p.pin, p.token);
    if (p.installed) {
      this.reg.apply(o, {
        kind: "share",
        id: p.id,
        hash: p.pin,
        employee,
        confirm: true,
      });
    } else {
      const spec = lib.catalog.find(
        (x) => x.id === p.id && x.tool === "local_checklist",
      );
      if (!spec) throw Error("No approved local checklist.");
      this.reg.apply(o, { kind: "install", employee, spec });
    }
    return {
      permission: p,
      reason: matches(p, goal, task),
      nonce: this.reg.check(o, p.id, employee).nonce,
    };
  }
}
