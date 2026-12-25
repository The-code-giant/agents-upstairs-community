import { randomUUID } from "node:crypto";
import type { Office } from "../../src/contracts.ts";
import type { OngoingGoalRecord, OngoingHost } from "./ongoingGoal.ts";
import type { OfficeService } from "./officeService.ts";
import { chart } from "../team/organization.ts";
import { hashText, type Project } from "../projects/projects.ts";
import { projectMemory } from "../knowledge/projectMemory.ts";
import { screenNote } from "../workspace/vault.ts";

const QA_DEPT_PATTERN = /\b(quality|qa|test|testing|assurance|verification|audit)\b/i;

// Create cards, never model calls. Planning, delegation and review still use the normal dispatcher.
export function staffDepartments(
  host: OngoingHost,
  o: Office,
  g: OngoingGoalRecord,
  primary: Project,
) {
  const people = host.c.people(o);
  const owner = people.find((x) => x.id === primary.manager);
  const writer = people.find((x) => x.id === primary.tickets[0]?.employee);
  if (!owner || !writer) throw Error("Check the current team.");
  const seats = chart(host.c, o);
  const covered = new Set([
    seats.find((x) => x.name === writer.name)?.department,
  ]);
  const phase1Seats: typeof seats = [];
  const phase2Seats: typeof seats = [];
  for (const seat of seats) {
    if (
      !seat.department ||
      covered.has(seat.department) ||
      seat.lead !== owner.name ||
      !people.some((x) => x.name === seat.name && x.role === "Researcher")
    )
      continue;
    covered.add(seat.department);
    if (QA_DEPT_PATTERN.test(seat.department + " " + seat.specialty)) {
      phase2Seats.push(seat);
    } else {
      phase1Seats.push(seat);
    }
  }
  g.departmentCards = [];
  const phase1Ids = [primary.id];
  const spawn = (
    seat: (typeof seats)[number],
    dependsOnProjects?: string[],
  ) => {
    const id = randomUUID();
    const focus = seat.department + " · " + seat.name;
    screenNote(focus);
    host.start(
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
      { goalId: g.id, slot: 1, managerRuns: true, department: focus },
      dependsOnProjects,
    );
    g.departmentCards!.push(id);
    return id;
  };
  for (const seat of phase1Seats) {
    phase1Ids.push(spawn(seat));
  }
  for (const seat of phase2Seats) {
    spawn(seat, phase1Ids);
  }
}

// Explicit owner conversion of a previously capped, returned internal draft.
// Never infer authorization from an inherited daily setting on legacy projects.
export function resumeReviewedGoal(
  desk: OfficeService,
  o: Office,
  goal: string,
  project: string,
  revision: number,
) {
  const r = desk.c.r,
    db = r.db;
  db.exec("SAVEPOINT manager_run_conversion");
  try {
    const snapshot = desk.ongoingGoals.get(o);
    const g = snapshot?.record;
    const p = desk.list(o).find((x) => x.id === project);
    const t = p?.tickets[0],
      review = p?.log.at(-2);
    if (
      !snapshot ||
      !g ||
      !p ||
      g.id !== goal ||
      g.projects.at(-1) !== project ||
      !g.ownerSupplied ||
      !g.managerContinuation ||
      g.status !== "Paused" ||
      g.managerRuns ||
      p.ongoing?.goalId !== goal ||
      p.revision !== revision ||
      p.state !== "Needs input" ||
      !p.reason?.startsWith("A correction and all reviews need ") ||
      !t?.output ||
      t.accepted ||
      p.tickets.length !== 1 ||
      p.ownerPause ||
      p.question ||
      p.afterStep ||
      p.handoffRequired ||
      p.watch ||
      p.grants ||
      p.document ||
      p.attachment ||
      p.reviewPause?.ticket !== t.id ||
      p.reviewPause.digest !== hashText(t.output) ||
      !review?.returned ||
      review.ticket !== t.id ||
      review.digest !== p.reviewPause.digest ||
      review.person !== p.actor ||
      !review.event ||
      review.event !== p.receipts?.at(-1)?.event ||
      !t.reviewRoute?.includes(p.actor) ||
      JSON.stringify(t.reviewRoute) !==
        JSON.stringify(desk.reviewRoute(o, t.employee, p.manager)) ||
      desk.localChatOnly ||
      desk.paused() ||
      r.capacity(o).enforced ||
      r.admissionFor(o, t.employee, p.settings).reason ||
      r.holds.state(o).held ||
      r.holds.recovery.blocked(o, "project", p.id) ||
      projectMemory(desk.c, o, p).stale
    )
      throw Error("Not a current eligible run shortfall.");
    for (const who of [t.employee, ...t.reviewRoute])
      r.holds.requireAvailable(o, who);
    screenNote(review.text);
    g.managerRuns = true;
    g.coverDepartments = true;
    g.status = "Active";
    delete g.reason;
    g.updatedAt = Date.now();
    p.ongoing.managerRuns = true;
    delete p.reviewPause;
    delete p.reason;
    t.original = t.output;
    delete t.output;
    t.automaticCorrection = true;
    t.correction = review.text;
    t.feedback = review.text.slice(0, 1500);
    p.state = "Assigned";
    p.actor = t.employee;
    desk.log(
      p,
      "Owner",
      "Authorized manager-controlled internal runs and department work for this goal.",
      "settings",
    );
    desk.save(o, p);
    if (
      !db
        .prepare(
          "UPDATE ongoing_goals SET body=?,version=version+1 WHERE office=? AND version=?",
        )
        .run(JSON.stringify(g), o, snapshot.version).changes
    )
      throw Error("Goal changed");
    db.exec("RELEASE manager_run_conversion");
  } catch (e) {
    db.exec(
      "ROLLBACK TO manager_run_conversion; RELEASE manager_run_conversion",
    );
    throw e;
  }
}
