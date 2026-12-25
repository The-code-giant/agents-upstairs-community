import type { Office } from "../../src/contracts.ts";
import type { Conversations } from "../conversation/conversations.ts";
import type { Project } from "../projects/projects.ts";
import { resolver } from "./chatMemory.ts";

export const outdated =
  "A saved note changed or access ended. Start a fresh brief with the current information.";

// Only IDs are persisted. Each step's original reader must still be allowed to use it.
export function projectMemory(
  c: Conversations,
  o: Office,
  p: Project,
  trail: string[] = [p.id],
) {
  const readers = new Map<string, ReturnType<typeof resolver>>();
  const steps = (p.receipts ?? []).flatMap(
    ({ actor, event, stage, memory }) => {
      if (!memory?.length) return [];
      let read = readers.get(actor);
      if (!read) {
        read = resolver(c, o, actor, p.id, trail);
        readers.set(actor, read);
      }
      return [
        { actor, event, stage, statuses: read(memory).map((n) => n.status) },
      ];
    },
  );
  return {
    steps,
    stale: steps.some((s) => s.statuses.some((t) => t !== "Current")),
  };
}
export function projectEvidence(
  c: Conversations,
  o: Office,
  id: string,
  event: string,
) {
  const row = c.r.db
    .prepare("SELECT body FROM projects WHERE office=? AND id=?")
    .get(o, id);
  const p: Project | undefined = row && JSON.parse(String(row.body));
  const step = p?.receipts?.find((r) => r.event === event);
  if (!step?.memory?.length) throw Error("Project evidence unavailable.");
  return resolver(c, o, step.actor, id)(step.memory);
}
