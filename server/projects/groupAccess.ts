import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { canonical } from "../extensions/manifest.ts";
import type { Office } from "../../src/contracts.ts";
import type { Registry } from "../extensions/extensions.ts";
import type { Staff } from "../team/staff.ts";
import { z } from "zod";

export function groupSchema(db: DatabaseSync) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS reporting(office TEXT,id TEXT,department TEXT,lead TEXT,PRIMARY KEY(office,id));
 CREATE TABLE IF NOT EXISTS checklist_origins(nonce TEXT PRIMARY KEY,kind TEXT NOT NULL,target TEXT NOT NULL);
 CREATE TRIGGER IF NOT EXISTS clear_checklist_origin AFTER DELETE ON checklist_shares BEGIN
 DELETE FROM checklist_origins WHERE nonce=OLD.nonce;
 END;
 CREATE TRIGGER IF NOT EXISTS checklist_transfer AFTER UPDATE OF department ON reporting WHEN NEW.department IS NOT OLD.department BEGIN
 DELETE FROM checklist_shares WHERE office=OLD.office AND employee=OLD.id AND nonce IN (SELECT nonce FROM checklist_origins WHERE kind='department');
 END;
 CREATE TRIGGER IF NOT EXISTS checklist_departure AFTER DELETE ON reporting BEGIN
 DELETE FROM checklist_shares WHERE office=OLD.office AND employee=OLD.id AND nonce IN (SELECT nonce FROM checklist_origins WHERE kind='department');
 END;
 CREATE TRIGGER IF NOT EXISTS checklist_membership AFTER UPDATE OF body ON staff_rosters BEGIN
 DELETE FROM checklist_shares WHERE office=NEW.office AND EXISTS (
 SELECT 1 FROM checklist_origins g WHERE g.nonce=checklist_shares.nonce AND NOT EXISTS (
 SELECT 1 FROM json_each(NEW.body,'$.employees') e WHERE json_extract(e.value,'$.id')=checklist_shares.employee
 AND json_extract(e.value,'$.active')=1 AND json_extract(e.value,'$.role')='Researcher'
 AND (g.kind!='role' OR coalesce(nullif(json_extract(e.value,'$.specialty'),''),'Researcher')=g.target)));
 END;`);
}
const spec = z
  .object({
    id: z.string(),
    hash: z.string(),
    kind: z.enum(["company", "department", "role"]),
    target: z.string(),
    confirm: z.literal(true).optional(),
    digest: z.string().optional(),
  })
  .strict();
export class GroupChanged extends Error {
  constructor() {
    super(
      "Access or team changed. Reload the library and review the group again.",
    );
  }
}
export class GroupAccess {
  constructor(
    private db: DatabaseSync,
    private team: Staff,
    private registry: Registry,
  ) {}
  private people(o: Office) {
    const rows = this.db
      .prepare("SELECT id,department FROM reporting WHERE office=?")
      .all(o);
    return this.team
      .get(o)
      .employees.filter((x) => x.active)
      .map((p) => ({
        id: p.id,
        name: p.name,
        role: p.specialty || p.role,
        department: String(rows.find((r) => r.id === p.id)?.department || ""),
        eligible: p.role === "Researcher",
      }));
  }
  choices(o: Office) {
    const people = this.people(o);
    return {
      departments: [
        ...new Set(people.map((p) => p.department).filter(Boolean)),
      ].sort(),
      roles: [
        ...new Set(people.filter((p) => p.eligible).map((p) => p.role)),
      ].sort(),
    };
  }
  preview(o: Office, input: unknown) {
    const a = spec.parse(input);
    const app = this.registry.list(o).installed.find((x) => x.spec.id === a.id);
    if (
      !app?.enabled ||
      app.spec.tool !== "local_checklist" ||
      app.hash !== a.hash
    )
      throw new GroupChanged();
    if (a.kind === "company" ? a.target !== "" : !a.target)
      throw new GroupChanged();
    const people = this.people(o).filter(
      (p) => a.kind === "company" || p[a.kind] === a.target,
    );
    if (!people.length) throw new GroupChanged();
    const review = people.map((p) => ({
      ...p,
      status: !p.eligible
        ? "Ineligible"
        : p.id === app.employee
          ? "Primary"
          : app.shares.some((s) => s.employee === p.id)
            ? "Already assigned"
            : "Add",
    }));
    const digest = createHash("sha256")
      .update(
        canonical([
          o,
          a.kind,
          a.target,
          app.hash,
          app.spec,
          app.shares,
          review,
        ]),
      )
      .digest("hex");
    return { review, digest };
  }
  apply(o: Office, input: unknown) {
    const a = spec.parse(input);
    if (!a.confirm || !a.digest) throw new GroupChanged();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const { review, digest } = this.preview(o, input);
      const add = review.filter((p) => p.status === "Add");
      if (!add.length || digest !== a.digest) throw new GroupChanged();
      for (const p of add) {
        const nonce = randomUUID();
        this.db
          .prepare("INSERT INTO checklist_shares VALUES(?,?,?,?,?)")
          .run(o, a.id, p.id, a.hash, nonce);
        this.db
          .prepare("INSERT INTO checklist_origins VALUES(?,?,?)")
          .run(nonce, a.kind, a.target);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}
