import { test } from "node:test";
import assert from "node:assert/strict";
import { kanbanMeta, kanbanStatus } from "../../../src/projects/kanban.ts";
import type { WorkProject } from "../../../src/projects/taskHandoff.ts";

const names: Record<string, string> = {
  m: "Manager",
  w: "Writer",
  r: "Reviewer",
  a: "Assessor",
  l: "Lead",
};
const name = (id: string) => names[id] ?? id;

const departments: Record<string, string> = {
  m: "Executive",
  w: "Marketing",
  r: "Engineering",
  a: "Finance",
  l: "Engineering",
};

const base = {
  id: "proj-1",
  goal: "Ship Q4 launch plan",
  manager: "m",
  actor: "w",
  state: "Assigned",
  running: false,
  used: 1,
  limit: 6,
  memory: { stale: false },
  tickets: [{ id: "t1", employee: "w", task: "Draft launch brief", criteria: "Clear plan" }],
  log: [],
  comparisons: [],
} as unknown as WorkProject;

test("attributes responsible person accurately across Owner, writer, reviewer, manager and assessor", () => {
  // Writer actively drafting: responsibleId is writer, writerId omitted to avoid duplication
  const drafting = kanbanMeta({ ...base, running: true }, name, departments);
  assert.equal(drafting.responsibleId, "w");
  assert.equal(drafting.writerId, undefined);
  assert.equal(drafting.writerName, undefined);

  // Reviewer reviewing writer's draft: responsibleId is reviewer, writer shown separately
  const inReview = kanbanMeta(
    { ...base, state: "Review", actor: "r" },
    name,
    departments,
  );
  assert.equal(inReview.responsibleId, "r");
  assert.equal(inReview.writerId, "w");
  assert.equal(inReview.writerName, "Writer");

  // Ready for Owner review: responsibleId is undefined (Owner), writer shown separately
  const ownerReady = kanbanMeta(
    { ...base, state: "Ready", actor: "m" },
    name,
    departments,
  );
  assert.equal(kanbanStatus({ ...base, state: "Ready", actor: "m" }, name).owner, "Owner");
  assert.equal(ownerReady.responsibleId, undefined);
  assert.equal(ownerReady.writerId, "w");
  assert.equal(ownerReady.writerName, "Writer");
  assert.equal(ownerReady.nextAction, "Owner decision needed");

  // Owner pause / question / handoff: responsibleId is undefined, never misattributed to writer
  const paused = kanbanMeta({ ...base, ownerPause: "Assigned" }, name, departments);
  assert.equal(paused.responsibleId, undefined);
  assert.equal(paused.writerId, "w");
  assert.equal(paused.writerName, "Writer");

  // Closed / recovery-held: manager owns the record
  const completed = kanbanMeta({ ...base, state: "Complete" }, name, departments);
  assert.equal(completed.responsibleId, "m");
  assert.equal(completed.writerId, "w");
  assert.equal(completed.nextAction, undefined);

  const recovery = kanbanMeta({ ...base, recoveryHeld: true }, name, departments);
  assert.equal(recovery.responsibleId, "m");
  assert.equal(recovery.writerId, "w");
  assert.equal(recovery.nextAction, "Review recovery hold");
});

test("pending cross-department assessment attributes assessor as responsible and writer separately", () => {
  const reads = [
    { requestedBy: "w", employee: "a", question: "Check budget impact", step: "s1", pin: "p1" },
    { requestedBy: "w", employee: "r", question: "Check tech scope", step: "s2", pin: "p2" },
  ];
  const p = { ...base, running: true, reads } as WorkProject;
  const status = kanbanStatus(p, name);
  assert.deepEqual(status, {
    lane: "In progress",
    detail: "Preparing a team assessment",
    owner: "Assessor",
  });
  const meta = kanbanMeta(p, name, departments);
  assert.equal(meta.responsibleId, "a");
  assert.equal(meta.writerId, "w");
  assert.equal(meta.writerName, "Writer");
  assert.equal(meta.dependency, "Waiting on Assessor (2 pending)");
});

test("owner-started parallel reads without requestedBy surface team assessments status", () => {
  const reads = [
    { employee: "a", question: "Audit Q4 numbers", step: "r1", pin: "p1" },
    { employee: "r", question: "Check architecture", step: "r2", pin: "p2" },
  ];
  const queued = { ...base, running: false, reads } as WorkProject;
  assert.deepEqual(kanbanStatus(queued, name), {
    lane: "Queued",
    detail: "Waiting for team assessments",
    owner: "Assessor",
  });
  const active = { ...base, running: true, reads } as WorkProject;
  assert.deepEqual(kanbanStatus(active, name), {
    lane: "In progress",
    detail: "Running team assessments",
    owner: "Assessor",
  });
  const meta = kanbanMeta(
    {
      ...active,
      readStatus: [
        { state: "Running", attempts: 1 },
        { state: "Waiting", attempts: 2 },
      ],
    } as WorkProject,
    name,
    departments,
  );
  assert.equal(meta.responsibleId, "a");
  assert.equal(meta.writerId, "w");
  assert.equal(meta.dependency, "Waiting on Assessor (2 pending)");
  assert.equal(meta.runsLabel, "1/6 runs · 3 read attempts");
});

test("quotaWait surfaces provider capacity queue without overriding Closed or Blocked", () => {
  const waiting = {
    ...base,
    quotaWait: { attempts: 2, estimated: true },
  } as WorkProject;
  assert.deepEqual(kanbanStatus(waiting, name), {
    lane: "Queued",
    detail: "Waiting for provider capacity",
    owner: "Writer",
  });
  const meta = kanbanMeta(waiting, name, departments);
  assert.equal(meta.responsibleId, "w");
  assert.equal(meta.nextAction, "Waiting for capacity");
  assert.equal(meta.runsLabel, "1/6 runs · 2 quota waits");

  // Closed and Blocked take precedence over quotaWait
  assert.equal(
    kanbanStatus({ ...waiting, state: "Complete" }, name).lane,
    "Closed",
  );
  assert.equal(
    kanbanStatus({ ...waiting, ownerPause: "Assigned" }, name).lane,
    "Blocked",
  );
});

test("runOffer, reviewPause with return count, and handoffRequired expose concrete next actions", () => {
  const offer = {
    ...base,
    state: "Needs input",
    reason: "Project reached its run limit.",
    runOffer: {
      needed: 3,
      scope: "s",
      stage: "the draft and review",
      amount: 3,
      expires: Date.now() + 60000,
      signature: "sig",
      ceiling: false,
    },
  } as WorkProject;
  const offerMeta = kanbanMeta(offer, name, departments);
  assert.equal(offerMeta.responsibleId, undefined);
  assert.equal(offerMeta.writerName, "Writer");
  assert.equal(offerMeta.nextAction, "Approve +3 runs");

  const pausedReview = {
    ...base,
    state: "Needs input",
    reviewPause: { ticket: "t1", digest: "d2" },
    reviewReturns: 2,
    log: [
      { at: 1, person: "w", text: "v1", kind: "draft", ticket: "t1" },
      { at: 2, person: "r", text: "fix", kind: "review", ticket: "t1", returned: true },
      { at: 3, person: "w", text: "v2", kind: "draft", ticket: "t1" },
      { at: 4, person: "r", text: "fix again", kind: "review", ticket: "t1", returned: true },
    ],
  } as unknown as WorkProject;
  const reviewMeta = kanbanMeta(pausedReview, name, departments);
  assert.equal(reviewMeta.responsibleId, undefined);
  assert.equal(reviewMeta.writerName, "Writer");
  assert.equal(reviewMeta.dependency, "2 review returns");
  assert.equal(reviewMeta.nextAction, "Resolve returned draft (2 returns)");
  assert.equal(reviewMeta.evidence, "2 drafts · Returned");

  const handoffProject = {
    ...base,
    handoffRequired: true,
  } as WorkProject;
  const handoffMeta = kanbanMeta(handoffProject, name, departments);
  assert.equal(handoffMeta.responsibleId, undefined);
  assert.equal(handoffMeta.nextAction, "Choose replacement");
});

test("stepRecovery reports automatic retry status and recovery cue in Planning, Assigned and Review", () => {
  for (const state of ["Planning", "Assigned", "Review"] as const) {
    const queued = {
      ...base,
      state,
      actor: state === "Review" ? "r" : "w",
      running: false,
      stepRecovery: { attempts: 2, code: "transient_timeout" },
    } as unknown as WorkProject;
    assert.deepEqual(kanbanStatus(queued, name), {
      lane: "Queued",
      detail: "Retrying automatically (attempt 2/3)",
      owner: state === "Review" ? "Reviewer" : "Writer",
    });
    const meta = kanbanMeta(queued, name, departments);
    assert.equal(meta.responsibleId, state === "Review" ? "r" : "w");
    assert.equal(meta.nextAction, "Auto-recovering (attempt 2/3)");

    const running = { ...queued, running: true } as unknown as WorkProject;
    assert.equal(kanbanStatus(running, name).lane, "In progress");
  }
});

test("extracts department badge with ongoing override and formats ongoing dependencies and runs", () => {
  // Ongoing department takes precedence over employee department map
  const ongoingProject = {
    ...base,
    used: 3,
    ongoing: {
      goalId: "g1",
      slot: 2,
      department: "Growth",
      managerRuns: true,
    },
  } as unknown as WorkProject;
  const ongoingMeta = kanbanMeta(ongoingProject, name, departments);
  assert.equal(ongoingMeta.department, "Growth");
  assert.equal(ongoingMeta.dependency, "Depends on Assignment 1");
  assert.equal(ongoingMeta.runsLabel, "3 runs · CEO controlled");

  // Falls back to task employee department, then actor department
  const taskDeptMeta = kanbanMeta(base, name, departments);
  assert.equal(taskDeptMeta.department, "Marketing");

  const actorDeptMeta = kanbanMeta(
    { ...base, tickets: [], actor: "r", state: "Planning" } as unknown as WorkProject,
    name,
    departments,
  );
  assert.equal(actorDeptMeta.department, "Engineering");

  // Lead consultation dependency
  const leadConsult = {
    ...base,
    state: "Review",
    actor: "m",
    tickets: [{ id: "t1", employee: "w", task: "Draft", criteria: "OK", output: "Body" }],
    leadConsultation: {
      stage: "Review",
      lead: "l",
      binding: "b1",
      text: "Should we change scope?",
      at: 100,
    },
  } as unknown as WorkProject;
  const leadMeta = kanbanMeta(leadConsult, name, departments);
  assert.equal(leadMeta.responsibleId, "m");
  assert.equal(leadMeta.dependency, "Lead waiting for manager guidance");
});

test("computes evidence summary across draft counts and review states", () => {
  // No drafts yet
  assert.equal(kanbanMeta(base, name).evidence, undefined);

  // 1 draft without review yet
  const oneDraft = {
    ...base,
    log: [{ at: 1, person: "w", text: "d1", kind: "draft", ticket: "t1" }],
  } as unknown as WorkProject;
  assert.equal(kanbanMeta(oneDraft, name).evidence, "1 draft");

  // 2 drafts in review
  const twoInReview = {
    ...base,
    state: "Review",
    actor: "r",
    log: [
      { at: 1, person: "w", text: "d1", kind: "draft", ticket: "t1" },
      { at: 2, person: "r", text: "revise", kind: "review", ticket: "t1", returned: true },
      { at: 3, person: "w", text: "d2", kind: "draft", ticket: "t1" },
    ],
  } as unknown as WorkProject;
  assert.equal(kanbanMeta(twoInReview, name).evidence, "2 drafts · In review");

  // 2 drafts returned while writer is revising
  const returned = {
    ...base,
    state: "Assigned",
    tickets: [{ id: "t1", employee: "w", task: "Draft", criteria: "OK", feedback: "Tighten metrics" }],
    log: [
      { at: 1, person: "w", text: "d1", kind: "draft", ticket: "t1" },
      { at: 2, person: "w", text: "d2", kind: "draft", ticket: "t1" },
    ],
  } as unknown as WorkProject;
  assert.equal(kanbanMeta(returned, name).evidence, "2 drafts · Returned");

  // 3 drafts accepted
  const accepted = {
    ...base,
    state: "Complete",
    tickets: [{ id: "t1", employee: "w", task: "Draft", criteria: "OK", output: "Final", accepted: true }],
    log: [
      { at: 1, person: "w", text: "d1", kind: "draft", ticket: "t1" },
      { at: 2, person: "w", text: "d2", kind: "draft", ticket: "t1" },
      { at: 3, person: "w", text: "d3", kind: "draft", ticket: "t1" },
    ],
  } as unknown as WorkProject;
  assert.equal(kanbanMeta(accepted, name).evidence, "3 drafts · Accepted");
});

test("uses CEO controlled label for manager-run ongoing assignments", () => {
  const ceoRunProject = {
    ...base,
    used: 1,
    ongoing: {
      goalId: "g2",
      slot: 1,
      department: "Software Delivery",
      managerRuns: true,
    },
  } as unknown as WorkProject;
  assert.equal(
    kanbanMeta(ceoRunProject, name, departments).runsLabel,
    "1 run · CEO controlled",
  );

  const manualLimitProject = {
    ...base,
    used: 2,
    limit: 5,
    ongoing: {
      goalId: "g2",
      slot: 1,
      department: "Software Delivery",
      managerRuns: false,
    },
  } as unknown as WorkProject;
  assert.equal(
    kanbanMeta(manualLimitProject, name, departments).runsLabel,
    "2/5 runs",
  );
});
