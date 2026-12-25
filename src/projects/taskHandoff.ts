import { guidance } from "../knowledge/guidance.ts";
import { managerOwnsProject } from "./taskScope";
import type { OfficeService } from "../../server/operations/officeService";
export type WorkProject = ReturnType<OfficeService["view"]>["projects"][number];

export function managerReviewed(p: WorkProject) {
  return managerOwnsProject(p) && p.state === "Ready" && !p.running && !p.memory.stale &&
    !p.recoveryHeld && p.tickets.length > 0 &&
    p.tickets.every((ticket) => ticket.accepted && !!ticket.output?.trim());
}

export function handoff(
  p: WorkProject,
  i: number,
  name: (id: string) => string,
  limit: string,
) {
  const t = p.tickets[i],
    proof = p.comparisons[i],
    last = i === p.tickets.length - 1;
  const current = proof.valid && proof.chainCurrent && !p.memory.stale;
  const evidence = proof.versions.length
    ? "Draft " +
      proof.versions.length +
      (p.memory.stale || !proof.current
        ? " · Historical"
        : t.accepted
          ? current
            ? " · Reviewed"
            : " · Review outdated"
          : !proof.bound
            ? " · Check review"
            : " · Pending review")
    : "No draft yet";
  function next() {
    if (p.state === "Canceled") return "Canceled";
    if (p.state === "Complete") return "Project complete";
    if (p.memory.stale) return "Check saved notes before reusing this work.";
    if (t.accepted && !current)
      return "Review the changed evidence before relying on this result.";
    if (!last)
      return t.accepted ? "Passed to task " + (i + 2) : "Waiting for its turn";
    if (managerReviewed(p)) return name(p.manager) + " · Reviewed";
    if (p.state === "Ready") return managerOwnsProject(p) ? "Check review evidence" : "You · Check the findings and decide";
    if (p.ownerPause) return "Paused · Resume this project when ready";
    if (p.handoffRequired || t.needsReplacement)
      return "You · Choose a replacement";
    if (p.reviewPause) return "You · Resolve the returned draft";
    if (p.question) return "You · Answer the open request";
    if (p.state === "Needs input")
      return p.reason || "You · Check the project request";
    if (p.recoveryHeld) return "Held after emergency recovery";
    if (p.waitingFor) return "Waiting for " + p.waitingFor + " to resume";
    if (limit && !p.running) return limit;
    if (p.reads?.some((r) => !r.result)) return "Waiting for independent reads";
    if (guidance(p)?.source === "question") return name(p.manager) + (p.leadConsultation ? " · Answer the lead" : " · Answer the writer");
    if (p.state === "Planning")
      return name(p.actor) + " · Plan the next assignment";
    return (
      name(p.actor) +
      (p.state === "Review"
        ? " · Review the draft"
        : t.feedback
          ? " · Revise the draft"
          : " · Prepare the draft")
    );
  }
  return { evidence, next: next() };
}
