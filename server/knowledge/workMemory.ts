import type { DatabaseSync } from "node:sqlite";
import type { Office } from "../../src/contracts.ts";
import type { Job } from "../runtime/runner.ts";

export type MemoryPins = { notes: string[]; lessons: string[] };
export const changedSource =
  "A source changed or a lesson was withdrawn. Review the current sources and prepare a new plan.";
export function missionPins(m: {
  refs: { id: string }[];
  lesson?: { event: string };
}): MemoryPins {
  return {
    notes: m.refs.map((n) => n.id),
    lessons: m.lesson ? [m.lesson.event] : [],
  };
}

// An old display prefix isn't proof of the full approved revision.
export function workPins(
  j: Pick<Job, "event" | "memory" | "sources">,
): MemoryPins {
  if (j.memory) return j.memory;
  const sources = j.sources ?? [];
  if (j.event.startsWith("flow-")) return { notes: sources, lessons: [] };
  if (!j.event.startsWith("task-")) return { notes: [], lessons: [] };
  return {
    notes: sources
      .filter((s) => /^[a-f0-9]{12} /.test(s))
      .map((s) => s.slice(0, 12)),
    lessons: sources
      .filter((s) => s.startsWith("Reviewed lesson "))
      .map((s) => s.slice(16)),
  };
}

// Traverse the graph within one office. Shared ancestors are counted once.
// Missing parents, cycles and unreasonably large graphs fail closed.
export function traceMemory(db: DatabaseSync, o: Office, pins: MemoryPins) {
  const ids = new Set<string>(),
    seen = new Set<string>(),
    path = new Set<string>();
  let stale = false;
  const visit = (p: MemoryPins) => {
    for (const id of p.notes) ids.add(id);
    for (const event of p.lessons) {
      if (path.has(event) || seen.size >= 256) {
        stale = true;
        return;
      }
      if (seen.has(event)) continue;
      seen.add(event);
      const row = db
        .prepare("SELECT body FROM work WHERE office=? AND event=?")
        .get(o, event);
      const job: Job | undefined = row && JSON.parse(String(row.body));
      if (
        !job ||
        job.state !== "Accepted" ||
        !job.lessonApproved ||
        !job.answer?.lesson ||
        job.event !== event ||
        db
          .prepare("SELECT 1 FROM conflicts WHERE office=? AND event=?")
          .get(o, event)
      ) {
        stale = true;
        continue;
      }
      path.add(event);
      visit(workPins(job));
      path.delete(event);
    }
  };
  visit(pins);
  if (ids.size) {
    const live = db.prepare(
      "SELECT 1 FROM knowledge k LEFT JOIN knowledge_life l USING(office,id) WHERE k.office=? AND k.id=? AND (l.expires IS NULL OR l.expires>?)",
    );
    for (const id of ids)
      if (id.length !== 64 || !live.get(o, id, Date.now())) stale = true;
  }
  return { stale, notes: [...ids], lessons: seen.size };
}
export function lessonCurrent(db: DatabaseSync, o: Office, event: string) {
  return !traceMemory(db, o, { notes: [], lessons: [event] }).stale;
}
