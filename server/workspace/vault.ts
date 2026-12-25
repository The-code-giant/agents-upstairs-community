import { candidates } from "../../sdk/knowledge/recall.ts";
import { lessonCurrent } from "../knowledge/workMemory.ts";
import { createHash, randomUUID } from "node:crypto";
import type { Lab } from "../lab.ts";
import type { Office } from "../../src/contracts.ts";
import { z } from "zod";
const SAFE_SECRET_PLACEHOLDERS =
  /^(?:none|n\/a|na|null|empty|unset|redacted|omitted|hidden|removed|masked|not\s+(?:set|applicable|provided|required|stored|used))[.,;!?)\]]*$/i;
const DESCRIPTIVE_PROSE = /^[a-z]{1,18}(?:\s+[a-z]{1,18})+[.,;!?)]*$/;
const HEADING_PROSE = /^[A-Za-z][a-z]{0,17}(?:\s+[a-z]{1,17})+[.,;!?)]*$/;
const DESCRIPTIVE_TERMS =
  /\b(?:local|owner|password|reset|flow|policy|management|authentication|auth|prompt|screen|guidance|estimate|budget|count|limit|allocation|usage|quota|allowance|rotation|storage|handling|requirement|check|review|weekly|monthly|daily|runs?)\b/;
const OPAQUE_SECRET =
  /(?:\b(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{8,}\b|[A-Za-z0-9_+/\-=]{24,})/;

export function screenNote(value: string) {
  if (
    /private key|crm_[A-Za-z0-9_-]{43}|sk-[A-Za-z0-9_-]{16,}|bearer\s+\S+|:\/\/[^\s]+:[^\s]+@/i.test(
      value,
    )
  )
    throw Error("Remove credentials before importing");
  const assignment =
    /(?:token|password|secret|api[_-]?key)\s*([:=])[ \t]*([^\r\n]*)/gi;
  for (const match of value.matchAll(assignment)) {
    const sep = match[1];
    const rest = match[2].trim();
    if (!rest) {
      if (sep === "=") throw Error("Remove credentials before importing");
      const after = value.slice(match.index! + match[0].length);
      const nextMatch = after.match(/^\r?\n([^\r\n]*)/);
      if (!nextMatch) continue;
      const nextLine = nextMatch[1].trim();
      if (!nextLine || nextLine.startsWith("#")) continue;
      const lineStart = value.lastIndexOf("\n", match.index!) + 1;
      const isHeadingLine = /^[ \t]*#{1,6}[ \t]+/.test(
        value.slice(lineStart, match.index!),
      );
      if (
        isHeadingLine &&
        !OPAQUE_SECRET.test(nextLine) &&
        (SAFE_SECRET_PLACEHOLDERS.test(nextLine) ||
          (HEADING_PROSE.test(nextLine) &&
            DESCRIPTIVE_TERMS.test(nextLine.toLowerCase())))
      )
        continue;
      throw Error("Remove credentials before importing");
    }
    if (sep === "=") throw Error("Remove credentials before importing");
    if (
      !OPAQUE_SECRET.test(rest) &&
      (SAFE_SECRET_PLACEHOLDERS.test(rest) ||
        (DESCRIPTIVE_PROSE.test(rest) && DESCRIPTIVE_TERMS.test(rest)))
    )
      continue;
    throw Error("Remove credentials before importing");
  }
}
const note = z
  .object({
    source: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[^\x00-\x1f]+$/),
    text: z.string().trim().min(1).max(1250),
  })
  .strict();
const action = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("restore"),
    current: z.string().length(64),
    revision: z.string().length(64),
  }),
  z.object({ kind: z.literal("forget"), id: z.string().length(64) }),
  z.object({
    kind: z.literal("save"),
    draft: note,
    previous: z.string().length(64).optional(),
    until: z.number().int().positive().safe().optional(),
    days: z.number().int().min(1).max(3650).optional(),
  }),
  z.object({ kind: z.literal("search"), q: z.string().max(150) }),
]);
export type Entry = {
  id: string;
  source: string;
  text: string;
  at: string;
  expires?: number;
  previous?: string;
};
export class Vault {
  constructor(private lab: Lab) {
    lab.db.exec(
      "CREATE TABLE IF NOT EXISTS knowledge(office TEXT,id TEXT,source TEXT,text TEXT,at TEXT,PRIMARY KEY(office,id));CREATE TABLE IF NOT EXISTS knowledge_life(office TEXT,id TEXT,previous TEXT,expires INTEGER,PRIMARY KEY(office,id),FOREIGN KEY(office,id) REFERENCES knowledge(office,id) ON DELETE CASCADE);",
    );
    lab.db
      .exec(`CREATE TABLE IF NOT EXISTS note_chain(office TEXT,id TEXT,root TEXT NOT NULL,PRIMARY KEY(office,id),UNIQUE(office,root),FOREIGN KEY(office,id) REFERENCES knowledge(office,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS note_archive(office TEXT,root TEXT,id TEXT,at TEXT,text TEXT,purge INTEGER,expires INTEGER, PRIMARY KEY(office,id));
    INSERT OR IGNORE INTO note_chain SELECT office,id,id FROM knowledge;`);
  }
  private expire(o: Office) {
    const db = this.lab.db;
    db.prepare(
      "DELETE FROM note_archive WHERE office=? AND (purge<=? OR root IN (SELECT c.root FROM note_chain c JOIN knowledge_life l USING(office,id) WHERE c.office=? AND l.expires<=?))",
    ).run(o, Date.now(), o, Date.now());
    db.prepare(
      "DELETE FROM knowledge WHERE office=? AND id IN (SELECT id FROM knowledge_life WHERE office=? AND expires<=?)",
    ).run(o, o, Date.now());
  }
  history(o: Office, current: string) {
    this.expire(o);
    return this.lab.db
      .prepare(
        "SELECT a.id,a.at,a.text,a.purge FROM note_archive a JOIN note_chain c USING(office,root) WHERE c.office=? AND c.id=? ORDER BY a.rowid DESC",
      )
      .all(o, current) as {
      id: string;
      at: string;
      text: string;
      purge: number;
    }[];
  }
  private current(o: Office) {
    this.expire(o);
    return this.lab.db
      .prepare(
        "SELECT k.id,k.source,k.text,k.at,l.previous,l.expires FROM knowledge k LEFT JOIN knowledge_life l ON l.id=k.id AND l.office=k.office WHERE k.office=? ORDER BY k.rowid DESC",
      )
      .all(o) as Entry[];
  }
  codeSource(o: Office, id: string) {
    const entry = this.current(o).find(row => row.id === id);
    if (!entry || !/\.py$/i.test(entry.source) || entry.text.includes("\0")) throw Error();
    screenNote(entry.text);
    return entry;
  }
  browse(o: Office, raw: unknown) {
    const {q, page, shelf} = z.object({
      kind: z.literal("browse"),
      q: z.string().max(150),
      page: z.number().int().min(0).max(1000000),
      shelf: z.enum(["all", "revised", "expiring"]),
    }).strict().parse(raw);
    const terms = q.toLowerCase().trim().split(/\s+/u).filter(Boolean);
    const found = this.current(o).filter(n => {
      const content = (n.source + " " + n.text).toLowerCase();
      return terms.every(term => content.includes(term));
    });
    const groups = {
      all: found,
      revised: found.filter(n => !!n.previous),
      expiring: found.filter(n => !!n.expires).sort((a,b) => a.expires! - b.expires!),
    };
    const size = 20;
    const group = groups[shelf];
    const index = Math.min(page, Math.max(0, Math.ceil(group.length / size) - 1));
    return {page:index, size, counts:{all:found.length,revised:groups.revised.length,expiring:groups.expiring.length},
      rows:group.slice(index*size,(index+1)*size)};
  }
  matching(o: Office, q: string) {
    const rows = this.current(o);
    const byId = new Map(rows.map((n) => [n.id, n]));
    return candidates(q, rows).map((id) => byId.get(id)!);
  }
  read(o: Office, q = "") {
    const terms =
      q
        .toLowerCase()
        .match(/[\p{L}\p{N}_-]+/gu)
        ?.slice(0, 12) ?? [];
    const records = this.current(o);
    return records
      .map((n) => ({
        ...n,
        score: terms.filter((t) =>
          (n.source + " " + n.text).toLowerCase().includes(t),
        ).length,
      }))
      .filter((n) => !terms.length || n.score)
      .sort((a, b) => b.score - a.score)
      .slice(0, q ? 3 : 50);
  }
  exportNotes(o: Office) {
    this.read(o);
    const quote = (s: string) =>
      s
        .split(/\r?\n/)
        .map((l) => "    " + l)
        .join("\n");
    const rows = this.lab.db
      .prepare(
        "SELECT source,text,at,id FROM knowledge WHERE office=? ORDER BY at",
      )
      .all(o);
    const learned = this.lab.db
      .prepare(
        "SELECT event,json_extract(body,'$.answer.lesson') text FROM work WHERE office=? AND json_extract(body,'$.lessonApproved')=1 AND json_extract(body,'$.state')='Accepted'",
      )
      .all(o);
    return (
      [
        "# Workspace knowledge",
        ...rows.map(
          (r, i) =>
            "## Source " +
            (i + 1) +
            "\n\n" +
            quote(String(r.source)) +
            "\n\nRecorded " +
            r.at +
            " · " +
            String(r.id).slice(0, 12) +
            "\n\n" +
            quote(String(r.text)),
        ),
        "## Reviewed lessons",
        ...learned
          .filter((r) => lessonCurrent(this.lab.db, o, String(r.event)))
          .map((r) => quote(String(r.event) + "\n" + r.text)),
      ].join("\n\n") + "\n"
    );
  }
  handle(o: Office, raw: unknown) {
    const r = action.safeParse(raw);
    if (!r.success)
      throw Error("Use a source and 1 to 1,250 characters of plain text");
    const a = r.data;
    if (a.kind === "search") return this.read(o, a.q);
    const db = this.lab.db;
    db.exec("SAVEPOINT save_knowledge");
    try {
      this.expire(o);
      if (a.kind === "forget") {
        db.prepare(
          "DELETE FROM note_archive WHERE office=? AND root=(SELECT root FROM note_chain WHERE office=? AND id=?)",
        ).run(o, o, a.id);
        db.prepare("DELETE FROM knowledge WHERE office=? AND id=?").run(
          o,
          a.id,
        );
      } else {
        const prior = a.kind === "restore" ? a.current : a.previous;
        const old = db
          .prepare(
            `SELECT k.id,k.source,k.text,k.at,c.root,l.expires FROM knowledge k JOIN note_chain c USING(office,id) LEFT JOIN knowledge_life l USING(office,id) WHERE k.office=? AND ` +
              (prior ? "k.id=?" : "lower(k.source)=lower(?)"),
          )
          .get(o, prior ?? (a.kind === "save" ? a.draft.source : "")) as
          (Entry & { root: string }) | undefined;
        if (prior && !old)
          throw Error("Stale reference. Reload the latest source.");
        const archived =
          a.kind === "restore"
            ? db
                .prepare(
                  "SELECT text,expires FROM note_archive WHERE office=? AND root=? AND id=? AND purge>?",
                )
                .get(o, old!.root, a.revision, Date.now())
            : undefined;
        if (a.kind === "restore" && !archived)
          throw Error("Revision unavailable or expired.");
        const { source, text } =
          a.kind === "save"
            ? a.draft
            : { source: old!.source, text: String(archived!.text) };
        if (old && prior && old.source !== source)
          throw Error("Stale reference. Reload the latest source.");
        screenNote(text + " " + source);
        if (old && !prior && old.text !== text)
          throw Error(
            "This source has changed. Choose Revise on its current entry.",
          );
        const now = Date.now();
        let expires =
          a.kind === "save" && a.days
            ? now + a.days * 86400000
            : (old?.expires ?? null);
        if (a.kind === "save" && a.until !== undefined) {
          if (a.until <= now) throw Error("This reference has expired.");
          expires = Math.min(expires ?? Infinity, a.until);
        }
        if (archived?.expires)
          expires = Math.min(expires ?? Infinity, Number(archived.expires));
        if (!old || old.text !== text || (prior && expires !== old.expires)) {
          const id = createHash("sha256")
            .update(JSON.stringify([o, source, text, randomUUID()]))
            .digest("hex");
          if (old) {
            db.prepare("INSERT INTO note_archive VALUES(?,?,?,?,?,?,?)").run(
              o,
              old.root,
              old.id,
              old.at,
              old.text,
              Math.min(now + 30 * 86400000, old.expires ?? Infinity),
              old.expires ?? null,
            );
            db.prepare("DELETE FROM knowledge WHERE office=? AND id=?").run(
              o,
              old.id,
            );
          }
          db.prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)").run(
            o,
            id,
            source,
            text,
            new Date(now).toISOString(),
          );
          db.prepare("INSERT INTO note_chain VALUES(?,?,?)").run(
            o,
            id,
            old?.root ?? id,
          );
          db.prepare("INSERT INTO knowledge_life VALUES(?,?,?,?)").run(
            o,
            id,
            old?.id ?? null,
            expires,
          );
        }
      }
      db.exec("RELEASE save_knowledge");
    } catch (e) {
      db.exec("ROLLBACK TO save_knowledge; RELEASE save_knowledge");
      throw e;
    }
    return this.read(o);
  }
}
