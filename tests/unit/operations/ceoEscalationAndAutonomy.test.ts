import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Lab } from "../../../server/lab.ts";
import { hashText } from "../../../server/projects/projects.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Setup } from "../../../server/workspace/setup.ts";
import { managerPulse } from "../../../server/operations/managerPulse.ts";
import { chart, organize } from "../../../server/team/organization.ts";
import type { Office } from "../../../src/contracts.ts";
import type { Invoke } from "../../../server/runtime/cli.ts";

function disableLimits(runner: Runner, office: Office) {
  const cap = runner.capacity(office);
  if (cap.enforced) runner.setEnforcement(office, false, cap.version, true);
}

test("1. Non-ongoing CEO-planned project escalates 2nd department lead return directly to CEO and delivers production-app guidance", async (t) => {
  const lab = new Lab(":memory:", false);
  t.after(() => lab.db.close());

  const prompts: string[] = [];
  let sawEscalatedState = false;
  let capturedEscalation: {
    actor: string;
    state: string;
    leadConsultationStage?: string;
    leadConsultationLead?: string;
    limit: number;
  } | null = null;

  const replies: (string | Record<string, unknown>)[] = [
    // Step 1: CEO plans project and assigns specialist under department lead Daniel Park
    {
      action: "assign",
      employee: "Priya Shah",
      task: "Build interactive client scoping web app",
      criteria: "Deliver runnable fenced files and passing unit tests.",
      reason: "Priya implements frontend apps under Daniel Park.",
    },
    // Step 2: Specialist draft v1
    "Initial web app draft v1",
    // Step 3: Department lead 1st return (priorReturns === 0 -> returns to specialist)
    { action: "revise", reason: "Add persistent local state and empty states." },
    // Step 4: Specialist draft v2
    "Revised web app draft v2 with state persistence, onboarding, and tests.",
    // Step 5: Department lead 2nd return (priorReturns === 1 -> escalates to CEO!)
    { action: "revise", reason: "Adjust subtle button hover spacing." },
    // Step 6: CEO receives escalated leadConsultation and finishes directly with memory
    {
      action: "finish",
      reason:
        "Draft v2 meets all functional and production-grade web app criteria; accepted directly by CEO.",
      memory: {
        title: "Scoping web app standard",
        note: "Interactive web apps require onboarding, persistent state, responsive layout, and unit tests.",
        scope: "department",
      },
    },
  ];

  let deskRef: OfficeService | null = null;
  let officeRef: Office | null = null;
  let projectIdRef = "";

  const invoke: Invoke = async (_engine, prompt) => {
    prompts.push(prompt);
    if (prompts.length === 6 && deskRef && officeRef) {
      const snap = deskRef.list(officeRef).find((x) => x.id === projectIdRef);
      if (snap) {
        sawEscalatedState = true;
        capturedEscalation = {
          actor: snap.actor,
          state: snap.state,
          leadConsultationStage: snap.leadConsultation?.stage,
          leadConsultationLead: snap.leadConsultation?.lead,
          limit: snap.limit,
        };
      }
    }
    const next = replies.shift();
    assert.ok(next !== undefined, "Unexpected extra call #" + prompts.length);
    return {
      status: "ok",
      tokens: 20,
      text: typeof next === "string" ? next : JSON.stringify(next),
    };
  };

  const runner = new Runner(lab, invoke, 20, 480000);
  const setup = new Setup(runner);
  await setup.act("owner", { name: "Owner", password: "testing-only-password" });
  const team = await setup.act("team", {
    company: "The Code Giant",
    manager: "Astrid",
    goal: "Deliver autonomous client products",
    staff: [
      { name: "Daniel Park", specialty: "Product Engineering Lead" },
      { name: "Priya Shah", specialty: "Frontend Engineer" },
    ],
    limit: 3,
    disableLimits: true,
    remember: false,
    hiring: false,
  });
  assert("id" in team && team.id);
  const office = team.id as Office;
  officeRef = office;

  const desk = new OfficeService(new Conversations(runner));
  deskRef = desk;
  desk.retryBackoffMs = 0;

  const people = desk.c.people(office);
  const manager = people.find((p) => p.role === "Manager")!;
  const lead = people.find((p) => p.name === "Daniel Park")!;

  const seats = chart(desk.c, office);
  organize(
    desk.c,
    office,
    seats.map((s) =>
      s.name === "Priya Shah"
        ? { ...s, lead: "Daniel Park", department: "Product" }
        : s.name === "Daniel Park"
          ? { ...s, department: "Product" }
          : s,
    ),
    true,
  );

  // Start a non-ongoing CEO-planned "+ New project" (no p.ongoing)
  const projectId = randomUUID();
  projectIdRef = projectId;
  desk.start(office, {
    id: projectId,
    goal: "Build an interactive client scoping web app",
    success: "Runnable HTML/CSS/JS app with automated unit tests",
    employee: "",
    due: "",
    limit: 6,
    recall: false,
    origin: { person: manager.id },
  });

  await desk.resume(office);

  assert.equal(sawEscalatedState, true, "Expected CEO to run escalated review step");
  const escalated = capturedEscalation as {
    actor: string;
    state: string;
    leadConsultationStage?: string;
    leadConsultationLead?: string;
    limit: number;
  } | null;
  assert.ok(escalated, "Expected escalation snapshot");
  assert.deepEqual(escalated, {
    actor: manager.id,
    state: "Review",
    leadConsultationStage: "Review",
    leadConsultationLead: lead.id,
    limit: escalated.limit,
  });
  assert.ok(
    escalated.limit >= 9,
    `Expected limit to be extended on CEO escalation, got ${escalated.limit}`,
  );

  const project = desk.list(office).find((x) => x.id === projectId)!;
  assert.equal(project.state, "Ready", project.reason);
  assert.equal(project.ongoing, undefined);
  assert.ok(
    !project.log.some((e) => e.text.includes("Reviewers returned this task 2 times")),
    "Must escalate to CEO instead of blocking owner with 2-return pause",
  );
  assert.ok(
    project.log.some((e) =>
      e.text.startsWith("Escalated repeated department review returns (2) to Astrid"),
    ),
    "Expected escalation log entry",
  );
  assert.ok(
    project.log.some(
      (e) => e.text === "Saved learning to Company Memory and Knowledge Base",
    ),
    "Expected CEO-planned project finish to enrich Company Memory automatically",
  );

  // Verify production-quality web-app guidance and memory guidance were included on non-ongoing CEO project
  assert.match(prompts[0], /production-grade quality/);
  assert.match(prompts[0], /never accept a Markdown stub/);
  assert.match(prompts[1], /HOW TO DELIVER REAL CODE & WEB APPS/);
  assert.match(prompts[2], /production-grade quality/);
  assert.match(prompts[5], /Returned this draft 2 times without convergence/);
  assert.match(prompts[5], /Company Memory and Knowledge Base grow automatically/);
});

test("2. Heartbeat recovery escalates an already-paused 2-return department review cleanly to CEO", async (t) => {
  const lab = new Lab(":memory:", false);
  t.after(() => lab.db.close());

  const prompts: string[] = [];
  const invoke: Invoke = async (_engine, prompt) => {
    prompts.push(prompt);
    return {
      status: "ok",
      tokens: 25,
      text: JSON.stringify({
        action: "finish",
        reason: "CEO reviewed escalated draft and approved it.",
      }),
    };
  };

  const runner = new Runner(lab, invoke, 20, 480000);
  const setup = new Setup(runner);
  await setup.act("owner", { name: "Owner", password: "testing-only-password" });
  const team = await setup.act("team", {
    company: "The Code Giant",
    manager: "Astrid",
    goal: "Keep operations moving without manual unblocking",
    staff: [
      { name: "Daniel Park", specialty: "Product Lead" },
      { name: "Priya Shah", specialty: "Research Specialist" },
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
  const lead = people.find((p) => p.name === "Daniel Park")!;
  const specialist = people.find((p) => p.name === "Priya Shah")!;

  const seats = chart(desk.c, office);
  organize(
    desk.c,
    office,
    seats.map((s) =>
      s.name === "Priya Shah"
        ? { ...s, lead: "Daniel Park", department: "Product" }
        : s.name === "Daniel Park"
          ? { ...s, department: "Product" }
          : s,
    ),
    true,
  );

  // Simulate an already-paused non-ongoing CEO project stuck on 2 department returns
  const projectId = randomUUID();
  desk.start(office, {
    id: projectId,
    goal: "Prepare recurring prospect list",
    success: "Two qualified leads with outreach drafts",
    employee: specialist.id,
    due: "",
    limit: 6,
    recall: false,
    origin: { person: manager.id },
  });
  const p = desk.list(office).find((x) => x.id === projectId)!;
  p.tickets[0].assignedBy = manager.id;
  const draftText = "Draft v2 covering two real prospective companies.";
  const draftDigest = hashText(draftText);
  p.tickets[0].output = draftText;
  p.tickets[0].reviewRoute = [lead.id, manager.id];
  p.state = "Needs input";
  p.actor = lead.id;
  p.used = 6;
  p.limit = 6;
  p.reviewPause = { ticket: p.tickets[0].id, digest: draftDigest };
  p.reason =
    "Reviewers returned this task 2 times. The latest draft is saved. Give instructions for a revision, change the specialist or cancel.";
  p.log.push(
    {
      at: Date.now() - 5000,
      person: specialist.id,
      text: draftText,
      kind: "draft",
      digest: draftDigest,
      ticket: p.tickets[0].id,
      revision: p.revision,
    },
    {
      at: Date.now() - 4000,
      person: lead.id,
      text: "First return: add URLs.",
      kind: "review",
      returned: true,
      ticket: p.tickets[0].id,
      revision: p.revision,
    },
    {
      at: Date.now() - 2000,
      person: lead.id,
      text: "Second return: tighten outreach tone.",
      kind: "review",
      returned: true,
      ticket: p.tickets[0].id,
      revision: p.revision,
    },
  );
  desk.save(office, p);

  const pulse = managerPulse(desk, office, manager.id, () => true, Date.now() - 60_000);
  const res = pulse(Date.now());
  assert.match(String(res?.detail), /1 resumed/);

  const afterPulse = desk.list(office).find((x) => x.id === projectId)!;
  assert.equal(afterPulse.state, "Review");
  assert.equal(afterPulse.actor, manager.id);
  assert.equal(afterPulse.reviewPause, undefined);
  assert.equal(afterPulse.reason, undefined);
  assert.ok(afterPulse.limit >= 10, `Expected limit >= 10, got ${afterPulse.limit}`);
  assert.equal(afterPulse.leadConsultation?.stage, "Review");
  assert.equal(afterPulse.leadConsultation?.lead, lead.id);
  assert.match(
    afterPulse.leadConsultation?.text ?? "",
    /Second return: tighten outreach tone/,
  );
  assert.ok(
    afterPulse.log.some((e) =>
      e.text.startsWith("CEO heartbeat escalated repeated department review returns to Astrid"),
    ),
  );

  // Resume execution so CEO completes the escalated review cleanly
  await desk.resume(office);
  const finalProject = desk.list(office).find((x) => x.id === projectId)!;
  assert.equal(finalProject.state, "Ready", finalProject.reason);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /Second return: tighten outreach tone/);
});

test("3. Specialists and department reviewers receive activeRecurringOperations in their prompt context", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());

  const prompts: string[] = [];
  const replies: (string | Record<string, unknown>)[] = [
    // Specialist draft
    "Confirmed the active recurring prospect cadence is already running on the host.",
    // Department lead review
    { action: "approve", reason: "Verified against activeRecurringOperations." },
    // CEO final review
    { action: "finish", reason: "Approved." },
  ];

  const runner = new Runner(
    lab,
    async (_engine, prompt) => {
      prompts.push(prompt);
      const next = replies.shift();
      assert.ok(next !== undefined, "Unexpected extra call #" + prompts.length);
      return {
        status: "ok",
        tokens: 15,
        text: typeof next === "string" ? next : JSON.stringify(next),
      };
    },
    20,
    480000,
  );
  disableLimits(runner, "studio");
  const desk = new OfficeService(new Conversations(runner));
  const office: Office = "studio";

  const [baseSeat] = chart(desk.c, office);
  organize(
    desk.c,
    office,
    [
      { ...baseSeat, department: "Operations" },
      { ...baseSeat, name: "Daniel Park", department: "Growth" },
      {
        ...baseSeat,
        name: "Priya Shah",
        lead: "Daniel Park",
        department: "Growth",
      },
    ],
    true,
  );

  const people = desk.c.people(office);
  const manager = people.find((p) => p.role === "Manager")!;
  const specialist = people.find((p) => p.name === "Priya Shah")!;

  desk.recurringOperations.create(
    office,
    {
      title: "Prospect Discovery Pulse",
      assignee: specialist.id,
      intervalMinutes: 30,
      kind: "lead_outreach",
      maxOutreach: 2,
      prompt: "Find 2 net-new SaaS prospects every 30 minutes and draft tailored outreach.",
    },
    manager.id,
  );

  const projectId = randomUUID();
  desk.start(office, {
    id: projectId,
    goal: "Audit our active prospecting automation schedules",
    success: "Confirm active recurring schedules and coverage",
    employee: specialist.id,
    due: "",
    limit: 6,
    recall: false,
    origin: { person: manager.id },
  });

  await desk.resume(office);

  assert.equal(prompts.length, 3);
  // Prompt 0: Specialist (Assigned)
  assert.match(prompts[0], /"activeRecurringOperations"/);
  assert.match(prompts[0], /Prospect Discovery Pulse/);
  // Prompt 1: Department Lead Reviewer (Review)
  assert.match(prompts[1], /"activeRecurringOperations"/);
  assert.match(prompts[1], /Prospect Discovery Pulse/);
  // Prompt 2: CEO Reviewer (Review)
  assert.match(prompts[2], /"activeRecurringOperations"/);
  assert.match(prompts[2], /Prospect Discovery Pulse/);
});

test("4. Successful recurring operation run auto-supersedes prior failed Needs input runs of the same operation only", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());

  const runner = new Runner(
    lab,
    async () => ({
      status: "ok",
      tokens: 10,
      text: "Completed run output.",
    }),
    20,
    480000,
  );
  disableLimits(runner, "studio");
  // Keep desk paused so runNow launches projects without auto-running async microtasks
  const desk = new OfficeService(new Conversations(runner), () => true);
  const office: Office = "studio";

  const people = desk.c.people(office);
  const manager = people.find((p) => p.role === "Manager")!;
  const specialist = people.find((p) => p.role === "Researcher")!;

  const op1 = desk.recurringOperations.create(
    office,
    {
      title: "SaaS Prospect Radar",
      assignee: specialist.id,
      intervalMinutes: 30,
      kind: "general",
      maxOutreach: 0,
      prompt: "Scan SaaS market signals and report two actionable updates.",
    },
    manager.id,
  );

  const op2 = desk.recurringOperations.create(
    office,
    {
      title: "Competitor Pricing Watch",
      assignee: specialist.id,
      intervalMinutes: 60,
      kind: "general",
      maxOutreach: 0,
      prompt: "Track competitor pricing pages and summarize any tier changes.",
    },
    manager.id,
  );

  // Unrelated Needs input project must remain untouched
  const unrelatedId = randomUUID();
  desk.start(office, {
    id: unrelatedId,
    goal: "Manual founder review item",
    success: "Owner signoff",
    employee: specialist.id,
    due: "",
    limit: 5,
    recall: false,
    origin: { person: manager.id },
  });
  const unrelated = desk.list(office).find((x) => x.id === unrelatedId)!;
  unrelated.state = "Needs input";
  unrelated.reason = "Waiting for founder preference.";
  desk.save(office, unrelated);

  // op2 failed run must remain untouched when op1 succeeds
  const op2Run1 = desk.recurringOperations.runNow(office, op2.id);
  assert.equal(op2Run1.launched, true);
  assert.ok(op2Run1.projectId);
  const op2Proj = desk.list(office).find((x) => x.id === op2Run1.projectId)!;
  op2Proj.state = "Needs input";
  op2Proj.reason = "Transient error on op2.";
  desk.save(office, op2Proj);
  desk.recurringOperations.onProjectComplete(
    office,
    op2Run1.projectId,
    "",
    false,
    "Transient error on op2.",
  );

  // op1 run #1 fails into Needs input
  const op1Run1 = desk.recurringOperations.runNow(office, op1.id);
  assert.equal(op1Run1.launched, true);
  assert.ok(op1Run1.projectId);
  const failedProj = desk.list(office).find((x) => x.id === op1Run1.projectId)!;
  failedProj.state = "Needs input";
  failedProj.reason = "Reviewers returned this task 2 times.";
  failedProj.reviewPause = { ticket: failedProj.tickets[0].id, digest: "old-digest" };
  desk.save(office, failedProj);
  desk.recurringOperations.onProjectComplete(
    office,
    op1Run1.projectId,
    "",
    false,
    failedProj.reason,
  );

  // op1 run #2 launches and completes successfully
  const op1Run2 = desk.recurringOperations.runNow(office, op1.id);
  assert.equal(op1Run2.launched, true);
  assert.ok(op1Run2.projectId);
  assert.notEqual(op1Run2.projectId, op1Run1.projectId);

  desk.recurringOperations.onProjectComplete(
    office,
    op1Run2.projectId,
    "Fresh recurring report completed cleanly.",
    true,
  );

  // Assert op1 run #1 was auto-superseded into Canceled
  const superseded = desk.list(office).find((x) => x.id === op1Run1.projectId)!;
  assert.equal(superseded.state, "Canceled");
  assert.equal(superseded.reason, undefined);
  assert.equal(superseded.reviewPause, undefined);
  assert.ok(
    superseded.log.some(
      (e) =>
        e.kind === "settings" &&
        e.text ===
          `Superseded by successful recurring run (${op1Run2.projectId!.slice(0, 8)})`,
    ),
    "Expected supersede log entry with new run prefix",
  );

  // Assert unrelated project and op2's failed project remain Needs input untouched
  const unrelatedAfter = desk.list(office).find((x) => x.id === unrelatedId)!;
  assert.equal(unrelatedAfter.state, "Needs input");
  assert.equal(unrelatedAfter.reason, "Waiting for founder preference.");

  const op2After = desk.list(office).find((x) => x.id === op2Run1.projectId)!;
  assert.equal(op2After.state, "Needs input");
  assert.equal(op2After.reason, "Transient error on op2.");
});
