import type { Office } from "../../src/contracts.ts";
import type { Conversations } from "../conversation/conversations.ts";
import { projectMemory } from "../knowledge/projectMemory.ts";
import { evidence } from "../research/reviewEvidence.ts";
import { screenNote } from "../workspace/vault.ts";
import type { Project } from "./projects.ts";

export type PreviousGoalDraft = {
  project: string;
  revision: number;
};

export function previousGoalDraft(
  c: Conversations,
  office: Office,
  id: string,
  revision?: number,
) {
  if (c.r.holds.recovery.blocked(office, "project", id)) return;
  const row = c.r.db.prepare("SELECT body FROM projects WHERE office=? AND id=?").get(office, id);
  if (!row) return;
  const p = JSON.parse(String(row.body)) as Project;
  if (
    !p.ongoing || (revision !== undefined && p.revision !== revision) ||
    (p.state !== "Ready" && p.state !== "Complete") ||
    p.document || p.attachment || p.loan || p.grants?.length || p.reads?.length ||
    p.recall || p.lessonIds?.length || p.receipts?.some((receipt) => receipt.memory?.length) ||
    projectMemory(c, office, p).stale || !p.summary?.trim() || !p.tickets.length ||
    !p.tickets.every((ticket) => evidence(office, p, ticket).valid)
  ) return;
  const task = p.tickets.map((ticket) => ticket.task).join(" / ");
  const content = p.tickets.map((ticket) => ticket.output!.trim()).join("\n\n");
  try {
    for (const value of [task, content, p.summary]) screenNote(value);
  } catch {
    return;
  }
  return {
    project: p.id,
    revision: p.revision,
    task: task.slice(0, 350),
    review: p.summary.slice(0, 600),
    excerpt: content.slice(0, 6000),
    truncated: content.length > 6000,
  };
}
