import type { OfficeService } from "./officeService.ts";
import type { Office } from "../../src/contracts.ts";
import { hashText, type Project } from "../projects/projects.ts";
import { projectMemory } from "../knowledge/projectMemory.ts";
import { evidence } from "../research/reviewEvidence.ts";
import { screenNote } from "../workspace/vault.ts";
import { ongoingProjectId, type OngoingSlot } from "./ongoingGoal.ts";
import { MANAGER_CONTINUATION_RUN_CAP } from "../../src/operations/ongoingRunCaps.ts";

export const departmentRewrite =
  "One compact department revision reserved within this assignment.";
// A returned draft needs a new slot. A malformed revision can reuse the
// current card when it still has room for every reviewer.
export function continueDepartment(
  desk: OfficeService,
  o: Office,
  p: Project,
  since: number,
) {
  const a = p.ongoing,
    t = p.tickets[0],
    pause = p.reviewPause,
    retry =
      !pause && t?.automaticCorrection && !t.output && p.actor === t.employee,
    draft = retry ? t.original : t?.output;
  const managedUnenforced = !!(
    a?.managerRuns && !desk.c.r.capacity(o).enforced
  );
  if (
    !a ||
    (!pause && !retry) ||
    pause?.unchanged ||
    p.state !== "Needs input" ||
    p.tickets.length !== 1 ||
    !t ||
    !draft ||
    t.accepted ||
    t.needsReplacement ||
    t.employee !== t.firstWriter ||
    t.reviewRoute?.length !== 2 ||
    t.assignedBy !== t.reviewRoute[0] ||
    t.reviewRoute[1] !== p.manager ||
    (pause &&
      (!t.reviewRoute.includes(p.actor) ||
        t.id !== pause.ticket ||
        hashText(draft) !== pause.digest)) ||
    (managedUnenforced
      ? p.limit < MANAGER_CONTINUATION_RUN_CAP
      : p.limit !== MANAGER_CONTINUATION_RUN_CAP) ||
    p.question ||
    p.ownerPause ||
    p.handoffRequired ||
    p.document ||
    p.attachment ||
    p.watch ||
    p.afterStep ||
    p.grants ||
    p.reads ||
    p.loan ||
    p.managerPermission ||
    p.publicResearch ||
    p.staleSkills ||
    p.clarification ||
    p.recall ||
    p.queuedRevisions?.length ||
    p.direction?.source === "owner" ||
    p.leadConsultation ||
    a.previousGoalDrafts ||
    desk.localChatOnly ||
    desk.paused() ||
    desk.checks.list(o)[p.manager]?.minutes !== 5
  )
    return false;
  const { r } = desk.c,
    db = r.db;
  db.exec("SAVEPOINT department_return");
  try {
    const snapshot = desk.ongoingGoals.get(o),
      g = snapshot?.record;
    const end = p.log.at(-1),
      receipt = p.receipts?.at(-1);
    // Before the first local draft, the signed review belongs to the parent.
    const parentLink = g?.escalation ?? g?.correction;
    const inherited =
      retry &&
      parentLink?.child === p.id &&
      !p.log.some((e) => e.kind === "draft");
    const source = inherited
      ? desk.list(o).find((x) => x.id === parentLink!.source)
      : p;
    if (!source) throw Error("Missing parent card");
    if (
      inherited &&
      (source.revision !== parentLink!.revision ||
        source.state !== "Needs input" ||
        source.manager !== p.manager ||
        source.tickets[0]?.employee !== t.employee ||
        source.tickets[0]?.task !== t.task ||
        source.tickets[0]?.criteria !== t.criteria ||
        source.tickets[0]?.output !== draft ||
        r.holds.recovery.blocked(o, "project", source.id) ||
        projectMemory(desk.c, o, source).stale)
    )
      throw Error("Source changed");
    const review = source.log.at(-2);
    const reviewed = { ...source.tickets[0], output: draft };
    const proof = evidence(o, { ...source, tickets: [reviewed] }, reviewed);
    const current = db
      .prepare("SELECT revision,body FROM projects WHERE office=? AND id=?")
      .get(o, p.id);
    if (
      !snapshot ||
      !g ||
      g.status !== "Paused" ||
      !g.ownerSupplied ||
      !g.managerContinuation ||
      (!retry && g.escalation) ||
      g.nextAssignmentAt !== undefined ||
      g.homepage ||
      (!managedUnenforced && g.runCap !== p.limit) ||
      g.projects.length !== a.slot ||
      (!retry && g.maxAssignments <= a.slot) ||
      g.id !== a.goalId ||
      g.projects.at(-1) !== p.id ||
      p.id !== ongoingProjectId(o, g.id, a.slot) ||
      current?.revision !== p.revision ||
      current.body !== JSON.stringify(p) ||
      !p.reason ||
      (!retry &&
        !/^(Reviewers returned this task |A correction and all reviews need )/.test(
          p.reason,
        )) ||
      g.reason !==
        `Paused because assignment ${a.slot} needs input: ${p.reason}` ||
      end?.kind !== "blocked" ||
      end.at < since ||
      end.ticket !== t.id ||
      end.revision !== p.revision ||
      end.text !== p.reason ||
      !review?.returned ||
      !t.reviewRoute.includes(review.person) ||
      review.digest !== hashText(draft) ||
      review.ticket !== reviewed.id ||
      !review.text.trim() ||
      !review.event ||
      !receipt ||
      receipt.actor !== p.actor ||
      (!retry &&
        (review.person !== p.actor ||
          review.event !== receipt.event ||
          receipt.stage !== "Review")) ||
      !proof.bound ||
      proof.versions.at(-1)?.findings.at(-1) !== source.log.length - 2 ||
      r.admissionFor(o, t.employee, p.settings).reason ||
      r.holds.state(o).held ||
      r.holds.recovery.blocked(o, "project", p.id) ||
      projectMemory(desk.c, o, p).stale ||
      !desk.validPlanner(o, { ...p, actor: t.assignedBy }) ||
      JSON.stringify(desk.reviewRoute(o, t.employee, p.manager)) !==
        JSON.stringify(t.reviewRoute)
    )
      throw Error("Return changed");
    for (const person of [t.employee, ...t.reviewRoute])
      r.holds.requireAvailable(o, person);
    screenNote(review.text);
    screenNote(draft);
    if (retry) {
      const failed = db
        .prepare("SELECT body FROM work WHERE office=? AND event=?")
        .get(o, receipt.event);
      const job = failed && JSON.parse(String(failed.body));
      if (
        p.limit - p.used < 1 + t.reviewRoute.length ||
        p.direction?.source !== "manager" ||
        p.direction.worker !== t.employee ||
        p.direction.ticket !== t.id ||
        !p.reason.startsWith(
          "The specialist could not produce a draft after manager guidance.",
        ) ||
        receipt.stage !== "Assigned" ||
        receipt.result !== "Stopped · error" ||
        end.event !== receipt.event ||
        job?.state !== receipt.result ||
        job.attempts.at(-1)?.failure !== "malformed-output" ||
        t.correction !== review.text ||
        t.feedback !== review.text.slice(0, 1500) ||
        p.log.some((x) => x.person === "System" && x.text === departmentRewrite)
      )
        throw Error("Not an eligible revision");
      const resumed = structuredClone(p);
      resumed.state = "Assigned";
      delete resumed.reason;
      desk.log(resumed, "System", departmentRewrite, "settings");
      desk.save(o, resumed);
      g.status = "Active";
      delete g.reason;
      g.updatedAt = Date.now();
      if (
        !db
          .prepare(
            "UPDATE ongoing_goals SET body=?,version=version+1 WHERE office=? AND version=?",
          )
          .run(JSON.stringify(g), o, snapshot.version).changes
      )
        throw Error("Goal changed");
      db.exec("RELEASE department_return");
      return true;
    }
    const previous = g.correction;
    if (previous) {
      const origin = desk.list(o).find((row) => row.id === previous.source);
      if (
        a.slot !== 2 ||
        g.maxAssignments !== 3 ||
        previous.child !== p.id ||
        previous.source !== g.projects[0] ||
        !origin ||
        origin.revision !== previous.revision ||
        origin.state !== "Needs input" ||
        origin.manager !== p.manager ||
        origin.tickets[0]?.employee !== t.employee ||
        origin.tickets[0]?.task !== t.task ||
        origin.tickets[0]?.criteria !== t.criteria ||
        origin.tickets[0]?.output === draft ||
        r.holds.recovery.blocked(o, "project", origin.id) ||
        projectMemory(desk.c, o, origin).stale
      )
        throw Error("Earlier assignment changed");
    }
    const slot = (a.slot + 1) as OngoingSlot,
      id = ongoingProjectId(o, g.id, slot);
    if (desk.list(o).some((row) => row.id === id)) throw Error("Slot occupied");
    desk.start(
      o,
      {
        id,
        goal: g.goal,
        success: g.success,
        employee: "",
        limit: g.runCap,
        due: "",
        recall: false,
      },
      undefined,
      {
        goalId: g.id,
        slot,
        maxAssignments: g.maxAssignments,
        prior: a.prior,
        completedTasks: a.completedTasks,
        ...(slot === g.maxAssignments ? { authorizeFollowUp: true } : {}),
      },
    );
    const child = desk.list(o).find((row) => row.id === id)!;
    if (child.manager !== p.manager || child.state !== "Planning")
      throw Error("Manager changed");
    child.briefing = p.briefing;
    child.actor = t.assignedBy;
    desk.assign(
      o,
      child,
      { employee: t.employee, task: t.task, criteria: t.criteria },
      t.assignedBy,
    );
    const ticket = child.tickets[0];
    ticket.original = draft;
    ticket.automaticCorrection = true;
    ticket.correction = ticket.feedback = review.text;
    desk.log(
      child,
      "System",
      "Department correction from assignment " +
        a.slot +
        " using the next approved slot.",
      "settings",
    );
    const link = { source: p.id, revision: p.revision, child: id };
    if (previous) {
      child.actor = child.manager;
      child.clarification = {
        ticket: ticket.id,
        worker: t.employee,
        at: Date.now(),
        text: "The department returned a corrected draft. Resolve the remaining internal decisions for the writer. Consolidate current.feedback into short, actionable guidance and check names against reporting. Preserve all required checks.",
      };
      desk.log(
        child,
        "System",
        "Escalated the repeated department return for company manager guidance.",
        "settings",
      );
      g.escalation = link;
    } else g.correction = link;
    desk.save(o, child);
    g.projects.push(id);
    g.status = "Active";
    delete g.reason;
    g.updatedAt = Date.now();
    if (
      !db
        .prepare(
          "UPDATE ongoing_goals SET body=?,version=version+1 WHERE office=? AND version=?",
        )
        .run(JSON.stringify(g), o, snapshot.version).changes
    )
      throw Error("Goal changed");
    db.exec("RELEASE department_return");
    return true;
  } catch {
    db.exec("ROLLBACK TO department_return; RELEASE department_return");
    return false;
  }
}

// Recover a saved guide, or route one genuine writer question after the
// CEO's initial unsolicited guidance. Do not repeat prior consultations.
export function restoreDepartmentGuidance(
  desk: OfficeService,
  o: Office,
  p: Project,
) {
  const t = p.tickets[0],
    end = p.log.at(-1),
    receipt = p.receipts?.at(-1);
  const { r } = desk.c,
    db = r.db;
  if (
    desk.paused() ||
    desk.localChatOnly ||
    p.state !== "Needs input" ||
    p.used !== p.receipts?.length ||
    p.tickets.length !== 1 ||
    !t?.automaticCorrection ||
    !t.original ||
    t.output ||
    t.accepted ||
    p.actor !== t.employee ||
    t.firstWriter !== p.actor ||
    t.needsReplacement ||
    p.ownerPause ||
    p.question ||
    p.document ||
    p.attachment ||
    p.grants ||
    p.handoffRequired ||
    p.reviewPause ||
    p.watch ||
    p.staleSkills ||
    p.queuedRevisions?.length ||
    receipt?.stage !== "Assigned" ||
    end?.event !== receipt.event ||
    end.kind !== "blocked" ||
    end.revision !== p.revision ||
    end.ticket !== t.id ||
    !p.log.some(
      (e) =>
        e.person === "System" &&
        e.text ===
          "Escalated the repeated department return for company manager guidance.",
    ) ||
    desk.checks.list(o)[p.manager]?.minutes !== 5 ||
    r.holds.state(o).held ||
    r.admissionFor(o, t.employee, p.settings).reason
  )
    return false;
  db.exec("SAVEPOINT saved_guidance");
  try {
    const snapshot = desk.ongoingGoals.get(o)!,
      g = snapshot.record,
      link = g.escalation!;
    const people = desk.reviewRoute(o, t.employee, p.manager);
    const projects = desk.list(o);
    const parent = projects.find((x) => x.id === link.source)!;
    const job = JSON.parse(
      String(
        db
          .prepare("SELECT body FROM work WHERE office=? AND event=?")
          .get(o, receipt.event)?.body,
      ),
    );
    const reply = JSON.parse(job.output);
    const question = reply.action === "ask";
    const sourceNotice = "Confirmed the complete returned draft for revision.";
    const alreadyAsked = p.log.some(
      (x) => x.person === t.employee && x.text.startsWith("Asked the manager"),
    );
    const sourceRequest =
      question &&
      alreadyAsked &&
      typeof reply.reason === "string" &&
      /^please provide the (?:current |latest |full |complete )?[\w -]{0,60}draft (?:to revise|for revision)[.;]/i.test(
        reply.reason,
      ) &&
      reply.reason.includes("returnedDraft") &&
      p.receipts.at(-2)?.actor === p.manager &&
      p.receipts.at(-2)?.stage === "Assigned" &&
      p.receipts.at(-2)?.result === "Manager guidance returned" &&
      p.receipts.at(-3)?.result === "Needs input" &&
      p.log.at(-2)?.text === p.direction?.text &&
      !/permission|access|authoriz|owner|spend|external|contact|publish|send|credentials/i.test(
        reply.reason,
      ) &&
      t.original.length <= 6000 &&
      !p.log.some((x) => x.text === sourceNotice);
    if (question) {
      if (
        receipt.actor !== t.employee ||
        receipt.result !== "Needs input" ||
        !p.reason?.startsWith(
          "The specialist could not produce a draft after manager guidance.",
        ) ||
        p.direction?.source !== "manager" ||
        p.direction.ticket !== t.id ||
        p.direction.worker !== t.employee ||
        p.limit - p.used < 2 + people.length ||
        p.receipts[0]?.actor !== p.manager ||
        p.receipts
          .slice(1, sourceRequest ? -2 : undefined)
          .some((x) => x.actor !== t.employee || x.stage !== "Assigned") ||
        (alreadyAsked && !sourceRequest) ||
        Object.keys(reply).length !== 2 ||
        typeof reply.reason !== "string" ||
        !reply.reason.trim() ||
        reply.reason.length > 1500
      )
        throw Error("Not a fresh question");
      screenNote(reply.reason);
    } else if (
      p.used !== 1 ||
      p.direction ||
      receipt.actor !== p.manager ||
      receipt.result !== "Review required" ||
      p.log.at(-2)?.text !==
        "Escalated the repeated department return for company manager guidance." ||
      reply.action !== "guide" ||
      typeof reply.reason !== "string" ||
      reply.reason.trim().length <= 1500 ||
      reply.reason.trim().length > 3000 ||
      reply.employee !== undefined
    )
      throw Error("Not a saved guide");
    const check = db
      .prepare(
        "SELECT since FROM manager_check_starts WHERE office=? AND person=?",
      )
      .get(o, p.manager);
    if (
      !check ||
      Number(check.since) > end.at ||
      !g.ownerSupplied ||
      !g.managerContinuation ||
      g.status !== "Paused" ||
      link.child !== p.id ||
      g.projects.at(-1) !== p.id ||
      p.ongoing?.goalId !== g.id ||
      p.ongoing.slot !== 3 ||
      (!(p.ongoing.managerRuns && !r.capacity(o).enforced) &&
        (g.runCap !== p.limit || p.limit !== MANAGER_CONTINUATION_RUN_CAP)) ||
      !g.correction ||
      g.correction.child !== parent.id ||
      parent.revision !== link.revision ||
      parent.tickets[0]?.output !== t.original ||
      parent.log.at(-2)?.text !== t.feedback ||
      people.length !== 2 ||
      people[0] !== t.assignedBy ||
      JSON.stringify(people) !== JSON.stringify(t.reviewRoute) ||
      JSON.stringify(projects.find((x) => x.id === p.id)) !==
        JSON.stringify(p) ||
      job.employee !== receipt.actor ||
      job.state !== "Answered" ||
      job.event !== receipt.event
    )
      throw Error("Stale decision");
    for (const id of [t.employee, ...people]) r.holds.requireAvailable(o, id);
    for (const id of g.projects) {
      const card = projects.find((x) => x.id === id)!;
      if (
        (id === g.correction.source &&
          card.revision !== g.correction.revision) ||
        r.holds.recovery.blocked(o, "project", id) ||
        projectMemory(desk.c, o, card).stale
      )
        throw Error("Review changed");
    }
    const resumed = structuredClone(p);
    resumed.actor = p.manager;
    resumed.state = "Assigned";
    delete resumed.reason;
    resumed.clarification = {
      ticket: t.id,
      worker: t.employee,
      text: question
        ? reply.reason.trim()
        : "Recover the saved internal guide.",
    };
    if (sourceRequest) {
      delete resumed.clarification;
      resumed.actor = t.employee;
      desk.log(resumed, "System", sourceNotice, "settings");
    } else if (question) {
      desk.log(
        resumed,
        t.employee,
        "Asked the manager · " + reply.reason.trim(),
        "settings",
      );
    } else {
      desk.decide(o, resumed, job.output);
      if (
        resumed.actor !== t.employee ||
        resumed.direction?.source !== "manager"
      )
        throw Error("Invalid guide");
      desk.log(
        resumed,
        "System",
        "Recovered the saved CEO guidance without another model call.",
        "settings",
      );
    }
    desk.save(o, resumed);
    g.status = "Active";
    delete g.reason;
    g.updatedAt = Date.now();
    if (
      !db
        .prepare(
          "UPDATE ongoing_goals SET body=?,version=version+1 WHERE office=? AND version=?",
        )
        .run(JSON.stringify(g), o, snapshot.version).changes
    )
      throw Error("Changed goal");
    db.exec("RELEASE saved_guidance");
    return true;
  } catch {
    db.exec("ROLLBACK TO saved_guidance; RELEASE saved_guidance");
    return false;
  }
}
