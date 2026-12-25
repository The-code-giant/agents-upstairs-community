import type { Office } from "../../src/contracts.ts";
import type { Project, Projects } from "../projects/projects.ts";
import { projectMemory } from "../knowledge/projectMemory.ts";
import { screenNote } from "../workspace/vault.ts";

export function managedInternalDraft(p: Project) {
  const t = p.tickets[0];
  return !!(
    p.ongoing?.managerRuns &&
    p.tickets.length === 1 &&
    t &&
    !t.accepted &&
    !t.output &&
    !t.needsReplacement &&
    !p.ownerPause &&
    !p.reviewPause &&
    !p.handoffRequired &&
    !p.question &&
    !p.afterStep &&
    !p.watch &&
    !p.document &&
    !p.attachment &&
    !p.grants &&
    !p.loan &&
    !p.checklist &&
    !p.recall &&
    !p.publicResearch &&
    !p.staleSkills &&
    !p.managerPermission &&
    !p.queuedRevisions?.length &&
    !p.leadConsultation &&
    p.direction?.source !== "owner"
  );
}

export function internalRevision(p: Project) {
  const t = p.tickets[0];
  return !!(
    managedInternalDraft(p) &&
    t?.original &&
    t.automaticCorrection &&
    t.feedback
  );
}

export function eligibleConsultees(board: Projects, o: Office, p: Project) {
  const t = p.tickets.at(-1);
  if (!t) return [];
  return board.c
    .people(o)
    .filter(
      (e) =>
        e.role === "Researcher" &&
        e.id !== t.employee &&
        !t.reviewRoute?.includes(e.id) &&
        !board.c.r.holds.employee(o, e.id).held &&
        board.c.r.team.authorized(o, e.id),
    );
}

export function newInternalQuestion(p: Project, text: string) {
  const t = p.tickets[0];
  if (!t || !managedInternalDraft(p) || p.direction?.source !== "manager")
    return false;
  const normalize = (value: string) =>
    value.toLowerCase().replace(/\s+/g, " ").trim();
  const priorQuestions = p.log.filter(
    (e) =>
      e.ticket === t.id &&
      e.person === t.employee &&
      e.text.startsWith("Asked the manager · "),
  );
  if (priorQuestions.length >= 5) return false;
  const target = normalize("Asked the manager · " + text);
  return !priorQuestions.some((e) => normalize(e.text) === target);
}

export function namedReport(board: Projects, o: Office, p: Project) {
  const t = p.tickets[0],
    q = p.clarification;
  if (
    !q ||
    !internalRevision(p) ||
    p.reads ||
    q.ticket !== t.id ||
    q.worker !== t.employee ||
    p.actor !== p.manager ||
    board.c.r.capacity(o).enforced
  )
    return;
  const matches = board.c
    .people(o)
    .filter(
      (e) =>
        e.role === "Researcher" &&
        e.id !== t.employee &&
        !t.reviewRoute?.includes(e.id) &&
        board.supervisor(o, e.id) === t.employee &&
        q.text.toLowerCase().includes(e.name.toLowerCase()) &&
        [t.task, t.criteria, t.feedback, p.direction?.text].some((v) =>
          v?.toLowerCase().includes(e.name.toLowerCase()),
        ),
    );
  return matches.length === 1 ? matches[0] : undefined;
}

export function savedWorkerQuestion(board: Projects, o: Office, p: Project) {
  const t = p.tickets[0],
    receipt = p.receipts?.at(-1),
    end = p.log.at(-1),
    r = board.c.r;
  if (
    p.state !== "Needs input" ||
    !managedInternalDraft(p) ||
    p.clarification ||
    p.reads?.some((item) => !item.result) ||
    !p.reason?.startsWith(
      "The specialist could not produce a draft after manager guidance.",
    ) ||
    p.actor !== t.employee ||
    p.direction?.worker !== t.employee ||
    p.direction.ticket !== t.id ||
    receipt?.actor !== t.employee ||
    receipt.stage !== "Assigned" ||
    (receipt.result !== "Needs input" && receipt.result !== "Stopped · error") ||
    end?.event !== receipt.event ||
    end.kind !== "blocked" ||
    end.revision !== p.revision ||
    end.ticket !== t.id ||
    end.text !== p.reason ||
    !t.reviewRoute ||
    r.capacity(o).enforced ||
    r.holds.state(o).held ||
    r.holds.recovery.blocked(o, "project", p.id) ||
    r.admissionFor(o, t.employee, p.settings).reason ||
    projectMemory(board.c, o, p).stale ||
    !r.team.authorized(o, t.employee) ||
    JSON.stringify(board.reviewRoute(o, t.employee, p.manager)) !==
      JSON.stringify(t.reviewRoute)
  )
    return;
  for (const id of [t.employee, ...t.reviewRoute])
    r.holds.requireAvailable(o, id);
  const row = r.db
    .prepare("SELECT body FROM work WHERE office=? AND event=?")
    .get(o, receipt.event);
  if (!row) return;
  const job = JSON.parse(String(row.body));
  if (receipt.result === "Stopped · error") {
    const failure = String(job.attempts?.at(-1)?.failure ?? "");
    if (
      job.state === receipt.result &&
      job.event === receipt.event &&
      job.employee === t.employee &&
      (failure === "malformed-output" || failure === "output-too-long")
    )
      return { retry: true, failure } as const;
    return;
  }
  if (
    job.state !== "Answered" ||
    job.event !== receipt.event ||
    job.employee !== t.employee
  )
    return;
  const reply = JSON.parse(job.output);
  if (
    reply?.action !== "ask" ||
    Object.keys(reply).length !== 2 ||
    typeof reply.reason !== "string" ||
    !reply.reason.trim() ||
    reply.reason.length > 1500 ||
    !newInternalQuestion(p, reply.reason)
  )
    return;
  screenNote(reply.reason);
  return String(reply.reason).trim();
}
