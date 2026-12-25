import { test } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import {
  managerPulse,
  recoverProject,
} from "../../../server/operations/managerPulse.ts";
import { RecurringOperations } from "../../../server/operations/recurringOperations.ts";
import { officeDecision } from "../../../src/operations/officeDecisions.ts";
import { managerOwnsProject } from "../../../src/projects/taskScope.ts";

test("recoverProject recovers first-step Assigned recurring research blocked by sleep/process-exit even with empty receipts", () => {
  const lab = new Lab(":memory:");
  const runner = new Runner(lab);
  const conv = new Conversations(runner);
  const desk = new OfficeService(conv);
  const o = "studio" as const;
  const manager = runner.team.get(o).employees.find((e) => e.role === "Manager")!.id;
  const researcher = runner.team.get(o).employees.find((e) => e.role === "Researcher")!.id;

  const projectId = "sleep-test-proj-1";
  const project = {
    id: projectId,
    office: o,
    step: "step-1",
    created: Date.now() - 10000,
    updated: Date.now() - 1000,
    goal: "Recurring Operation: Research and stage qualified client prospects",
    success: "Deliver verified leads",
    manager,
    actor: researcher,
    state: "Needs input" as const,
    reason: "Could not confirm this step. Check the assignee and response before resuming.",
    used: 0,
    limit: 20,
    revision: 2,
    publicResearch: true,
    webSearch: true,
    receipts: [],
    tickets: [
      {
        id: "t-1",
        employee: researcher,
        task: "Find qualified B2B leads",
        criteria: "Verified public emails",
        reviewRoute: [manager],
      },
    ],
    log: [
      { at: Date.now() - 10000, person: "Owner", text: "Goal", kind: "goal" as const, revision: 0 },
      { at: Date.now() - 9000, person: "Owner", text: "Assigned", kind: "assignment" as const, ticket: "t-1", revision: 0 },
      { at: Date.now() - 1000, person: "System", text: "Could not confirm this step. Check the assignee and response before resuming.", kind: "blocked" as const, ticket: "t-1", revision: 2 },
    ],
  };

  runner.db
    .prepare("INSERT INTO projects(office,id,revision,body) VALUES(?,?,?,?)")
    .run(o, projectId, project.revision, JSON.stringify(project));
  const loaded = desk.list(o).find((p) => p.id === projectId)!;
  const ok = recoverProject(desk, o, loaded, { manager }, true);
  assert.equal(ok, true);
  const after = desk.list(o).find((p) => p.id === projectId)!;
  assert.equal(after.state, "Assigned");
  assert.equal(after.actor, researcher);
  assert.equal(after.reason, undefined);
  assert.ok(
    after.log.some((e) =>
      e.text.includes("Manager check resumed draft after interrupted host step"),
    ),
  );
});

test("RecurringOperations auto-resumes system-paused workflows after cooldown while keeping owner-paused workflows paused", () => {
  const lab = new Lab(":memory:");
  const runner = new Runner(lab);
  const o = "studio" as const;
  const researcher = runner.team.get(o).employees.find((e) => e.role === "Researcher")!.id;
  let launchedCount = 0;
  const ops = new RecurringOperations(runner, {
    launchProject: () => `proj-${++launchedCount}`,
  });

  const t0 = 1_700_000_000_000;
  const sysOp = ops.create(
    o,
    {
      title: "System-paused prospecting",
      assignee: researcher,
      intervalMinutes: 30,
      kind: "lead_outreach",
      maxOutreach: 2,
      prompt: "Research qualified prospects and stage outreach drafts.",
    },
    "owner",
    t0,
  );
  const ownerOp = ops.create(
    o,
    {
      title: "Owner-paused prospecting",
      assignee: researcher,
      intervalMinutes: 30,
      kind: "lead_outreach",
      maxOutreach: 2,
      prompt: "Research qualified prospects and stage outreach drafts.",
    },
    "owner",
    t0,
  );

  // Explicitly pause ownerOp as owner
  ops.setStatus(o, ownerOp.id, "paused", t0 + 1000);

  // Simulate 3 consecutive sleep interruptions on sysOp
  for (let i = 1; i <= 3; i++) {
    const run = ops.runNow(o, sysOp.id, t0 + i * 10_000);
    assert.ok(run.projectId);
    ops.onProjectComplete(
      o,
      run.projectId!,
      "",
      false,
      "Could not confirm this step. Check the assignee and response before resuming.",
      t0 + i * 10_000 + 5000,
    );
  }

  const pausedView = ops.view(o).find((x) => x.id === sysOp.id)!;
  assert.equal(pausedView.status, "paused");

  // Before 30-min cooldown: stays paused
  assert.equal(ops.recoverAutoPaused(o, t0 + 10 * 60_000), 0);
  assert.equal(ops.view(o).find((x) => x.id === sysOp.id)!.status, "paused");

  // After 30-min cooldown: sysOp auto-resumes, ownerOp stays paused
  const resumed = ops.recoverAutoPaused(o, t0 + 35 * 60_000);
  assert.equal(resumed, 1);
  assert.equal(ops.view(o).find((x) => x.id === sysOp.id)!.status, "active");
  assert.equal(ops.view(o).find((x) => x.id === sysOp.id)!.consecutiveFailures, 0);
  assert.equal(ops.view(o).find((x) => x.id === ownerOp.id)!.status, "paused");
});

test("managerPulse counts idle Planning projects as waiting and triggers resume", async () => {
  const lab = new Lab(":memory:");
  const runner = new Runner(lab);
  const conv = new Conversations(runner);
  const desk = new OfficeService(conv);
  const o = "studio" as const;
  const manager = runner.team.get(o).employees.find((e) => e.role === "Manager")!.id;

  const idlePlan = {
    id: "idle-plan-1",
    office: o,
    step: "step-1",
    created: Date.now(),
    updated: Date.now(),
    goal: "Prepare quarterly client acquisition plan",
    success: "Clear deliverables",
    manager,
    actor: manager,
    state: "Planning",
    used: 0,
    limit: 10,
    revision: 0,
    tickets: [],
    log: [{ at: Date.now(), person: "Owner", text: "Goal", kind: "goal", revision: 0 }],
  };
  runner.db
    .prepare("INSERT INTO projects(office,id,revision,body) VALUES(?,?,?,?)")
    .run(o, idlePlan.id, idlePlan.revision, JSON.stringify(idlePlan));

  let resumed = false;
  desk.resume = async () => {
    resumed = true;
  };
  const pulse = managerPulse(desk, o, manager, () => true);
  const check = pulse(Date.now());
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(check && String(check.detail).includes("1 reviews or questions"));
  assert.equal(resumed, true);
});

test("completed Recurring Operation projects never trigger Waiting-on-you Review result even if assignedBy is Owner", () => {
  const recurringReady = {
    id: "rec-ready-1",
    revision: 3,
    goal: "Recurring Operation: Research and stage qualified client prospects (Every 30 min)",
    state: "Ready",
    manager: "studio-manager",
    actor: "studio-manager",
    running: false,
    memory: { stale: false },
    tickets: [{ assignedBy: "Owner" }],
  };
  assert.equal(managerOwnsProject(recurringReady), true);
  assert.equal(
    officeDecision(recurringReady as never, () => true),
    undefined,
  );
});
