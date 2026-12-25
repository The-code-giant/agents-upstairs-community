import { candidates } from "../../sdk/knowledge/recall.ts";
import type { Office } from "../../src/contracts.ts";
import type { Conversations } from "../conversation/conversations.ts";
import { Vault, screenNote } from "../workspace/vault.ts";
import type { Project } from "../projects/projects.ts";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
const entry = z.object({
  scope: z.enum(["person", "department", "project", "owner", "preference"]),
  target: z.string().min(1).max(100),
  days: z.number().int().min(1).max(3650).optional(),
  text: z.string().trim().min(2).max(800),
});
const change = z
  .object({
    kind: z.literal("previewNoteCorrection"),
    id: z.string().uuid(),
    text: entry.shape.text,
  })
  .strict();
const confirmation = change.extend({
  kind: z.literal("correctNote"),
  confirm: z.literal(true),
  digest: z.string().length(64),
});
export class Notebook {
  constructor(readonly c: Conversations) {
    c.r.db.exec(
      "CREATE TABLE IF NOT EXISTS notebook(office TEXT,id TEXT,scope TEXT,target TEXT,note TEXT,PRIMARY KEY(office,id))",
    );
    c.r.db
      .exec(`CREATE TABLE IF NOT EXISTS department_keys(office TEXT,name TEXT,id TEXT,PRIMARY KEY(office,name));
      CREATE TABLE IF NOT EXISTS note_origins(office TEXT,id TEXT,prior TEXT,PRIMARY KEY(office,id,prior),FOREIGN KEY(office,id) REFERENCES notebook(office,id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS note_scope(office TEXT,id TEXT,department TEXT,at INTEGER,expires INTEGER,source TEXT,PRIMARY KEY(office,id),FOREIGN KEY(office,id) REFERENCES notebook(office,id) ON DELETE CASCADE);
      INSERT OR IGNORE INTO department_keys SELECT DISTINCT office,department,lower(hex(randomblob(16))) FROM reporting WHERE department!='';
      INSERT OR IGNORE INTO note_scope SELECT n.office,n.id,k.id,NULL,NULL,'Legacy note' FROM notebook n LEFT JOIN department_keys k ON n.scope='department' AND k.office=n.office AND k.name=n.target;`);
  }
  all(o: Office) {
    this.c.r.db
      .prepare(
        "DELETE FROM notebook WHERE office=? AND id IN (SELECT id FROM note_scope WHERE office=? AND expires<=?)",
      )
      .run(o, o, Date.now());
    return this.c.r.db
      .prepare(
        "SELECT n.id,n.scope,n.target,n.note,s.at,s.expires,s.source,s.department FROM notebook n JOIN note_scope s USING(office,id) WHERE n.office=? ORDER BY n.rowid DESC",
      )
      .all(o) as {
      id: string;
      scope: string;
      target: string;
      note: string;
      at: number | null;
      expires: number | null;
      source: string;
      department: string | null;
    }[];
  }
  edit(o: Office, input: unknown, source = "Owner note") {
    const db = this.c.r.db;
    const remove = z.object({ remove: z.string().uuid() }).safeParse(input);
    if (remove.success) {
      db.prepare("DELETE FROM notebook WHERE office=? AND id=?").run(
        o,
        remove.data.remove,
      );
      return;
    }
    const a = entry.parse(input);
    screenNote(a.text);
    const department =
      a.scope === "department"
        ? db
            .prepare("SELECT id FROM department_keys WHERE office=? AND name=?")
            .get(o, a.target)?.id
        : null;
    const ok =
      a.scope === "preference"
        ? a.target === o
        : a.scope === "owner"
          ? a.target === "owner"
          : a.scope === "person"
            ? this.c.people(o).some((e) => e.id === a.target)
            : a.scope === "department"
              ? department
              : db
                  .prepare("SELECT 1 FROM projects WHERE office=? AND id=?")
                  .get(o, a.target);
    if (!ok) throw Error("Choose an active memory destination.");
    const id = randomUUID();
    db.exec("SAVEPOINT scoped_note");
    try {
      db.prepare("INSERT INTO notebook VALUES(?,?,?,?,?)").run(
        o,
        id,
        a.scope,
        a.target,
        a.text,
      );
      db.prepare("INSERT INTO note_scope VALUES(?,?,?,?,?,?)").run(
        o,
        id,
        department ?? null,
        Date.now(),
        a.days ? Date.now() + a.days * 86400000 : null,
        a.scope === "preference" ? "Founder preference" : source,
      );
      db.exec("RELEASE scoped_note");
      return id;
    } catch (e) {
      db.exec("ROLLBACK TO scoped_note; RELEASE scoped_note");
      throw e;
    }
  }
  preview(o: Office, input: unknown) {
    const { id, text } = change.parse(input);
    screenNote(text);
    const db = this.c.r.db;
    const note = this.all(o).find((n) => n.id === id);
    if (
      !note ||
      !["Owner note", "Founder preference", "Owner handover"].includes(note.source) ||
      note.note.trim() === text
    )
      throw Error("Choose a current note and change its text.");
    if (
      note.scope === "department" &&
      (!note.department ||
        db
          .prepare("SELECT id FROM department_keys WHERE office=? AND name=?")
          .get(o, note.target)?.id !== note.department)
    )
      throw Error("This department is no longer available.");
    const chats = db
      .prepare(
        `SELECT DISTINCT d.id FROM dialogue d JOIN work w ON w.office=d.office AND w.event='talk-'||d.id
      JOIN json_each(w.body,'$.sources') refs WHERE d.office=? AND refs.value=? AND json_extract(w.body,'$.employee')=d.person AND d.state='Answered' AND d.reply IS NOT NULL ORDER BY d.id`,
      )
      .all(o, id);
    const steps = db
      .prepare(
        `SELECT p.id,json_extract(r.value,'$.event') event FROM projects p,json_each(p.body,'$.receipts') r,json_each(r.value,'$.memory') m WHERE p.office=? AND m.value=? ORDER BY p.id,event`,
      )
      .all(o, id);
    const copies = db
      .prepare(
        `SELECT k.id FROM knowledge k LEFT JOIN knowledge_life l USING(office,id)
      WHERE k.office=? AND (l.expires IS NULL OR l.expires>?) AND lower(k.source) IN
      (SELECT 'owner guidance '||? UNION SELECT 'owner guidance '||prior FROM note_origins WHERE office=? AND id=?) ORDER BY k.id`,
      )
      .all(o, Date.now(), id, o, id);
    const digest = createHash("sha256")
      .update(JSON.stringify([o, note, text, chats, steps, copies]))
      .digest("hex");
    return {
      chats: chats.length,
      projects: new Set(steps.map((r) => r.id)).size,
      copies: copies.length,
      digest,
    };
  }
  correct(o: Office, input: unknown) {
    const { id, text, digest } = confirmation.parse(input);
    const db = this.c.r.db;
    db.exec("SAVEPOINT correct_note");
    try {
      if (
        this.preview(o, { kind: "previewNoteCorrection", id, text }).digest !==
        digest
      )
        throw Error(
          "This note or its usage changed. Review the correction again.",
        );
      const old = this.all(o).find((n) => n.id === id);
      if (!old) throw Error("Note expired.");
      const next = this.edit(
        o,
        { scope: old.scope, target: old.target, text },
        old.source,
      );
      if (!next) throw Error("Note unavailable.");
      db.prepare("UPDATE note_scope SET expires=? WHERE office=? AND id=?").run(
        old.expires,
        o,
        next,
      );
      db.prepare(
        "INSERT INTO note_origins SELECT office,?,prior FROM note_origins WHERE office=? AND id=? UNION SELECT ?,?,?",
      ).run(next, o, id, o, next, id);
      db.prepare("DELETE FROM notebook WHERE office=? AND id=?").run(o, id);
      db.exec("RELEASE correct_note");
    } catch (e) {
      db.exec("ROLLBACK TO correct_note; RELEASE correct_note");
      throw e;
    }
  }
  visible(o: Office, id: string, project?: string) {
    if (!this.c.people(o).some((e) => e.id === id)) return [];
    const db = this.c.r.db;
    const department = db
      .prepare(
        "SELECT k.id FROM reporting r JOIN department_keys k ON k.office=r.office AND k.name=r.department WHERE r.office=? AND r.id=?",
      )
      .get(o, id)?.id;
    const row =
      project &&
      db
        .prepare("SELECT body FROM projects WHERE office=? AND id=?")
        .get(o, project);
    const p: Project | undefined = row
      ? JSON.parse(String(row.body))
      : undefined;
    const member =
      p &&
      p.state !== "Canceled" &&
      (p.manager === id ||
        p.actor === id ||
        p.tickets.some((t) => t.employee === id || t.reviewers?.includes(id)));
    return this.all(o)
      .filter((n) => !n.source.startsWith("Reviewed revision · "))
      .filter((n) =>
        n.scope === "preference"
          ? n.target === o
          : n.scope === "person"
            ? n.target === id
            : n.scope === "department"
              ? !!department && department === n.department
              : n.scope === "project" && member && n.target === project,
      );
  }
  recall(o: Office, id: string, q: string, project?: string) {
    if (!this.c.people(o).some((e) => e.id === id)) return [];
    const rows = this.visible(o, id, project);
    const shared = new Vault(this.c.r.lab)
      .matching(o, q)
      .map((n) => ({ id: n.id, note: n.text, scope: "company" }));
    const allowed = new Map([...rows, ...shared].map((n) => [n.id, n]));
    const ids = candidates(
      q,
      [...allowed.values()].map((n) => ({ id: n.id, text: n.note })),
    );
    return ids.map((reference) => {
      const n = allowed.get(reference)!;
      return { scope: n.scope, reference, text: n.note.slice(0, 480) };
    });
  }
}
