import { guidance } from "../knowledge/guidance.ts";
import { managerReviewed, type WorkProject } from "./taskHandoff.ts";

export type KanbanLane =
  | "Queued"
  | "In progress"
  | "In review"
  | "Blocked"
  | "Closed";

export function countByLane(cards: readonly { lane: KanbanLane }[]) {
  const counts = new Map<string, number>();
  for (const { lane } of cards) {
    counts.set(lane, (counts.get(lane) ?? 0) + 1);
  }
  return counts;
}

export type KanbanStatus = {
  lane: KanbanLane;
  detail: string;
  owner: string;
};

export type KanbanMeta = {
  responsibleId?: string;
  writerId?: string;
  writerName?: string;
  department?: string;
  dependency?: string;
  nextAction?: string;
  evidence?: string;
  runsLabel: string;
};

type StepRecovery = { attempts: number; code?: string };
type WaitingProject = { id: string; label: string; state: string };

function stepRecoveryOf(p: WorkProject): StepRecovery | undefined {
  const sr = (p as WorkProject & { stepRecovery?: StepRecovery }).stepRecovery;
  return sr && sr.attempts > 0 ? sr : undefined;
}

function waitingOnProjectsOf(p: WorkProject): WaitingProject[] {
  const list = (p as WorkProject & { waitingOnProjects?: WaitingProject[] })
    .waitingOnProjects;
  return Array.isArray(list) && list.length > 0 ? list : [];
}

function resolveKanban(
  p: WorkProject,
  name: (id: string) => string,
): { status: KanbanStatus; responsibleId?: string } {
  const owner = name(p.manager);
  const actor = name(p.actor);
  if (p.state === "Canceled")
    return {
      status: { lane: "Closed", detail: "Canceled", owner },
      responsibleId: p.manager,
    };
  if (p.state === "Complete")
    return {
      status: { lane: "Closed", detail: "Complete", owner },
      responsibleId: p.manager,
    };
  if (p.recoveryHeld)
    return {
      status: { lane: "Blocked", detail: "Held for recovery", owner },
      responsibleId: p.manager,
    };
  if (p.checkpointWaiting)
    return {
      status: {
        lane: "Blocked",
        detail: "Check missed checkpoint",
        owner: "Owner",
      },
      responsibleId: undefined,
    };
  if (p.memory.stale)
    return {
      status: {
        lane: "Blocked",
        detail: "Review changed notes before continuing",
        owner,
      },
      responsibleId: p.manager,
    };
  if (p.ownerPause)
    return {
      status: { lane: "Blocked", detail: "Paused by owner", owner: "Owner" },
      responsibleId: undefined,
    };
  if (p.handoffRequired || p.tickets.at(-1)?.needsReplacement)
    return {
      status: {
        lane: "Blocked",
        detail: "Choose a replacement",
        owner: "Owner",
      },
      responsibleId: undefined,
    };
  if (
    p.moduleSuccessor &&
    p.reviewPause &&
    !p.question &&
    p.state === "Needs input"
  )
    return {
      status: {
        lane: "Closed",
        detail: "Continued on a correction card",
        owner,
      },
      responsibleId: p.manager,
    };
  if (p.reviewPause)
    return {
      status: {
        lane: "Blocked",
        detail: "Resolve returned draft",
        owner: "Owner",
      },
      responsibleId: undefined,
    };
  if (p.question)
    return {
      status: {
        lane: "Blocked",
        detail: "Answer the open request",
        owner: "Owner",
      },
      responsibleId: undefined,
    };
  if (p.state === "Needs input")
    return {
      status: {
        lane: "Blocked",
        detail: p.reason || "Needs input",
        owner: "Owner",
      },
      responsibleId: undefined,
    };
  if (p.waitingFor)
    return {
      status: {
        lane: "Blocked",
        detail: "Waiting for " + p.waitingFor,
        owner: actor,
      },
      responsibleId: p.actor,
    };
  const waitingDeps = waitingOnProjectsOf(p);
  if (
    waitingDeps.length > 0 &&
    (p.state === "Planning" || p.state === "Assigned" || p.state === "Review")
  )
    return {
      status: {
        lane: "Queued",
        detail:
          "Waiting on " +
          waitingDeps
            .map((w) => w.label.split(" · ")[0])
            .slice(0, 2)
            .join(", "),
        owner: actor,
      },
      responsibleId: p.actor,
    };
  if (p.quotaWait && p.state !== "Ready")
    return {
      status: {
        lane: "Queued",
        detail: "Waiting for provider capacity",
        owner: actor,
      },
      responsibleId: p.actor,
    };
  const assessment = p.reads?.find((t) => t.requestedBy && !t.result);
  if (assessment)
    return {
      status: {
        lane: p.running ? "In progress" : "Queued",
        detail: "Preparing a team assessment",
        owner: name(assessment.employee),
      },
      responsibleId: assessment.employee,
    };
  const firstPending = p.reads?.find((r) => !r.result);
  if (firstPending)
    return {
      status: {
        lane: p.running ? "In progress" : "Queued",
        detail: p.running
          ? "Running team assessments"
          : "Waiting for team assessments",
        owner: name(firstPending.employee),
      },
      responsibleId: firstPending.employee,
    };
  if (p.pilot && p.state === "Ready")
    return {
      status: {
        lane: p.pilot.waiting ? "Queued" : "Closed",
        detail: p.pilot.detail,
        owner,
      },
      responsibleId: p.manager,
    };
  if (managerReviewed(p))
    return {
      status: { lane: "Closed", detail: "CEO reviewed", owner },
      responsibleId: p.manager,
    };
  if (p.state === "Ready")
    return {
      status: { lane: "In review", detail: "Ready for review", owner: "Owner" },
      responsibleId: undefined,
    };
  if (guidance(p)?.source === "question")
    return {
      status: {
        lane: p.running ? "In progress" : "Queued",
        detail: p.running
          ? "Answering a team question"
          : "Waiting for manager guidance",
        owner: actor,
      },
      responsibleId: p.actor,
    };
  const stepRecovery = stepRecoveryOf(p);
  if (
    stepRecovery &&
    (p.state === "Planning" || p.state === "Assigned" || p.state === "Review")
  )
    return {
      status: {
        lane: p.running ? "In progress" : "Queued",
        detail: `Retrying automatically (attempt ${stepRecovery.attempts}/3)`,
        owner: actor,
      },
      responsibleId: p.actor,
    };
  if (p.state === "Review")
    return {
      status: {
        lane: "In review",
        detail: p.running ? "Review in progress" : "Waiting for review",
        owner: actor,
      },
      responsibleId: p.actor,
    };
  if (p.running)
    return {
      status: {
        lane: "In progress",
        detail:
          p.state === "Planning"
            ? "Planning"
            : p.tickets.at(-1)?.feedback
              ? "Revising draft"
              : "Preparing draft",
        owner: actor,
      },
      responsibleId: p.actor,
    };
  if (p.state === "Planning")
    return {
      status: { lane: "Queued", detail: "Waiting to plan", owner: actor },
      responsibleId: p.actor,
    };
  return {
    status: {
      lane: "Queued",
      detail: p.tickets.at(-1)?.feedback
        ? "Waiting to revise"
        : "Waiting to start",
      owner: actor,
    },
    responsibleId: p.actor,
  };
}

export function kanbanStatus(
  p: WorkProject,
  name: (id: string) => string,
): KanbanStatus {
  return resolveKanban(p, name).status;
}

export function kanbanMeta(
  p: WorkProject,
  name: (id: string) => string,
  departments?: Record<string, string>,
): KanbanMeta {
  const { status, responsibleId } = resolveKanban(p, name);
  const task = p.tickets.at(-1);
  const lastWriterId = task?.employee;
  const writerId =
    lastWriterId && lastWriterId !== responsibleId ? lastWriterId : undefined;
  const writerName = writerId ? name(writerId) : undefined;

  const department =
    p.ongoing?.department?.trim() ||
    (task?.employee ? departments?.[task.employee]?.trim() : undefined) ||
    departments?.[p.actor]?.trim() ||
    undefined;

  const log = p.log ?? [];
  const logReturns = log.filter(
    (e) =>
      e.kind === "review" &&
      e.returned &&
      (!task?.id || !e.ticket || e.ticket === task.id),
  ).length;
  const returnCount = Math.max(p.reviewReturns ?? 0, logReturns);

  const pendingReads = p.reads?.filter((r) => !r.result) ?? [];
  const activeGuidance = guidance(p);
  const stepRecovery = stepRecoveryOf(p);
  const waitingDeps = waitingOnProjectsOf(p);

  let dependency: string | undefined;
  if (status.lane !== "Closed") {
    if (
      waitingDeps.length > 0 &&
      (p.state === "Planning" || p.state === "Assigned" || p.state === "Review")
    ) {
      dependency = "Depends on " + waitingDeps.map((w) => w.label).join(", ");
    } else if (pendingReads.length > 0) {
      const primary =
        pendingReads.find((r) => r.requestedBy) ?? pendingReads[0];
      dependency = `Waiting on ${name(primary.employee)} (${pendingReads.length} pending)`;
    } else if (activeGuidance?.source === "question") {
      dependency = activeGuidance.label;
    } else if (
      returnCount > 0 &&
      (p.reviewPause || p.reviewReturns || !task?.accepted)
    ) {
      dependency = `${returnCount} ${returnCount === 1 ? "review return" : "review returns"}`;
    } else if (p.ongoing && p.ongoing.slot > 1) {
      dependency = `Depends on Assignment ${p.ongoing.slot - 1}`;
    } else if (task?.dependsOn) {
      const depIndex = p.tickets.findIndex((t) => t.id === task.dependsOn);
      if (depIndex >= 0 && !p.tickets[depIndex].accepted) {
        dependency = `Depends on Task ${depIndex + 1}`;
      }
    }
  }

  let nextAction: string | undefined;
  if (status.lane !== "Closed") {
    if (p.recoveryHeld) {
      nextAction = "Review recovery hold";
    } else if (p.checkpointWaiting) {
      nextAction = "Check missed checkpoint";
    } else if (p.memory.stale) {
      nextAction = "Review changed notes";
    } else if (p.ownerPause) {
      nextAction = "Resume when ready";
    } else if (p.handoffRequired || task?.needsReplacement) {
      nextAction = "Choose replacement";
    } else if (p.reviewPause) {
      nextAction =
        returnCount > 0
          ? `Resolve returned draft (${returnCount} ${returnCount === 1 ? "return" : "returns"})`
          : "Resolve returned draft";
    } else if (p.runOffer) {
      const extra =
        p.runOffer.amount ??
        (p.runOffer as { extra?: number }).extra;
      nextAction = extra
        ? `Approve +${extra} ${extra === 1 ? "run" : "runs"}`
        : "Approve additional runs";
    } else if (p.question) {
      nextAction = "Answer open request";
    } else if (p.quotaWait) {
      nextAction = "Waiting for capacity";
    } else if (
      stepRecovery &&
      (p.state === "Planning" ||
        p.state === "Assigned" ||
        p.state === "Review")
    ) {
      nextAction = `Auto-recovering (attempt ${stepRecovery.attempts}/3)`;
    } else if (status.owner === "Owner") {
      nextAction = "Owner decision needed";
    }
  }

  const draftLogCount = log.filter((e) => e.kind === "draft").length;
  const comparisonDraftCount = (p.comparisons ?? []).reduce(
    (sum, c) => sum + (c?.versions?.length ?? 0),
    0,
  );
  const outputCount = p.tickets.filter((t) => !!t.output?.trim()).length;
  const draftCount = Math.max(draftLogCount, comparisonDraftCount, outputCount);

  let evidence: string | undefined;
  if (draftCount > 0) {
    const base = `${draftCount} ${draftCount === 1 ? "draft" : "drafts"}`;
    if (p.reviewPause) {
      evidence = `${base} · Returned`;
    } else if (
      p.state === "Complete" ||
      managerReviewed(p) ||
      (p.tickets.length > 0 && p.tickets.every((t) => t.accepted))
    ) {
      evidence = `${base} · Accepted`;
    } else if (p.state === "Review") {
      evidence = `${base} · In review`;
    } else if (task && !task.accepted && (task.feedback || logReturns > 0)) {
      evidence = `${base} · Returned`;
    } else {
      evidence = base;
    }
  }

  const used = p.used ?? 0;
  const runParts: string[] = [
    p.ongoing?.managerRuns
      ? `${used} ${used === 1 ? "run" : "runs"}`
      : `${used}/${p.limit ?? 0} runs`,
  ];
  const quotaAttempts = p.quotaWait?.attempts ?? 0;
  const readAttempts = (p.readStatus ?? []).reduce(
    (sum, r) => sum + (r.state !== "Collected" ? (r.attempts ?? 0) : 0),
    0,
  );
  if (quotaAttempts > 0) {
    runParts.push(
      `${quotaAttempts} quota ${quotaAttempts === 1 ? "wait" : "waits"}`,
    );
  } else if (readAttempts > 0) {
    runParts.push(
      `${readAttempts} read ${readAttempts === 1 ? "attempt" : "attempts"}`,
    );
  }
  if (p.ongoing?.managerRuns) {
    runParts.push("CEO controlled");
  }

  return {
    responsibleId,
    writerId,
    writerName,
    department,
    dependency,
    nextAction,
    evidence,
    runsLabel: runParts.join(" · "),
  };
}
