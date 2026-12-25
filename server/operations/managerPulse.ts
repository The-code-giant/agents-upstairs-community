import { continueDepartment } from "./departmentReturn.ts";
import type { OfficeService } from "./officeService.ts";
import type { Office } from "../../src/contracts.ts";
import { hashText, type Project } from "../projects/projects.ts";
import { projectMemory } from "../knowledge/projectMemory.ts";
import { managerOwnsProject } from "../../src/projects/taskScope.ts";
import { missed } from "../../src/projects/milestone.ts";
import { MANAGER_CONTINUATION_RUN_CAP } from "../../src/operations/ongoingRunCaps.ts";

export const interval = 300000;

export function pulseEligible(p: Project, manager: string) {
  const t = p.tickets[0];
  return (
    p.manager === manager &&
    managerOwnsProject(p) &&
    p.tickets.length === 1 &&
    t?.assignedBy === manager &&
    !t.accepted &&
    !t.needsReplacement &&
    t.firstWriter === t.employee &&
    t.reviewRoute?.length === 1 &&
    t.reviewRoute[0] === manager &&
    !p.question &&
    !p.ownerPause &&
    !p.handoffRequired &&
    !p.reviewPause &&
    !p.document &&
    !p.attachment &&
    !p.watch &&
    !p.afterStep &&
    !p.grants &&
    !p.reads &&
    !p.ongoing &&
    !p.loan &&
    !p.managerPermission &&
    !p.publicResearch &&
    !p.staleSkills &&
    !p.clarification &&
    !p.recall &&
    !p.queuedRevisions?.length
  );
}

function ensurePulseTables(db: OfficeService["c"]["r"]["db"]) {
  db.exec(`CREATE TABLE IF NOT EXISTS manager_checks(office TEXT,manager TEXT,checked INTEGER,detail TEXT,PRIMARY KEY(office,manager));
 CREATE TABLE IF NOT EXISTS manager_drains(office TEXT,project TEXT,event TEXT,revision INTEGER,PRIMARY KEY(office,project))`);
}

export function recordOfficeDrains(
  desk: OfficeService,
  o: Office,
  manager?: string,
) {
  const r = desk.c.r;
  const db = r.db;
  ensurePulseTables(db);
  for (const p of desk.list(o)) {
    if (manager && p.manager !== manager) continue;
    if (!managerOwnsProject(p)) continue;
    if (!["Planning", "Assigned", "Review"].includes(p.state)) continue;
    const event = "talk-" + p.step;
    const job = db
      .prepare(
        "SELECT json_extract(body,'$.id') id FROM work WHERE office=? AND event=? AND json_extract(body,'$.state')='Running'",
      )
      .get(o, event);
    const controller = job && r.active.get(String(job.id));
    if (controller && !controller.signal.aborted) {
      db.prepare("INSERT OR REPLACE INTO manager_drains VALUES(?,?,?,?)").run(
        o,
        p.id,
        event,
        p.revision,
      );
    }
  }
}

export function recoverProject(
  desk: OfficeService,
  o: Office,
  p: Project,
  opts?: { manager?: string; since?: number },
  fromHeartbeat = false,
): boolean {
  const r = desk.c.r;
  const db = r.db;
  if (desk.paused() || desk.localChatOnly) return false;
  if (p.state !== "Needs input") return false;
  if (opts?.manager && p.manager !== opts.manager) return false;
  if (
    !managerOwnsProject(p) &&
    !(p.publicResearch && !p.planFirst && !p.ownerPause)
  )
    return false;
  const t0 = p.tickets.at(-1);
  const recoverableStaleLead =
    !!p.handoffRequired &&
    !!p.ongoing?.managerRuns &&
    !r.capacity(o).enforced &&
    p.reason === "The lead or assignment changed. Check the team before resuming." &&
    !!t0?.output &&
    !t0.accepted &&
    !!t0.reviewRoute?.length;
  if (
    p.ownerPause ||
    p.question ||
    p.document ||
    (p.handoffRequired && !recoverableStaleLead) ||
    p.staleSkills ||
    p.proposal ||
    p.afterStep ||
    p.queuedRevisions?.length ||
    missed(p.watch)
  )
    return false;
  if (
    r.holds.state(o).held ||
    r.holds.employee(o, p.manager).held ||
    r.holds.recovery.blocked(o, "project", p.id) ||
    projectMemory(desk.c, o, p).stale
  )
    return false;
  const managed = !!(p.ongoing?.managerRuns && !r.capacity(o).enforced);
  if (
    p.reason &&
    ((!managed &&
      !p.publicResearch &&
      p.reason.includes("outside the approved runner policy")) ||
      p.reason.includes("repeated the previous assignment") ||
      p.reason.includes("repeated an earlier assignment"))
  )
    return false;

  ensurePulseTables(db);

  const t = p.tickets.at(-1);
  const limitsOffRunShortfall =
    fromHeartbeat &&
    !r.capacity(o).enforced &&
    !!p.reviewPause &&
    !!t?.output &&
    !t.accepted &&
    !p.ownerPause &&
    !p.question &&
    !p.afterStep &&
    !p.handoffRequired &&
    p.used < 24 &&
    !!p.reason?.startsWith("A correction and all reviews need ");

  const limitsOffDepartmentEscalation =
    fromHeartbeat &&
    !r.capacity(o).enforced &&
    managerOwnsProject(p) &&
    !managed &&
    !!p.reviewPause &&
    !p.reviewPause.unchanged &&
    !!t?.output &&
    !t.accepted &&
    !p.ownerPause &&
    !p.question &&
    !p.afterStep &&
    !p.handoffRequired &&
    p.actor !== p.manager &&
    !!t.reviewRoute?.includes(p.actor) &&
    p.used < 24 &&
    !!p.reason?.startsWith("Reviewers returned this task ");

  const limitsOffCeoRevisionResume =
    fromHeartbeat &&
    !r.capacity(o).enforced &&
    managerOwnsProject(p) &&
    !managed &&
    !!p.reviewPause &&
    !p.reviewPause.unchanged &&
    !!t?.output &&
    !t.accepted &&
    !p.ownerPause &&
    !p.question &&
    !p.afterStep &&
    !p.handoffRequired &&
    p.actor === p.manager &&
    p.used < 24 &&
    !!p.reason?.startsWith("Reviewers returned this task ") &&
    p.log.filter(
      (e) => e.returned && e.ticket === t.id && e.person === p.manager,
    ).length <= 2 &&
    !p.log.some(
      (x) =>
        x.ticket === t.id &&
        x.text.startsWith("CEO heartbeat dispatched executive revision"),
    );

  const legacyEligible =
    pulseEligible(p, p.manager) &&
    (desk.mobileSource(o, p) || (p.log[0]?.at ?? 0) >= (opts?.since ?? 0));
  const isOngoing = !!p.ongoing;
  const recurringResearchEligible =
    !!p.publicResearch && !p.planFirst && !p.ownerPause;
  const limitsOffUnconfirmedReview =
    !r.capacity(o).enforced &&
    managerOwnsProject(p) &&
    !!t?.output &&
    !t.accepted &&
    p.actor !== t.employee &&
    !!p.reason?.startsWith("Could not confirm this step.");
  if (
    !managed &&
    !isOngoing &&
    !legacyEligible &&
    !recurringResearchEligible &&
    !limitsOffUnconfirmedReview &&
    !limitsOffRunShortfall &&
    !limitsOffDepartmentEscalation &&
    !limitsOffCeoRevisionResume
  )
    return false;

  const ticketId = t?.id;
  const priorCeoEscalation =
    !!t &&
    p.log.some(
      (x) =>
        x.ticket === ticketId &&
        (x.text.startsWith("CEO heartbeat escalated") ||
          x.text.startsWith("Manager recovery escalated")),
    );
  const alreadyHandedDirect =
    !!t &&
    p.log.some(
      (x) =>
        x.ticket === ticketId &&
        x.text.startsWith("CEO heartbeat handed unresolved department review"),
    );
  const directExecutiveHandoff =
    limitsOffDepartmentEscalation &&
    priorCeoEscalation &&
    !alreadyHandedDirect;
  const priorRecoveries = p.log.filter(
    (x) =>
      x.ticket === ticketId &&
      (x.text.startsWith("Manager check resumed") ||
        x.text.startsWith("Manager recovery resumed") ||
        x.text.startsWith("Manager recovery escalated") ||
        x.text.startsWith("CEO heartbeat extended run allowance") ||
        x.text.startsWith("CEO heartbeat escalated") ||
        x.text.startsWith("CEO heartbeat handed unresolved department review") ||
        x.text.startsWith("CEO heartbeat dispatched executive revision")),
  ).length;
  const maxRecoveries = managed
    ? 4
    : limitsOffCeoRevisionResume
      ? 4
      : directExecutiveHandoff
        ? 3
        : 2;
  if (priorRecoveries >= maxRecoveries) return false;

  // Verify live actors and reporting chain are active & unpaused.
  if (t) {
    try {
      const liveRoute = desk.reviewRoute(o, t.employee, p.manager);
      if (
        t.reviewRoute &&
        JSON.stringify(liveRoute) !== JSON.stringify(t.reviewRoute)
      )
        return false;
      for (const id of [t.employee, ...liveRoute]) {
        if (r.holds.employee(o, id).held) return false;
      }
      if (!r.team.authorized(o, t.employee)) return false;
    } catch {
      return false;
    }
  } else {
    if (!desk.c.people(o).some((e) => e.id === p.actor)) return false;
    if (r.holds.employee(o, p.actor).held) return false;
  }

  // Recover a managed escalated review that was falsely blocked with handoffRequired
  // while the live reporting route (verified above) and saved draft remain intact.
  if (recoverableStaleLead && managed && t?.output && !t.accepted) {
    const lead = t.reviewRoute?.find((id) => id !== p.manager);
    const lastFeedback =
      [...p.log].reverse().find((e) => e.returned && e.ticket === t.id)?.text ??
      "Escalated department review needs executive decision.";
    p.limit = Math.max(p.limit, p.used + MANAGER_CONTINUATION_RUN_CAP);
    delete p.handoffRequired;
    delete p.reason;
    delete p.stepRecovery;
    if (lead) {
      desk.attachLeadReviewEscalation(
        o,
        p,
        lead,
        "Resumed escalated department review with verified reporting line. Latest feedback: " +
          lastFeedback.slice(0, 900),
      );
    } else {
      p.state = "Review";
      p.actor = p.manager;
    }
    desk.log(
      p,
      "System",
      "Manager recovery escalated paused review to " +
        desk.person(o, p.manager).name,
      "settings",
    );
    desk.save(o, p);
    return true;
  }

  // Case 5: reviewPause on a managedGoal with limits disabled -> escalate cleanly to manager.
  if (managed && p.reviewPause && t?.output && !t.accepted) {
    const unchanged = !!p.reviewPause.unchanged;
    p.limit = Math.max(p.limit, p.used + MANAGER_CONTINUATION_RUN_CAP);
    delete p.reviewPause;
    delete p.reason;
    delete p.stepRecovery;
    if (unchanged) {
      t.original = t.output;
      delete t.output;
      t.automaticCorrection = true;
      delete p.direction;
      p.state = "Assigned";
      p.actor = p.manager;
      p.clarification = {
        ticket: t.id,
        worker: t.employee,
        text: "The specialist returned the exact same draft unchanged after review feedback. Provide targeted guidance or reassign to another eligible specialist.",
        at: Date.now(),
      };
      desk.log(
        p,
        "System",
        "Manager recovery escalated paused unchanged draft to " +
          desk.person(o, p.manager).name,
        "settings",
      );
      desk.save(o, p);
      return true;
    }
    if (p.actor !== p.manager && t.reviewRoute?.includes(p.actor)) {
      const lastFeedback =
        [...p.log].reverse().find((e) => e.returned && e.ticket === t.id)
          ?.text ?? "Repeated review return requires manager resolution.";
      const round = hashText(
        JSON.stringify([
          o,
          p.id,
          p.manager,
          p.actor,
          "Review",
          p.goal,
          p.success,
          p.briefing,
          t.id,
          t.employee,
          t.task,
          t.criteria,
          t.output,
          t.reviewRoute,
          t.reviewers,
        ]),
      );
      const binding = hashText(
        JSON.stringify([
          round,
          desk.planRoster(o),
          undefined,
          t.accepted,
          t.needsReplacement,
          t.feedback,
          p.attachment,
        ]),
      );
      (p.leadRounds ??= []).push(round);
      p.leadConsultation = {
        stage: "Review",
        lead: p.actor,
        binding,
        text:
          "Escalated paused review for manager resolution. Latest feedback: " +
          lastFeedback.slice(0, 900),
        at: Date.now(),
      };
      p.actor = p.manager;
    } else if (p.actor !== p.manager) {
      p.actor = p.manager;
    }
    p.state = "Review";
    desk.log(
      p,
      "System",
      "Manager recovery escalated paused review to " +
        desk.person(o, p.manager).name,
      "settings",
    );
    desk.save(o, p);
    return true;
  }

  if (limitsOffRunShortfall && t) {
    const lastReturn = [...p.log]
      .reverse()
      .find((entry) => entry.returned && entry.ticket === t.id);
    if (lastReturn?.text) {
      const neededRuns = Math.max(4, (t.reviewRoute?.length ?? 1) + 2);
      p.limit = Math.max(p.limit, p.used + neededRuns);
      delete p.reviewPause;
      delete p.reason;
      t.original = t.output;
      delete t.output;
      t.automaticCorrection = true;
      t.correction = lastReturn.text;
      t.feedback = lastReturn.text.slice(0, 1500);
      p.state = "Assigned";
      p.actor = t.employee;
      desk.log(
        p,
        p.manager,
        "CEO heartbeat extended run allowance (local limits off) and resumed the returned revision.",
        "settings",
        t.id,
      );
      desk.save(o, p);
      return true;
    }
  }

  if (limitsOffDepartmentEscalation && t?.output && !t.accepted) {
    const lastFeedback =
      [...p.log].reverse().find((e) => e.returned && e.ticket === t.id)?.text ??
      "Repeated department review returns require CEO resolution.";
    p.limit = Math.max(p.limit, p.used + 4);
    delete p.reviewPause;
    delete p.reason;
    delete p.stepRecovery;
    if (directExecutiveHandoff) {
      const route = t.reviewRoute ?? [p.manager];
      const managerIdx = route.indexOf(p.manager);
      t.reviewers = managerIdx >= 0 ? route.slice(0, managerIdx) : [p.actor];
      delete p.leadDirection;
      delete p.leadConsultation;
      p.state = "Review";
      p.actor = p.manager;
      desk.log(
        p,
        "System",
        "CEO heartbeat handed unresolved department review directly to " +
          desk.person(o, p.manager).name +
          " for final executive decision.",
        "settings",
        t.id,
      );
      desk.save(o, p);
      return true;
    }
    desk.attachLeadReviewEscalation(
      o,
      p,
      p.actor,
      "Escalated paused department review for CEO resolution. Latest feedback: " +
        lastFeedback.slice(0, 900),
    );
    desk.log(
      p,
      "System",
      "CEO heartbeat escalated repeated department review returns to " +
        desk.person(o, p.manager).name,
      "settings",
    );
    desk.save(o, p);
    return true;
  }

  if (limitsOffCeoRevisionResume && t?.output && !t.accepted) {
    const lastCeoReturn = [...p.log]
      .reverse()
      .find(
        (entry) =>
          entry.returned && entry.ticket === t.id && entry.person === p.manager,
      );
    if (lastCeoReturn?.text) {
      const neededRuns = Math.max(4, (t.reviewRoute?.length ?? 1) + 2);
      p.limit = Math.max(p.limit, p.used + neededRuns);
      delete p.reviewPause;
      delete p.reason;
      delete p.stepRecovery;
      t.original = t.output;
      delete t.output;
      t.automaticCorrection = true;
      t.correction = lastCeoReturn.text;
      t.feedback = lastCeoReturn.text.slice(0, 1500);
      t.reviewers = [];
      p.state = "Assigned";
      p.actor = t.employee;
      desk.log(
        p,
        p.manager,
        "CEO heartbeat dispatched executive revision instructions to " +
          desk.person(o, t.employee).name +
          ".",
        "settings",
        t.id,
      );
      desk.save(o, p);
      return true;
    }
  }

  if (p.reviewPause) return false;

  const ceoOwnedUnlimited =
    !desk.c.r.capacity(o).enforced && managerOwnsProject(p);
  const unconfirmedDraft =
    (managed || ceoOwnedUnlimited || !!p.publicResearch) &&
    !!t &&
    !t.output &&
    !t.accepted &&
    p.actor === t.employee &&
    !!p.reason?.startsWith("Could not confirm this step.");

  const unconfirmedReview =
    (managed || ceoOwnedUnlimited || !!p.publicResearch) &&
    !!t &&
    !!t.output &&
    !t.accepted &&
    p.actor !== t.employee &&
    !!p.reason?.startsWith("Could not confirm this step.");

  if (p.log.at(-1)?.kind !== "blocked") return false;
  const receipt = p.receipts?.at(-1);
  if (!receipt) {
    // First-step worker interruptions (e.g. host sleep/deadline expiry) can block
    // before any receipt is appended; recover boundedly when the draft is still intact.
    if (!unconfirmedDraft || !t) return false;
    const neededNoReceipt = 1 + (t.reviewRoute?.length ?? 1);
    if (!managed && p.limit - p.used < neededNoReceipt) return false;
    delete p.reason;
    delete p.stepRecovery;
    p.state = "Assigned";
    p.actor = t.employee;
    desk.log(
      p,
      "System",
      "Manager check resumed draft after interrupted host step",
      "settings",
    );
    desk.save(o, p);
    return true;
  }
  if (
    !unconfirmedDraft &&
    !unconfirmedReview &&
    receipt.actor !== p.actor &&
    !(
      managed &&
      (receipt.stage === "Assigned" ||
        (receipt.stage === "Review" && receipt.actor === p.manager))
    )
  )
    return false;

  const jobRow = db
    .prepare(
      "SELECT json_extract(body,'$.attempts[#-1].failure') failure, json_extract(body,'$.attempts[#-1].failureDetail') detail FROM work WHERE office=? AND event=?",
    )
    .get(o, receipt.event);
  const failure = jobRow?.failure ? String(jobRow.failure) : undefined;
  const detail = jobRow?.detail ? String(jobRow.detail) : undefined;
  const sandboxEligible = managed || !!p.publicResearch;
  if (
    failure === "sandbox-denied" &&
    (!sandboxEligible || (p.stepRecovery?.attempts ?? 0) >= 2)
  )
    return false;

  const planning = receipt.stage === "Planning" && !t;
  const review =
    (receipt.stage === "Review" && !!t?.output && !t.accepted) ||
    unconfirmedReview;
  const draft =
    (receipt.stage === "Assigned" &&
      !!t &&
      !t.output &&
      !t.accepted &&
      receipt.actor === t.employee) ||
    unconfirmedDraft;
  const clarifying =
    receipt.stage === "Assigned" &&
    !!t &&
    !t.output &&
    !t.accepted &&
    receipt.actor === p.manager;

  if (!planning && !review && !draft && !clarifying) return false;
  if (!managed && !isOngoing && !review && !draft) return false;

  const needed = planning
    ? 3
    : review
      ? 1
      : 1 + (t?.reviewRoute?.length ?? 1) + (clarifying ? 1 : 0);
  if (!managed && p.limit - p.used < needed) return false;

  // 1. Host restart (manager_drains) or host crash/interrupt
  const drained =
    receipt.result === "Canceled" &&
    !!db
      .prepare(
        "SELECT 1 FROM manager_drains WHERE office=? AND project=? AND event=? AND revision=?",
      )
      .get(o, p.id, receipt.event, p.revision - 1);
  const crashed =
    (managed || isOngoing || ceoOwnedUnlimited || !!p.publicResearch) &&
    (receipt.result === "Interrupted · review required" ||
      (receipt.result === "Stopped · error" && failure === "process-exit"));

  // 2. Temporary provider failure
  const transient =
    receipt.result === "Stopped · timeout" ||
    (receipt.result === "Stopped · error" && failure === "provider-transient");

  // 3. Format/length validation failure (managed goals only, including legacy repeatedDraftFailure)
  const validationFailure =
    managed &&
    draft &&
    (failure === "malformed-output" ||
      failure === "output-too-long" ||
      failure === "invalid-json") &&
    (receipt.result === "Stopped · error" ||
      !!p.reason?.startsWith(
        "The specialist could not produce a draft after manager guidance.",
      ));

  // 4. Invalid manager/supervisor structured JSON decision or unconfirmed review
  const invalidDecision =
    (review &&
      (unconfirmedReview ||
        p.reason?.startsWith(
          "The manager did not return a valid review decision.",
        ) ||
        (managed &&
          p.reason?.startsWith(
            "The supervisor did not return a valid review decision.",
          )))) ||
    (managed &&
      (planning || review || clarifying || unconfirmedDraft) &&
      (p.reason?.startsWith("Could not confirm this step.") ||
        failure === "invalid-json"));

  // 5. Bounded sandbox-denied recovery (managed goals and recurring publicResearch, max 2 attempts)
  const sandboxDenied =
    sandboxEligible &&
    failure === "sandbox-denied" &&
    (p.stepRecovery?.attempts ?? 0) < 2;

  if (
    !drained &&
    !crashed &&
    !transient &&
    !validationFailure &&
    !invalidDecision &&
    !sandboxDenied
  )
    return false;

  // Prevent inline scan recovery from immediately re-arming a step that just exhausted
  // its automatic retries in tryStepRecovery. Periodic 5-min heartbeat (fromHeartbeat=true)
  // and explicit host restart drains remain allowed within the bounded priorRecoveries cap
  // (except sandbox-denied, which is strictly capped at 2 attempts above).
  const stepPhase = p.leadConsultation
    ? "lead"
    : p.clarification || clarifying
      ? "clarify"
      : review
        ? "rev"
        : "draft";
  const currentStep = `${receipt.stage}:${receipt.actor}:${t?.id ?? "plan"}:${stepPhase}`;
  const maxStepAttempts = failure === "sandbox-denied" ? 2 : 3;
  if (
    !fromHeartbeat &&
    !drained &&
    p.stepRecovery &&
    p.stepRecovery.step === currentStep &&
    p.stepRecovery.attempts >= maxStepAttempts
  )
    return false;

  if (managed) {
    p.limit = Math.max(
      p.limit,
      p.used + Math.max(needed, MANAGER_CONTINUATION_RUN_CAP),
    );
  }

  delete p.reason;
  if (planning) {
    p.state = "Planning";
  } else if (review) {
    p.state = "Review";
    if (managed && receipt.actor === p.manager && p.actor !== p.manager) {
      const priorLead = p.actor;
      if (!p.leadConsultation && t && (t.reviewRoute?.length ?? 0) > 1) {
        const lastFeedback =
          [...p.log].reverse().find((e) => e.returned && e.ticket === t.id)
            ?.text || "Escalated department review interrupted before manager decision.";
        desk.attachLeadReviewEscalation(
          o,
          p,
          priorLead,
          "Resumed escalated department review after interruption. Latest feedback: " +
            lastFeedback.slice(0, 900),
        );
      } else {
        p.actor = p.manager;
      }
    }
  } else {
    p.state = "Assigned";
    if (draft && t) p.actor = t.employee;
  }

  if (validationFailure && t) {
    const step = `${p.state}:${p.actor}:${t.id}:draft`;
    p.stepRecovery = {
      step,
      attempts: 1,
      code: failure ?? "malformed-output",
      detail: detail || "Previous draft failed output validation.",
    };
    desk.log(
      p,
      "System",
      "Manager recovery resumed draft after validation failure",
      "settings",
    );
  } else if (invalidDecision) {
    const step = `${p.state}:${p.actor}:${t?.id ?? "plan"}:${review ? "rev" : clarifying ? "clarify" : "draft"}`;
    if (managed) {
      p.stepRecovery = {
        step,
        attempts: 1,
        code: "invalid-json",
        detail: "Previous structured decision was invalid.",
      };
    }
    desk.log(
      p,
      "System",
      "Manager check resumed " +
        (review ? "review" : planning ? "planning" : "draft") +
        " after invalid review",
      "settings",
    );
  } else if (sandboxDenied) {
    const step = `${p.state}:${p.actor}:${t?.id ?? "plan"}:${stepPhase}`;
    const prevAttempts =
      p.stepRecovery?.step === step ? p.stepRecovery.attempts : 0;
    p.stepRecovery = {
      step,
      attempts: prevAttempts + 1,
      code: "sandbox-denied",
      detail:
        detail ||
        "Previous attempt invoked a disabled shell or filesystem tool.",
    };
    desk.log(
      p,
      "System",
      "Manager recovery resumed " +
        (review ? "review" : planning ? "planning" : "draft") +
        " after sandbox tool denial",
      "settings",
    );
  } else {
    delete p.stepRecovery;
    desk.log(
      p,
      "System",
      "Manager check resumed " +
        (review ? "review" : planning ? "planning" : "draft") +
        " after " +
        (drained
          ? "host restart"
          : crashed
            ? "interrupted host step"
            : "temporary provider failure"),
      "settings",
    );
  }

  desk.save(o, p);
  return true;
}

export function managerPulse(
  desk: OfficeService,
  o: Office,
  manager: string,
  active: () => boolean,
  since = Date.now(),
) {
  const r = desk.c.r,
    db = r.db;
  ensurePulseTables(db);
  const current = () =>
    db
      .prepare(
        "SELECT checked,detail FROM manager_checks WHERE office=? AND manager=?",
      )
      .get(o, manager);
  desk.managerDrains.set(o, () => {
    if (desk.checks.list(o)[manager]?.minutes !== 5) return;
    recordOfficeDrains(desk, o, manager);
  });
  return (now = Date.now()) => {
    if (!active()) return current();
    let recovered = 0,
      waiting = 0;
    const resumedWorkflows = desk.recurringOperations.recoverAutoPaused(o, now);
    recovered += resumedWorkflows;
    for (const p of desk.list(o)) {
      if (p.manager !== manager) continue;
      if (
        p.state === "Review" ||
        p.state === "Planning" ||
        p.state === "Assigned"
      ) {
        if (
          !p.ownerPause &&
          !p.planFirst &&
          !r.holds.employee(o, p.actor).held
        ) {
          waiting++;
        }
        continue;
      }
      if (p.state !== "Needs input") continue;
      if (!managerOwnsProject(p) && !p.publicResearch) continue;
      if (
        desk.mobileSource(o, p) &&
        (!p.reviewPause?.unchanged ||
          pulseEligible({ ...p, reviewPause: undefined }, manager)) &&
        (desk.recoverMobileDraft(o, p) || desk.correctModule?.(o, p))
      ) {
        recovered++;
        continue;
      }
      if (p.ongoing && continueDepartment(desk, o, p, since)) {
        recovered++;
        continue;
      }
      if (recoverProject(desk, o, p, { manager, since }, true)) {
        recovered++;
        continue;
      }
    }
    const outreachDue =
      desk.recurringOperations.hasPendingAutonomousOutreach(o, now);
    const detail =
      "Manager check " +
      new Date(now).toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit",
      }) +
      " · " +
      recovered +
      " resumed · " +
      waiting +
      " reviews or questions" +
      (outreachDue ? " · CEO outreach review queued" : "");
    db.prepare("INSERT OR REPLACE INTO manager_checks VALUES(?,?,?,?)").run(
      o,
      manager,
      now,
      detail,
    );
    if (outreachDue)
      queueMicrotask(() => {
        if (active())
          void desk.recurringOperations
            .processCeoAutonomousOutreach(o)
            .catch(() => {});
      });
    if (waiting || recovered)
      queueMicrotask(() => {
        if (active()) void desk.resume(o);
      });
    return { checked: now, detail };
  };
}
