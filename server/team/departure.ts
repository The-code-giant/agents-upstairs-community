import { readEvents, settleReads } from "../research/independentReads.ts";
import type { Office } from "../../src/contracts.ts";
import type { OfficeService } from "../operations/officeService.ts";
import { departureEvidence } from "../knowledge/lessons.ts";
import { screenNote } from "../workspace/vault.ts";
import { z } from "zod";
import { hashText } from "../projects/projects.ts";

const brief = z.object({
  recipient: z.string().min(1),
  text: z.string().trim().min(2).max(800),
  days: z.union([z.literal(7), z.literal(30), z.literal(90)]),
}).strict();

export function impact(board: OfficeService, o: Office, id: string, input?: unknown) {
  const employee = board.person(o, id);
  if (employee.role === "Manager") throw Error("The office needs its manager.");
  const { db } = board.c.r;
  const heartbeat = db
    .prepare(
      "SELECT minutes,revision FROM employee_checks WHERE office=? AND person=?",
    )
    .get(o, id);
  const proposed = db
    .prepare(
      "SELECT minutes FROM proposed_heartbeats WHERE office=? AND person=?",
    )
    .get(o, id);
  const schedule = db
    .prepare(
      "SELECT status,revision,due,rule FROM report_schedules WHERE office=? AND person=? AND status<>'Archived'",
    )
    .get(o, id);
  const pending = db
    .prepare(
      "SELECT id FROM report_receipts WHERE office=? AND person=? AND reviewed=0 ORDER BY id",
    )
    .all(o, id);
  const leads = db
    .prepare(
      "SELECT department,revision FROM department_leads WHERE office=? AND person=? ORDER BY department",
    )
    .all(o, id);
  const duties = {
    minutes: Number(heartbeat?.minutes ?? 0),
    proposed: Number(proposed?.minutes ?? 0),
    report: schedule
      ? { status: String(schedule.status), due: Number(schedule.due) }
      : undefined,
    departments: leads.map((l) => String(l.department)),
    pending: pending.length,
  };
  const roster = board.c.people(o);
  const lines = new Map(db.prepare(
    "SELECT id,department,lead FROM reporting WHERE office=? ORDER BY id"
  ).all(o).map(row => [String(row.id), { department: String(row.department), lead: String(row.lead) }]));
  const reports = roster.filter(e => lines.get(e.id)?.lead === id);
  const department = lines.get(id)?.department;
  const root = roster.find(e => e.role === "Manager")!;
  // Every possible successor must still reach the office manager after removal.
  function independent(person: string) {
    const visited = new Set([id]);
    while (person !== root.id) {
      if (visited.has(person)) return false;
      visited.add(person);
      const parent = lines.get(person)?.lead;
      if (!parent) return false;
      person = parent;
    }
    return true;
  }
  const successors = reports.length && department ? roster
    .filter(e => e.role !== "Manager" && lines.get(e.id)?.department === department &&
      independent(e.id) && !board.c.r.holds.employee(o,e.id).held)
    .map(({id,name}) => ({id,name})) : [];
  const direct = new Set(reports.map(r => r.id));
  const allProjects = board.list(o);
  const evidence = departureEvidence(board.c, o, id, allProjects);
  const personal = db.prepare(
    "SELECT n.id, s.expires FROM notebook n JOIN note_scope s USING(office,id) WHERE n.office=? AND n.scope='person' AND n.target=? AND (s.expires IS NULL OR s.expires>?) ORDER BY n.id",
  ).all(o,id,Date.now());
  const recipients = roster.filter(e => e.id !== id && !board.c.r.holds.employee(o,e.id).held)
    .map(({id,name}) => ({id,name}));
  const handover = brief.optional().parse(input);
  if (handover) {
    screenNote(handover.text);
    if (!recipients.some(e => e.id === handover.recipient))
      throw Error("Choose an available teammate in this office.");
  }
  const projects = allProjects
    .filter(
      (p) =>
        !["Complete", "Canceled"].includes(p.state) &&
        (p.actor === id ||
          p.reads?.some((t) => !t.result && t.employee === id) ||
          p.loan?.employee === id ||
          p.briefing?.some((b) => b.from === id || b.to === id) ||
          [...p.tickets, ...(p.queuedRevisions ?? [])].some(
            (t) =>
              t.employee === id ||
              direct.has(t.employee) ||
              t.reviewRoute?.includes(id) ||
              t.reviewers?.includes(id),
          )),
    )
    .map(({ id, goal, revision }) => ({ id, goal, revision }));
  const goals = board.companyGoals
    .view(o, [])
    .goals.filter((g) => g.owner.id === id && g.status === "Active")
    .map(({ id, title, version }) => ({ id, title, version }));
  const missions = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='missions'",
    )
    .get()
    ? db
        .prepare(
          `SELECT id,body FROM missions WHERE office=? AND json_extract(body,'$.state') IN ('Queued','Running','Budget paused','Waiting for quota')
 AND EXISTS(SELECT 1 FROM json_each(missions.body,'$.grant.employees') WHERE value=?) ORDER BY id`,
        )
        .all(o, id)
        .map((row) => ({
          id: String(row.id),
          goal: String(JSON.parse(String(row.body)).objective),
          stamp: hashText(String(row.body)),
        }))
    : [];
  return {
    name: employee.name,
    knowledge: {
      personal: personal.length,
      lessons: evidence.lessons.length,
      accepted: evidence.projects.filter(p => p.complete).length,
      open: evidence.projects.filter(p => !p.complete).length,
    },
    recipients,
    handover,
    duties,
    successors,
    reports: reports.map((e) => e.name),
    projects,
    goals,
    missions,
    digest: hashText(
      JSON.stringify([
        o,
        id,
        employee.name,
        evidence, personal, handover,
        handover && recipients.find(e => e.id === handover.recipient),
        heartbeat,
        proposed,
        schedule,
        pending,
        leads,
        reports,
        department,
        successors,
        projects,
        missions,
        goals,
      ]),
    ),
  };
}

export function depart(board: OfficeService, o: Office, id: string, digest: string, successor?: string, input?: unknown) {
  const r = board.c.r,
    db = r.db;
  const events: string[] = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    const review = impact(board, o, id, input);
    if (digest !== review.digest)
      throw Error("Work changed. Review the departure again.");
    if (successor !== undefined) {
      if (!review.successors.some(candidate => candidate.id === successor))
        throw Error("Choose an available supervisor from this department.");
      // Move only direct reports before the roster falls back to the office manager.
      db.prepare("UPDATE reporting SET lead=? WHERE office=? AND lead=?").run(successor,o,id);
    }
    const affected = new Set(review.projects.map((p) => p.id));
    for (const p of board.list(o)) {
      if (!affected.has(p.id)) continue;
      const event = "talk-" + p.step;
      events.push(event, ...readEvents(p));
      settleReads(board, o, p, true);
      const job = db
        .prepare(
          "SELECT json_array_length(body,'$.attempts') n FROM work WHERE office=? AND event=?",
        )
        .get(o, event);
      if (job && !p.receipts?.some((x) => x.event === event))
        p.used += Number(job.n);
      p.state = "Needs input";
      p.actor = p.manager;
      delete p.reviewUntil;
      delete p.approval;
      // Keep prior authorship for the audit trail. Reopened work needs a fresh selection.
      for (const task of [...p.tickets, ...(p.queuedRevisions ?? [])])
        if (task.employee === id) task.needsReplacement = true;
      delete p.briefing;
      if (
        p.document &&
        ["Approved", "Private draft"].includes(p.document.state)
      )
        p.document.state = "Revoked";
      if (p.loan?.employee === id) delete p.loan;
      p.grants = p.grants?.filter((g) => !g.startsWith(id + ":"));
      const readerLeft = p.reads?.some((t) => t.employee === id && !t.result);
      // Resolve direct replacements from live tickets and reads, even while another
      // person's work is still paused. Only indirect blockers lose their reference.
      if (
        !readerLeft &&
        ![...p.tickets, ...(p.queuedRevisions ?? [])].some(
          (t) => t.employee === id,
        )
      )
        p.indirectDepartures = [...(p.indirectDepartures ?? []), id];
      p.handoffRequired =
        !!p.tickets.length &&
        (!readerLeft || p.tickets.some((t) => t.needsReplacement));
      if (!p.handoffRequired && p.tickets.length)
        p.actor = p.tickets.at(-1)!.employee;
      p.reason =
        review.name +
        " left the team. " +
        (p.handoffRequired
          ? "Choose a specialist and describe what to do next. Earlier drafts remain in Activity."
          : p.reads?.some((t) => t.employee === id && !t.result)
            ? "Choose a new reader before resuming."
            : "Give the manager instructions to resume planning.");
      board.log(p, "Owner", p.reason, "blocked");
      board.save(o, p);
    }
    for (const m of review.missions) {
      const running = db
        .prepare(
          "SELECT json_extract(body,'$.dispatch.event') event FROM missions WHERE office=? AND id=?",
        )
        .get(o, m.id);
      if (
        typeof running?.event === "string" &&
        running.event.startsWith("flow-")
      )
        events.push(running.event);
      db.prepare(
        "UPDATE missions SET body=json_remove(json_set(body,'$.state','Needs reassignment'),'$.dispatch') WHERE office=? AND id=?",
      ).run(o, m.id);
    }
    db.prepare(
      "UPDATE employee_checks SET revision=revision+1,minutes=0,due=0 WHERE office=? AND person=?",
    ).run(o, id);
    db.prepare(
      "UPDATE report_schedules SET revision=revision+1,status='Employee inactive',due=0 WHERE office=? AND person=? AND status<>'Archived'",
    ).run(o, id);
    db.prepare(
      "DELETE FROM proposed_heartbeats WHERE office=? AND person=?",
    ).run(o, id);
    if (review.handover) {
      const {recipient, text, days} = review.handover;
      board.notes.edit(o, {scope:"person", target:recipient, text, days}, "Owner handover");
    }
    r.team.apply(o, { kind: "retire", employee: id });
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  r.revoke(o, id);
  for (const event of events) r.stop(o, event);
}
