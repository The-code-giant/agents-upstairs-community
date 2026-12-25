import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Setup } from "../../../server/workspace/setup.ts";
import { managerPulse } from "../../../server/operations/managerPulse.ts";
import type { Office } from "../../../src/contracts.ts";
import type { Invoke } from "../../../server/runtime/cli.ts";

test("CEO heartbeat recovers unconfirmed post-review draft and limits-off run shortfall automatically", async (t) => {
  const lab = new Lab(":memory:", false);
  t.after(() => lab.db.close());

  const invoke: Invoke = async (_engine, prompt) => {
    if (prompt.includes("Do the current task.")) {
      return { status: "ok", tokens: 60, text: "Completed revised deliverable." };
    }
    return {
      status: "ok",
      tokens: 40,
      text: JSON.stringify({ action: "finish", reason: "Accepted." }),
    };
  };

  const runner = new Runner(lab, invoke);
  const setup = new Setup(runner);
  await setup.act("owner", { name: "Owner", password: "testing-only-password" });
  const team = await setup.act("team", {
    company: "The Code Giant",
    manager: "Astrid",
    goal: "Operate autonomously with CEO heartbeat recovery",
    staff: [{ name: "Daniel", specialty: "Engineering" }],
    limit: 3,
    disableLimits: true,
    remember: false,
    hiring: false,
  });
  assert("id" in team && team.id);
  const office = team.id as Office;
  const desk = new OfficeService(new Conversations(runner));
  assert.equal(desk.view(office).limitsOff, true);

  const people = desk.c.people(office);
  const manager = people.find((p) => p.role === "Manager")!;
  const dev = people.find((p) => p.role === "Researcher")!;

  // Case 1: Post-review return cleared output, then step hit "Could not confirm this step."
  const p1Id = randomUUID();
  desk.start(
    office,
    {
      id: p1Id,
      goal: "Ship calculator fix",
      success: "Clean tests",
      employee: dev.id,
      due: "",
      limit: 10,
      recall: false,
      origin: { person: manager.id },
    },
    undefined,
    { goalId: randomUUID(), slot: 1, managerRuns: true },
  );
  const p1 = desk.list(office).find((x) => x.id === p1Id)!;
  p1.tickets[0].assignedBy = manager.id;
  p1.state = "Needs input";
  p1.actor = dev.id;
  p1.reason = "Could not confirm this step. Check the assignee and response before resuming.";
  p1.receipts = [
    {
      stage: "Review",
      actor: manager.id,
      event: "talk-review-1",
      at: Date.now() - 2000,
      result: "Revision requested",
    },
  ];
  p1.log.push({
    at: Date.now() - 1000,
    person: "System",
    text: p1.reason,
    kind: "blocked",
    ticket: p1.tickets[0].id,
    revision: p1.revision,
  });
  desk.save(office, p1);

  // Case 2: Limits-off CEO-planned project paused solely on "A correction and all reviews need 3 more runs."
  const p2Id = randomUUID();
  desk.start(office, {
    id: p2Id,
    goal: "Build recurring process",
    success: "Active routine",
    employee: dev.id,
    due: "",
    limit: 5,
    recall: false,
    origin: { person: manager.id },
  });
  const p2 = desk.list(office).find((x) => x.id === p2Id)!;
  p2.tickets[0].assignedBy = manager.id;
  p2.state = "Needs input";
  p2.used = 4;
  p2.actor = manager.id;
  p2.tickets[0].output = "Initial draft needing one revision.";
  p2.reviewPause = { ticket: p2.tickets[0].id, digest: "abc" };
  p2.reason = "A correction and all reviews need 3 more runs. The latest draft is saved.";
  p2.log.push({
    at: Date.now() - 1000,
    person: manager.id,
    text: "Tighten the scope and include concrete metrics.",
    kind: "review",
    returned: true,
    ticket: p2.tickets[0].id,
    revision: p2.revision,
  });
  desk.save(office, p2);

  const pulse = managerPulse(desk, office, manager.id, () => true, Date.now() - 60_000);
  const res = pulse(Date.now());
  assert.match(String(res?.detail), /2 resumed/);

  const after1 = desk.list(office).find((x) => x.id === p1Id)!;
  const after2 = desk.list(office).find((x) => x.id === p2Id)!;
  assert.equal(after1.state, "Assigned");
  assert.equal(after1.actor, dev.id);
  assert.equal(after1.reason, undefined);

  assert.equal(after2.state, "Assigned");
  assert.equal(after2.actor, dev.id);
  assert.equal(after2.reviewPause, undefined);
  assert.ok(after2.limit >= 7, "Expected heartbeat to extend run allowance when local limits are off");
});

test("CEO heartbeat hands unresolved department lead return directly to CEO after prior CEO escalation", async (t) => {
  const lab = new Lab(":memory:", false);
  t.after(() => lab.db.close());

  const invoke: Invoke = async () => ({
    status: "ok",
    tokens: 40,
    text: JSON.stringify({ action: "finish", reason: "Executive decision." }),
  });

  const runner = new Runner(lab, invoke);
  const setup = new Setup(runner);
  await setup.act("owner", { name: "Owner", password: "testing-only-password" });
  const team = await setup.act("team", {
    company: "The Code Giant",
    manager: "Astrid",
    goal: "Operate autonomously",
    staff: [
      { name: "Priya", specialty: "Growth Lead" },
      { name: "Leo", specialty: "Lead Research" },
    ],
    limit: 3,
    disableLimits: true,
    remember: false,
    hiring: false,
  });
  assert("id" in team && team.id);
  const office = team.id as Office;
  const desk = new OfficeService(new Conversations(runner));
  const people = desk.c.people(office);
  const manager = people.find((p) => p.role === "Manager")!;
  const priya = people.find((p) => p.name === "Priya")!;
  const leo = people.find((p) => p.name === "Leo")!;

  // Set Leo reporting to Priya in Growth
  runner.db
    .prepare("INSERT OR REPLACE INTO reporting(office,id,department,lead) VALUES(?,?,?,?)")
    .run(office, leo.id, "Growth", priya.id);

  const pid = randomUUID();
  desk.start(office, {
    id: pid,
    goal: "Create a recurring 30-minute client research process",
    success: "Active routine",
    employee: leo.id,
    due: "",
    limit: 16,
    recall: false,
    origin: { person: manager.id },
  });
  const p = desk.list(office).find((x) => x.id === pid)!;
  const ticket = p.tickets[0];
  ticket.assignedBy = manager.id;
  ticket.reviewRoute = [priya.id, manager.id];
  ticket.reviewers = [];
  ticket.output = "Latest saved draft from Leo.";
  p.used = 8;
  p.state = "Needs input";
  p.actor = priya.id;
  p.reviewPause = { ticket: ticket.id, digest: "digest-3" };
  p.reason = "Reviewers returned this task 3 times. The latest draft is saved.";
  // Simulate 2 prior recoveries (run allowance extension + CEO escalation) before direct handoff
  p.log.push(
    {
      at: Date.now() - 3000,
      person: manager.id,
      text: "CEO heartbeat extended run allowance (local limits off) and resumed the returned revision.",
      kind: "settings",
      ticket: ticket.id,
      revision: p.revision,
    },
    {
      at: Date.now() - 2000,
      person: "System",
      text: "CEO heartbeat escalated repeated department review returns to Astrid",
      kind: "settings",
      ticket: ticket.id,
      revision: p.revision,
    },
    {
      at: Date.now() - 1000,
      person: priya.id,
      text: "Still missing receipt verification.",
      kind: "review",
      returned: true,
      ticket: ticket.id,
      revision: p.revision,
    },
  );
  desk.save(office, p);

  const pulse = managerPulse(desk, office, manager.id, () => true, Date.now() - 60_000);
  const res = pulse(Date.now());
  assert.match(String(res?.detail), /1 resumed/);

  const after = desk.list(office).find((x) => x.id === pid)!;
  assert.equal(after.state, "Review");
  assert.equal(after.actor, manager.id);
  assert.equal(after.reviewPause, undefined);
  assert.deepEqual(after.tickets[0].reviewers, [priya.id]);

  // If the CEO then returns a revision on a limits-off CEO-owned project, it dispatches directly instead of freezing.
  after.state = "Needs input";
  after.actor = manager.id;
  after.reviewPause = { ticket: after.tickets[0].id, digest: "digest-4" };
  after.reason = "Reviewers returned this task 4 times. The latest draft is saved.";
  after.log.push({
    at: Date.now(),
    person: manager.id,
    text: "Update the draft with the latest active cycle receipts.",
    kind: "review",
    returned: true,
    ticket: after.tickets[0].id,
    revision: after.revision,
  });
  desk.save(office, after);

  const res2 = pulse(Date.now() + 1000);
  assert.match(String(res2?.detail), /1 resumed/);
  const after2 = desk.list(office).find((x) => x.id === pid)!;
  assert.equal(after2.state, "Assigned");
  assert.equal(after2.actor, leo.id);
  assert.equal(after2.reviewPause, undefined);
  assert.match(String(after2.tickets[0].correction), /latest active cycle receipts/);
});

test("CEO heartbeat recovers recurring publicResearch sandbox-denied (bounded to 2 attempts) and interrupted Review steps", async (t) => {
  const lab = new Lab(":memory:", false);
  t.after(() => lab.db.close());

  const invoke: Invoke = async () => ({
    status: "ok",
    tokens: 40,
    text: JSON.stringify({ action: "finish", reason: "Approved." }),
  });

  const runner = new Runner(lab, invoke);
  const setup = new Setup(runner);
  await setup.act("owner", { name: "Owner", password: "testing-only-password" });
  const team = await setup.act("team", {
    company: "The Code Giant",
    manager: "Astrid",
    goal: "Run recurring prospecting and review autonomously",
    staff: [
      { name: "Priya", specialty: "Growth Lead" },
      { name: "Leo", specialty: "Lead Research" },
    ],
    limit: 3,
    disableLimits: true,
    remember: false,
    hiring: false,
  });
  assert("id" in team && team.id);
  const office = team.id as Office;
  const desk = new OfficeService(new Conversations(runner));
  const people = desk.c.people(office);
  const manager = people.find((p) => p.role === "Manager")!;
  const priya = people.find((p) => p.name === "Priya")!;
  const leo = people.find((p) => p.name === "Leo")!;

  runner.db
    .prepare(
      "INSERT OR REPLACE INTO reporting(office,id,department,lead) VALUES(?,?,?,?)",
    )
    .run(office, leo.id, "Growth", priya.id);

  // Case A: Recurring publicResearch run blocked by sandbox-denied (Leo invoked a shell tool)
  const pSandboxId = randomUUID();
  desk.start(office, {
    id: pSandboxId,
    goal: "Recurring Operation: Research and stage qualified client prospects",
    success: "Two net-new prospects",
    employee: leo.id,
    due: "",
    limit: 12,
    recall: false,
    origin: { person: manager.id },
  });
  const pSandbox = desk.list(office).find((x) => x.id === pSandboxId)!;
  pSandbox.publicResearch = true;
  pSandbox.tickets[0].assignedBy = manager.id;
  pSandbox.state = "Needs input";
  pSandbox.actor = leo.id;
  pSandbox.reason = "Execution stopped by sandbox policy.";
  const sandboxEvent = "proj-" + pSandboxId + "-1";
  runner.db
    .prepare(
      "INSERT OR REPLACE INTO work(office,event,body) VALUES(?,?,?)",
    )
    .run(
      office,
      sandboxEvent,
      JSON.stringify({
        state: "Stopped · unsafe",
        attempts: [{ failure: "sandbox-denied", failureDetail: "Shell command blocked" }],
      }),
    );
  pSandbox.receipts = [
    {
      stage: "Assigned",
      actor: leo.id,
      event: sandboxEvent,
      at: Date.now() - 2000,
      result: "Stopped · unsafe",
    },
  ];
  pSandbox.log.push({
    at: Date.now() - 1000,
    person: "System",
    text: pSandbox.reason,
    kind: "blocked",
    ticket: pSandbox.tickets[0].id,
    revision: pSandbox.revision,
  });
  desk.save(office, pSandbox);

  // Case B: Recurring run where Leo finished draft, then Priya's review process crashed ("Could not confirm this step.")
  const pReviewId = randomUUID();
  desk.start(office, {
    id: pReviewId,
    goal: "Recurring Operation: Research and stage qualified client prospects",
    success: "Two net-new prospects",
    employee: leo.id,
    due: "",
    limit: 12,
    recall: false,
    origin: { person: manager.id },
  });
  const pReview = desk.list(office).find((x) => x.id === pReviewId)!;
  pReview.publicResearch = true;
  pReview.tickets[0].assignedBy = manager.id;
  pReview.tickets[0].reviewRoute = [priya.id, manager.id];
  pReview.tickets[0].output = "Grounded report with 2 net-new leads.";
  pReview.state = "Needs input";
  pReview.actor = priya.id;
  pReview.reason =
    "Could not confirm this step. Check the assignee and response before resuming.";
  const reviewEvent = "proj-" + pReviewId + "-2";
  runner.db
    .prepare(
      "INSERT OR REPLACE INTO work(office,event,body) VALUES(?,?,?)",
    )
    .run(
      office,
      reviewEvent,
      JSON.stringify({
        state: "Interrupted · review required",
        attempts: [{ failure: "process-exit", failureDetail: "CLI exited unexpectedly" }],
      }),
    );
  pReview.receipts = [
    {
      stage: "Review",
      actor: priya.id,
      event: reviewEvent,
      at: Date.now() - 2000,
      result: "Interrupted · review required",
    },
  ];
  pReview.log.push({
    at: Date.now() - 1000,
    person: "System",
    text: pReview.reason,
    kind: "blocked",
    ticket: pReview.tickets[0].id,
    revision: pReview.revision,
  });
  desk.save(office, pReview);

  const pulse = managerPulse(
    desk,
    office,
    manager.id,
    () => true,
    Date.now() - 60_000,
  );
  const res = pulse(Date.now());
  assert.match(String(res?.detail), /2 resumed/);

  const afterSandbox = desk.list(office).find((x) => x.id === pSandboxId)!;
  assert.equal(afterSandbox.state, "Assigned");
  assert.equal(afterSandbox.actor, leo.id);
  assert.equal(afterSandbox.stepRecovery?.code, "sandbox-denied");
  assert.equal(afterSandbox.stepRecovery?.attempts, 1);

  const afterReview = desk.list(office).find((x) => x.id === pReviewId)!;
  assert.equal(afterReview.state, "Review");
  assert.equal(afterReview.actor, priya.id);
  assert.equal(afterReview.reason, undefined);

  // Verify sandbox-denied stops after 2 attempts (no infinite loop)
  afterSandbox.state = "Needs input";
  afterSandbox.reason = "Execution stopped by sandbox policy.";
  afterSandbox.stepRecovery = {
    step: `Assigned:${leo.id}:${afterSandbox.tickets[0].id}:draft`,
    attempts: 2,
    code: "sandbox-denied",
  };
  afterSandbox.log.push({
    at: Date.now(),
    person: "System",
    text: afterSandbox.reason,
    kind: "blocked",
    ticket: afterSandbox.tickets[0].id,
    revision: afterSandbox.revision,
  });
  desk.save(office, afterSandbox);

  const resExhausted = pulse(Date.now() + 1000);
  assert.match(String(resExhausted?.detail), /0 resumed/);
  assert.equal(
    desk.list(office).find((x) => x.id === pSandboxId)?.state,
    "Needs input",
  );
});
