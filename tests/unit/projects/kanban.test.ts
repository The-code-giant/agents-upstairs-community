import { test } from "node:test";
import assert from "node:assert/strict";
import { kanbanStatus } from "../../../src/projects/kanban.ts";
import type { WorkProject } from "../../../src/projects/taskHandoff.ts";
const name = (id: string) =>
  ({ m: "Manager", w: "Writer", r: "Reviewer" })[id] ?? id;
const base = {
  manager: "m",
  actor: "w",
  state: "Assigned",
  running: false,
  memory: { stale: false },
  tickets: [],
} as unknown as WorkProject;
test("shows the specialist while a team assessment is pending", () => {
  const reads = [{ requestedBy: "w", employee: "r", question: "Check", step: "a", pin: "p" }];
  assert.equal(kanbanStatus({ ...base, reads }, name).owner, "Reviewer");
  assert.equal(kanbanStatus({ ...base, reads: [{ ...reads[0], result: "Done" }] }, name).owner, "Writer");
});
test("distinguishes waiting, working and reviewer ownership", () => {
  assert.deepEqual(kanbanStatus(base, name), {
    lane: "Queued",
    detail: "Waiting to start",
    owner: "Writer",
  });
  assert.equal(
    kanbanStatus({ ...base, running: true }, name).lane,
    "In progress",
  );
  assert.deepEqual(
    kanbanStatus({ ...base, state: "Review", actor: "r" }, name),
    { lane: "In review", detail: "Waiting for review", owner: "Reviewer" },
  );
  assert.equal(
    kanbanStatus({ ...base, state: "Planning" }, name).detail,
    "Waiting to plan",
  );
});
test("cancellation and blocks take precedence over running", () => {
  assert.equal(
    kanbanStatus({ ...base, state: "Canceled", running: true }, name).detail,
    "Canceled",
  );
  assert.equal(
    kanbanStatus({ ...base, recoveryHeld: true, running: true }, name).lane,
    "Blocked",
  );
  assert.equal(
    kanbanStatus(
      { ...base, memory: { ...base.memory, stale: true }, running: true },
      name,
    ).lane,
    "Blocked",
  );
  assert.equal(
    kanbanStatus({ ...base, ownerPause: "Assigned" }, name).owner,
    "Owner",
  );
});

test("review outcomes distinguish manager acceptance from owner decisions", () => {
  const ready = { ...base, state: "Ready" as const, actor: "m" };
  assert.equal(kanbanStatus(ready, name).owner, "Owner");
  const reviewed = {
    ...ready,
    tickets: [
      { employee: "w", assignedBy: "m", accepted: true, output: "Memo" },
    ],
  } as WorkProject;
  assert.deepEqual(kanbanStatus(reviewed, name), {
    lane: "Closed",
    detail: "CEO reviewed",
    owner: "Manager",
  });
  assert.equal(
    kanbanStatus({ ...reviewed, checkpointWaiting: true }, name).lane,
    "Blocked",
  );
  assert.equal(
    kanbanStatus(
      { ...reviewed, reviewPause: { ticket: "a", digest: "b" } },
      name,
    ).lane,
    "Blocked",
  );
});

test("manager guidance is separate from the writer revising a draft", () => {
  const question = {
    ...base,
    actor: "m",
    running: true,
    tickets: [{ id: "t", employee: "w", feedback: "Revise the price" }],
    clarification: { ticket: "t", worker: "w", text: "Which price?", at: 1 },
  } as WorkProject;
  assert.deepEqual(kanbanStatus(question, name), {
    lane: "In progress",
    owner: "Manager",
    detail: "Answering a team question",
  });
  assert.equal(
    kanbanStatus({ ...question, running: false }, name).lane,
    "Queued",
  );
});

test("transferred returns are history, not a pending owner decision", () => {
  const p = {
    ...base,
    state: "Needs input" as const,
    reviewPause: { ticket: "draft", digest: "review" },
    moduleSuccessor: "current",
  };
  assert.deepEqual(kanbanStatus(p, name), {
    lane: "Closed",
    detail: "Continued on a correction card",
    owner: "Manager",
  });
  assert.equal(
    kanbanStatus({ ...p, ownerPause: "Review" }, name).lane,
    "Blocked",
  );
  assert.equal(
    kanbanStatus({ ...p, moduleSuccessor: undefined }, name).lane,
    "Blocked",
  );
});

test("accepted recurring operations close as CEO reviewed while one-off owner-assigned projects stay in review", () => {
  const ceoRecurring = {
    ...base,
    goal: "Recurring Operation: Research and stage qualified client prospects (Every 30 min)",
    state: "Ready" as const,
    actor: "m",
    tickets: [
      {
        id: "t-rec",
        employee: "w",
        assignedBy: "m",
        accepted: true,
        output: "Staged 2 leads and 2 drafts.",
      },
    ],
  } as unknown as WorkProject;
  assert.deepEqual(kanbanStatus(ceoRecurring, name), {
    lane: "Closed",
    detail: "CEO reviewed",
    owner: "Manager",
  });

  const ownerRecurring = {
    ...ceoRecurring,
    tickets: [{ ...ceoRecurring.tickets[0], assignedBy: "Owner" }],
  } as unknown as WorkProject;
  assert.deepEqual(kanbanStatus(ownerRecurring, name), {
    lane: "Closed",
    detail: "CEO reviewed",
    owner: "Manager",
  });

  const ownerOneOff = {
    ...ownerRecurring,
    goal: "Prepare a one-off board update",
  } as unknown as WorkProject;
  assert.deepEqual(kanbanStatus(ownerOneOff, name), {
    lane: "In review",
    detail: "Ready for review",
    owner: "Owner",
  });
});
