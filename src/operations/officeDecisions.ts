import { correctionLabel } from "../knowledge/correctionLabel.ts";
import { managerOwnsProject } from "../projects/taskScope.ts";
import type { OfficeService } from "../../server/operations/officeService";
export const requestToken = (p: Project) => p.id + "." + p.revision;
export function requestsFor(p: Project, id: string) {
  return (
    p.state === "Needs input" &&
    (!!p.question || p.document?.state === "Private draft") &&
    [p.origin?.person, p.actor, p.manager].includes(id)
  );
}

type Desk = ReturnType<OfficeService["view"]>;
type Project = Desk["projects"][number];

// A route is a review destination only. Work and Focus re-read the current revision.
export function officeDecision(p: Project, available: (id: string) => boolean) {
  if (p.state === "Complete" || p.state === "Canceled" || p.running) return;
  const work = (label: string, preferred = p.actor) => ({
    label,
    destination: "work" as const,
    person:
      [preferred, p.manager, p.actor].find((id) => id && available(id)) ??
      p.manager,
  });
  if (p.recoveryHeld) return work("Check recovery hold");
  if (p.memory.stale) return work("Check saved notes");
  if (p.checkpointWaiting)
    return work(
      p.watch?.delivered ? "Review late delivery" : "Review missed checkpoint",
      p.watch?.lead,
    );
  if (p.handoffRequired) return work("Choose a replacement", p.manager);
  if (p.ownerPause) return work("Review your pause");
  if (p.reviewPause) return work(p.managerCorrection ? correctionLabel(p.managerCorrection.extra) : "Review corrections", p.manager);
  if (p.proposal) return work("Review team plan", p.manager);
  if (p.state === "Ready" && !managerOwnsProject(p)) return work("Review result", p.manager);
  if (p.state === "Needs input") {
    const person =
      p.question?.actor ??
      (p.document?.state === "Private draft" ? p.document.employee : undefined);
    if (person) {
      if (!available(person) || !requestsFor(p, person))
        return work("Check assignment", p.manager);
      return {
        person,
        destination: "focus" as const,
        label: p.question?.reportMonth
          ? "Report"
          : p.question
            ? "Question"
            : "Sharing request",
      };
    }
    return managerOwnsProject(p)
      ? work("Check paused assignment", p.manager)
      : work("Give instructions");
  }
  if (p.waitingFor) return work("Check employee pause");
  if (p.modelConflict) return work("Check model settings");
}

export function officeAssignments(desk: Desk, paused: boolean) {
  const people = new Map(desk.people.map((p) => [p.id, p.name]));
  return desk.projects
    .filter((p) => p.state !== "Complete" && p.state !== "Canceled")
    .map((p) => {
      const decision = paused
        ? undefined
        : officeDecision(p, (id) => people.has(id));
      const direct = decision?.destination === "focus";
      return {
        id: p.id,
        goal: p.goal,
        due: p.due,
        person: decision?.person ?? p.actor,
        question: direct ? p.question?.text : undefined,
        reportMonth: direct ? p.question?.reportMonth : undefined,
        request: decision ? requestToken(p) : undefined,
        workReason:
          decision?.destination === "work" ? decision.label : undefined,
        label: decision?.label,
        assignment: {
          task: p.tickets.at(-1)?.task ?? p.goal,
          manager: people.get(p.manager),
          used: p.used,
          limit: p.limit,
          reason: !paused && !p.question && p.document?.state !== "Private draft"
            ? p.reason
            : undefined,
          ownerPause: !!p.ownerPause,
          questionId: direct ? p.question?.id : undefined,
          sharingRequest: direct && decision?.label === "Sharing request",
        },
      };
    });
}
export type AssignmentInfo = ReturnType<typeof officeAssignments>[number];
