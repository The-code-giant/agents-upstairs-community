import type { Office } from "../../src/contracts.ts";
import type { Conversations } from "../conversation/conversations.ts";
import { lessonEvidence } from "./lessons.ts";
import { Notebook } from "./notebook.ts";
import { Vault, type Entry } from "../workspace/vault.ts";

export type MemoryEvidence =
  | { status: "Unavailable" }
  | {
      status: "Current" | "Superseded";
      scope: string;
      source: string;
      excerpt: string;
      recorded: string | null;
      expires: number | null;
      revision: string;
    };

// Build a request-local resolver. No durable copy of the text is added to chat.
const notebooks = new WeakMap<Conversations, Notebook>();
export function resolver(
  c: Conversations,
  o: Office,
  person: string,
  project?: string,
  trail: string[] = project ? [project] : [],
) {
  const db = c.r.db;
  let notes = notebooks.get(c);
  if (!notes) {
    notes = new Notebook(c);
    notebooks.set(c, notes);
  }
  if (
    !db.prepare("SELECT 1 FROM sqlite_master WHERE name='note_archive'").get()
  )
    new Vault(c.r.lab);
  const current = db.prepare(
    "SELECT k.source,k.text,k.at,l.expires FROM knowledge k LEFT JOIN knowledge_life l USING(office,id) WHERE k.office=? AND k.id=? AND (l.expires IS NULL OR l.expires>?)",
  );
  const archived = db.prepare(
    "SELECT k.source,a.text,a.at,min(a.purge,coalesce(l.expires,a.purge)) expires FROM note_archive a JOIN note_chain c USING(office,root) JOIN knowledge k ON k.office=c.office AND k.id=c.id LEFT JOIN knowledge_life l ON l.office=c.office AND l.id=c.id WHERE a.office=? AND a.id=? AND a.purge>? AND (l.expires IS NULL OR l.expires>?)",
  );
  return (ids: string[]): MemoryEvidence[] => {
    const now = Date.now();
    if (!c.people(o).some((p) => p.id === person))
      return ids.map(() => ({ status: "Unavailable" }));
    const allowed = ids.some((id) => id.includes("-"))
      ? notes.visible(o, person, project)
      : [];
    return ids.map((id): MemoryEvidence => {
      if (id.startsWith("lesson:"))
        return (
          (project && lessonEvidence(c, o, person, project, id, trail)) || {
            status: "Unavailable",
          }
        );
      const scoped = allowed.find((n) => n.id === id);
      if (scoped)
        return {
          status: "Current",
          scope: scoped.scope,
          source: scoped.source,
          excerpt: scoped.note.slice(0, 480),
          recorded: scoped.at ? new Date(scoped.at).toISOString() : null,
          expires: scoped.expires ?? null,
          revision: id,
        };
      const live = current.get(o, id, now);
      const row = (live ?? archived.get(o, id, now, now)) as Entry | undefined;
      if (!row) return { status: "Unavailable" };
      return {
        status: live ? "Current" : "Superseded",
        scope: "company",
        source: row.source,
        excerpt: row.text.slice(0, 480),
        recorded: row.at,
        expires: row.expires ?? null,
        revision: id,
      };
    });
  };
}

export function chatImpact(c: Conversations, o: Office, entries: Entry[]) {
  if (!entries.length) return [];
  const rows = c.r.db
    .prepare(
      `SELECT refs.value id, count(distinct d.id) total
 FROM dialogue d JOIN work w ON w.office=d.office AND w.event='talk-'||d.id
 JOIN json_each(w.body,'$.sources') refs
 WHERE d.office=? AND json_extract(w.body,'$.employee')=d.person AND d.state='Answered' AND d.reply IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM dialogue_scope s WHERE s.office=d.office AND s.id=d.id)
 GROUP BY refs.value`,
    )
    .all(o);
  const totals = new Map(
    rows.map((row) => [String(row.id), Number(row.total)]),
  );
  const projects = new Map<string, { id: string; goal: string }[]>();
  if (
    c.r.db.prepare("SELECT 1 FROM sqlite_master WHERE name='projects'").get()
  ) {
    for (const { id, goal, project } of c.r.db
      .prepare(
        `SELECT DISTINCT m.value id,p.id project, json_extract(p.body,'$.goal') goal
    FROM projects p, json_each(p.body,'$.receipts') r, json_each(r.value,'$.memory') m WHERE p.office=?`,
      )
      .all(o)) {
      const links = projects.get(String(id)) ?? [];
      links.push({ id: String(project), goal: String(goal) });
      projects.set(String(id), links);
    }
  }
  const linkedWork = new Map<string, number>();
  for (const row of c.r.db
    .prepare(
      `WITH RECURSIVE
    parents(child,parent) AS (SELECT w.event,l.value FROM work w,json_each(w.body,'$.memory.lessons') l WHERE w.office=?),
    usage(event,id) AS (
      SELECT w.event,n.value FROM work w,json_each(w.body,'$.memory.notes') n WHERE w.office=?
      UNION SELECT p.child,u.id FROM parents p JOIN usage u ON p.parent=u.event
    )
    SELECT id,count(DISTINCT event) total FROM usage GROUP BY id`,
    )
    .all(o, o)) {
    linkedWork.set(String(row.id), Number(row.total));
  }
  const archive = c.r.db.prepare(
    "SELECT a.id FROM note_archive a JOIN note_chain c USING(office,root) WHERE c.office=? AND c.id=? AND a.purge>?",
  );
  return entries.map((n) => ({
    ...n,
    linkedWork: linkedWork.get(n.id) ?? 0,
    affectedProjects: [...(projects.get(n.id) ?? [])],
    linkedReplies: totals.get(n.id) ?? 0,
    earlierReplies: totals.size
      ? archive
          .all(o, n.id, Date.now())
          .reduce((sum, a) => sum + (totals.get(String(a.id)) ?? 0), 0)
      : 0,
  }));
}

import { traceMemory, workPins, lessonCurrent } from "./workMemory.ts";
import type { Job } from "../runtime/runner.ts";

// A receipt authorizes inspection only of its own chain, never an arbitrary note ID.
export function workEvidence(
  c: Conversations,
  o: Office,
  event: string,
): MemoryEvidence[] {
  const row = c.r.db
    .prepare("SELECT body FROM work WHERE office=? AND event=?")
    .get(o, event);
  if (!row || !/^(task|flow)-/.test(event)) throw Error("Receipt unavailable.");
  const j: Job = JSON.parse(String(row.body));
  const pins = workPins(j);
  const trace = traceMemory(c.r.db, o, pins);
  const results = resolver(c, o, j.employee)(trace.notes);
  for (const parent of pins.lessons) {
    if (!lessonCurrent(c.r.db, o, parent)) {
      results.push({ status: "Unavailable" });
      continue;
    }
    const lesson: Job = JSON.parse(
      String(
        c.r.db
          .prepare("SELECT body FROM work WHERE office=? AND event=?")
          .get(o, parent)?.body,
      ),
    );
    results.push({
      status: "Current",
      scope: "lesson",
      source: "Reviewed lesson · " + (lesson.goal?.slice(0, 90) ?? parent),
      revision: parent,
      excerpt: lesson.answer!.lesson,
      expires: null,
      recorded: lesson.reviewedAt
        ? new Date(lesson.reviewedAt).toISOString()
        : null,
    });
  }
  return results;
}
