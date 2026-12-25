import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import type { Invoke, Outcome } from "../../../server/runtime/cli.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { chart, organize } from "../../../server/team/organization.ts";
import { createCompany } from "../../../server/team/companies.ts";
import { extractJsonObject } from "../../../server/team/supervisor.ts";
import { ongoingProjectId } from "../../../server/operations/ongoingGoal.ts";
import type { Office } from "../../../src/contracts.ts";

const o: Office = "studio";

function disableLimits(runner: Runner, office: Office = o) {
  const cap = runner.capacity(office);
  if (cap.enforced) runner.setEnforcement(office, false, cap.version, true);
}

test("extractJsonObject strips fences and extracts balanced JSON from wrapped prose", () => {
  assert.deepEqual(
    extractJsonObject('```json\n{"action":"finish","reason":"All good"}\n```'),
    { action: "finish", reason: "All good" },
  );
  assert.deepEqual(
    extractJsonObject(
      'Here is my structured decision:\n{"action":"guide","reason":"Keep {braces} inside quotes."}\nThanks!',
    ),
    { action: "guide", reason: "Keep {braces} inside quotes." },
  );
  assert.throws(() => extractJsonObject("plain text with no json"));
});

test("1. output-too-long and malformed-output retry cleanly without false repeated-question stop, and legacy repeatedDraftFailure self-recovers", async (t) => {
  // Part A: Fresh managed goal hits output-too-long (>24k) and malformed-output twice, retries cleanly, and completes.
  {
    const lab = new Lab(":memory:");
    t.after(() => lab.db.close());
    const prompts: string[] = [];
    const responses: (string | Outcome)[] = [
      JSON.stringify({
        action: "assign",
        employee: "Maya Chen",
        task: "Draft the product architecture and QA checklist",
        criteria: "Include concrete tests and explicit evidence gaps.",
        reason: "Maya owns architecture planning.",
      }),
      // Attempt 1: oversized deliverable (>24,000 chars triggers output-too-long in Runner)
      "A".repeat(25000),
      // Attempt 2: malformed output from CLI
      { status: "error", failure: "malformed-output" },
      // Attempt 3: clean deliverable after corrective recovery hint
      "## Architecture & QA Checklist\n- Smoke test login\n- Gap: production load test pending.",
      // Review: fenced JSON wrapped in prose (tests extractJsonObject resilience)
      'Review complete:\n```json\n{"action":"finish","reason":"Architecture checklist is clear and flags gaps."}\n```',
    ];
    const runner = new Runner(
      lab,
      async (_, prompt) => {
        prompts.push(prompt);
        const next = responses.shift();
        assert.ok(next !== undefined, "Unexpected extra call " + prompts.length);
        return typeof next === "object"
          ? next
          : { status: "ok", tokens: 6, text: next };
      },
      20,
      480000,
    );
    disableLimits(runner);
    const desk = new OfficeService(new Conversations(runner));
    desk.retryBackoffMs = 0;

    desk.ongoingGoals.act(desk, o, {
      op: "start",
      id: randomUUID(),
      goal: "Prepare internal product architecture and QA checklist",
      assignmentCount: 1,
      managerContinuation: true,
      managerRuns: true,
      confirm: true,
    });
    await desk.resume(o);

    const [project] = desk.list(o);
    assert.equal(project.state, "Ready", project.reason);
    assert.equal(project.stepRecovery, undefined);
    assert.equal(desk.ongoingGoals.get(o)?.record.status, "Completed");
    assert.equal(prompts.length, 5);
    assert.match(prompts[2], /under 12,000 characters/i);
    assert.match(prompts[3], /could not be validated/i);
    assert.ok(
      !project.log.some((e) => /repeated question/i.test(e.text)),
      "Output validation failures must not falsely trigger repeated question",
    );
  }

  // Part B: Legacy already-blocked repeatedDraftFailure card whose last work attempt was malformed-output self-recovers.
  {
    const lab = new Lab(":memory:");
    t.after(() => lab.db.close());
    let calls = 0;
    const runner = new Runner(
      lab,
      async (_, prompt) => {
        calls++;
        if (calls === 1) {
          assert.match(prompt, /under 12,000 characters|could not be validated/i);
          return {
            status: "ok",
            tokens: 6,
            text: "Recovered concise internal deliverable with explicit gaps.",
          };
        }
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "finish",
            reason: "Recovered draft verified.",
          }),
        };
      },
      20,
      480000,
    );
    disableLimits(runner);
    const desk = new OfficeService(new Conversations(runner));
    desk.retryBackoffMs = 0;

    const goalId = randomUUID();
    const projectId = ongoingProjectId(o, goalId, 1);
    const manager = desk.c.people(o).find((e) => e.role === "Manager")!.id;
    const worker = desk.c.people(o).find((e) => e.role === "Researcher")!.id;

    desk.ongoingGoals.act(desk, o, {
      op: "start",
      id: goalId,
      goal: "Produce internal launch readiness brief",
      assignmentCount: 1,
      managerContinuation: true,
      managerRuns: true,
      confirm: true,
    });
    const p = desk.list(o).find((x) => x.id === projectId)!;
    desk.assign(
      o,
      p,
      {
        employee: worker,
        task: "Draft launch readiness brief",
        criteria: "Include risks and open gaps.",
      },
      manager,
    );
    const failedEvent = "talk-" + p.step;
    const repeatedReason =
      "The specialist could not produce a draft after manager guidance. Work stopped to avoid a repeated question. Review the assignment or change the specialist.";
    p.direction = {
      ticket: p.tickets[0].id,
      worker,
      source: "manager",
      text: "Keep the brief focused.",
      at: Date.now() - 2000,
    };
    // Simulate an earlier compact rewrite already present in log.
    desk.log(
      p,
      "System",
      "Reserved one compact draft rewrite and kept all required reviews.",
      "settings",
    );
    p.receipts = [
      {
        stage: "Assigned",
        actor: worker,
        at: Date.now() - 1000,
        event: failedEvent,
        result: "Stopped · error",
        settings: {},
      },
    ];
    p.used = 4;
    lab.db
      .prepare("INSERT INTO work(office,id,event,body) VALUES(?,?,?,?)")
      .run(
        o,
        randomUUID(),
        failedEvent,
        JSON.stringify({
          id: randomUUID(),
          office: o,
          employee: worker,
          event: failedEvent,
          state: "Stopped · error",
          attempts: [
            {
              at: Date.now() - 1000,
              status: "error",
              failure: "malformed-output",
              failureDetail: "Response exceeded 18000 chars",
            },
          ],
        }),
      );
    desk.block(p, repeatedReason);
    desk.save(o, p);
    // Pause parent ongoing goal exactly like live host did.
    const snap = desk.ongoingGoals.get(o)!;
    lab.db
      .prepare("UPDATE ongoing_goals SET version=version+1,body=? WHERE office=?")
      .run(
        JSON.stringify({
          ...snap.record,
          status: "Paused",
          reason: `Paused because assignment 1 needs input: ${repeatedReason}`,
        }),
        o,
      );

    await desk.resume(o);

    const recovered = desk.list(o).find((x) => x.id === projectId)!;
    assert.equal(recovered.state, "Ready", recovered.reason);
    assert.equal(desk.ongoingGoals.get(o)?.record.status, "Completed");
    assert.equal(calls, 2);
  }
});

test("2. repeated department review returns escalate to CEO instead of looping infinitely", async (t) => {
  for (const ceoAction of ["finish", "guide"] as const) {
    const lab = new Lab(":memory:");
    t.after(() => lab.db.close());
    const prompts: string[] = [];
    const replies: unknown[] = [
      {
        action: "delegate",
        employee: "Daniel Park",
        task: "Deliver onboarding playbook",
        criteria: "Cover setup steps and error recovery.",
        reason: "Daniel Park leads Product.",
      },
      {
        action: "assign",
        employee: "Priya Shah",
        task: "Draft onboarding playbook",
        criteria: "Cover setup steps and error recovery.",
        reason: "Priya Shah owns onboarding docs.",
      },
      "Onboarding draft v1",
      { action: "revise", reason: "Add setup steps." },
      "Onboarding draft v2 with setup steps",
      { action: "revise", reason: "Add error recovery." },
      "Onboarding draft v3 with setup steps and error recovery",
      // 3rd return from department lead triggers automatic escalation to CEO!
      { action: "revise", reason: "Polish heading capitalization." },
      ...(ceoAction === "finish"
        ? [
            {
              action: "finish",
              reason:
                "Draft v3 satisfies setup and recovery criteria; accepted directly by CEO.",
            },
          ]
        : [
            {
              action: "guide",
              reason:
                "Heading capitalization is non-blocking. Approve draft v3 now.",
            },
            { action: "approve", reason: "Approved per CEO guidance." },
            {
              action: "finish",
              reason: "Onboarding playbook reviewed and accepted.",
            },
          ]),
    ];
    const runner = new Runner(
      lab,
      async (_, prompt) => {
        prompts.push(prompt);
        const next = replies.shift();
        assert.ok(next !== undefined, "Unexpected extra call " + prompts.length);
        return {
          status: "ok",
          tokens: 5,
          text: typeof next === "string" ? next : JSON.stringify(next),
        };
      },
      20,
      480000,
    );
    disableLimits(runner);
    const desk = new OfficeService(new Conversations(runner));
    const [baseSeat] = chart(desk.c, o);
    organize(
      desk.c,
      o,
      [
        { ...baseSeat, department: "Operations" },
        { ...baseSeat, name: "Daniel Park", department: "Product" },
        {
          ...baseSeat,
          name: "Priya Shah",
          lead: "Daniel Park",
          department: "Product",
        },
      ],
      true,
    );

    desk.ongoingGoals.act(desk, o, {
      op: "start",
      id: randomUUID(),
      goal: "Create internal onboarding playbook",
      assignmentCount: 1,
      managerContinuation: true,
      managerRuns: true,
      confirm: true,
    });
    await desk.resume(o);

    const [p] = desk.list(o);
    assert.equal(p.state, "Ready", p.reason);
    assert.equal(desk.ongoingGoals.get(o)?.record.status, "Completed");
    assert.ok(
      p.log.some((e) =>
        e.text.startsWith("Escalated repeated department review returns (3)"),
      ),
      "Expected 3rd lead return to escalate to CEO",
    );
    assert.match(prompts[7], /reviewRound":3/);
    assert.match(prompts[8], /Returned this draft 3 times without convergence/);
    // Verify review evidence and internal owner acceptance remain cryptographically valid.
    const digest = desk.currentReview(o, p);
    assert.ok(digest, "Review digest must remain valid for " + ceoAction);
    desk.change(o, { op: "accept", id: p.id, revision: p.revision, digest });
    assert.equal(desk.list(o)[0].state, "Complete");
    assert.equal(replies.length, 0);
  }
});

test("3. cross-department internal consultation with bounded read retry delivers real findings to original writer", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const prompts: string[] = [];
  const replies: (string | Outcome)[] = [
    JSON.stringify({
      action: "assign",
      employee: "Maya Chen",
      task: "Draft launch demand and API readiness brief",
      criteria: "Include engineering rate-limit assessment and gaps.",
      reason: "Maya owns Growth launch briefs.",
    }),
    // Maya asks for cross-department Engineering assessment from Owen
    JSON.stringify({
      action: "ask",
      reason:
        "Can Owen in Engineering assess our API rate-limit ceiling for the launch brief?",
    }),
    // CEO dispatches consult to Owen (different department, not Maya's direct report)
    JSON.stringify({
      action: "consult",
      employee: "Owen",
      reason:
        "Assess API rate-limit constraints and identify missing load-test evidence.",
    }),
    // Owen's first read attempt times out -> bounded read retry automatically retries!
    { status: "timeout" },
    // Owen's retry succeeds with real engineering findings
    "Engineering assessment: default ceiling is 100 req/min per tenant; gap: stress test not yet executed.",
    // CEO receives Owen's findings in observations and guides Maya
    JSON.stringify({
      action: "guide",
      reason:
        "Use Owen's 100 req/min engineering ceiling and explicitly list the missing stress test.",
    }),
    // Maya resumes with observations + manager guidance
    "Growth launch brief: planned under Owen's 100 req/min tenant limit; open gap: stress test pending.",
    // CEO finishes
    JSON.stringify({
      action: "finish",
      reason: "Cross-department engineering assessment incorporated cleanly.",
    }),
  ];

  const runner = new Runner(
    lab,
    async (_, prompt) => {
      prompts.push(prompt);
      const next = replies.shift();
      assert.ok(next !== undefined, "Unexpected extra call " + prompts.length);
      return typeof next === "object"
        ? next
        : { status: "ok", tokens: 5, text: next };
    },
    20,
    480000,
  );
  disableLimits(runner);
  const desk = new OfficeService(new Conversations(runner));
  const [baseSeat] = chart(desk.c, o);
  organize(
    desk.c,
    o,
    [
      { ...baseSeat, department: "Growth" },
      {
        ...baseSeat,
        name: "Owen",
        specialty: "Backend Engineering",
        department: "Engineering",
      },
    ],
    true,
  );

  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: "Prepare launch demand and engineering readiness brief",
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    confirm: true,
  });
  await desk.resume(o);

  const [p] = desk.list(o);
  assert.equal(p.state, "Ready", p.reason);
  assert.equal(desk.ongoingGoals.get(o)?.record.status, "Completed");
  assert.equal(replies.length, 0);
  // CEO saw Owen listed in availableSpecialists across departments.
  assert.match(prompts[2], /availableSpecialists/);
  assert.match(prompts[2], /Owen/);
  assert.match(prompts[2], /Engineering/);
  // Both CEO and Maya received Owen's actual findings in observations.
  assert.match(prompts[5], /100 req\/min/);
  assert.match(prompts[6], /100 req\/min/);
  assert.equal(p.reads?.length, 1);
  assert.equal(p.reads?.[0].retries, 1);
  assert.match(p.reads?.[0].result ?? "", /100 req\/min/);
  assert.ok(desk.currentReview(o, p));
});

test("4. manager reassigns a stuck non-publicResearch task to another eligible specialist", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const replies: unknown[] = [
    {
      action: "assign",
      employee: "Maya Chen",
      task: "Audit SQL query performance regressions",
      criteria: "List top slow queries and remediation plan.",
      reason: "Initial assignment.",
    },
    {
      action: "ask",
      reason:
        "This requires deep database profiling outside my marketing remit.",
    },
    {
      action: "reassign",
      employee: "Priya",
      reason: "Priya specializes in database performance engineering.",
    },
    "SQL audit: indexed orders.created_at; gap: staging benchmark pending.",
    { action: "finish", reason: "Database audit verified." },
  ];
  const runner = new Runner(
    lab,
    async () => {
      const next = replies.shift();
      assert.ok(next !== undefined);
      return {
        status: "ok",
        tokens: 5,
        text: typeof next === "string" ? next : JSON.stringify(next),
      };
    },
    20,
    480000,
  );
  disableLimits(runner);
  const desk = new OfficeService(new Conversations(runner));
  const [baseSeat] = chart(desk.c, o);
  organize(
    desk.c,
    o,
    [
      { ...baseSeat, department: "Growth" },
      {
        ...baseSeat,
        name: "Priya",
        specialty: "Database Engineering",
        department: "Engineering",
      },
    ],
    true,
  );

  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: "Produce internal SQL performance audit",
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    confirm: true,
  });
  await desk.resume(o);

  const [p] = desk.list(o);
  assert.equal(p.state, "Ready", p.reason);
  assert.equal(desk.ongoingGoals.get(o)?.record.status, "Completed");
  assert.equal(p.tickets[0].firstWriter, "studio-researcher");
  assert.equal(desk.person(o, p.tickets[0].employee).name, "Priya");
  assert.ok(p.log.some((e) => e.text.includes("Reassigned to Priya")));
  assert.equal(replies.length, 0);
});

test("5. transient failures, host restart drain, and 24h+ sleep manager heartbeat recover autonomously", async (t) => {
  // Part A: Timeout + provider-transient with real nextRetryAt backoff timer wakeup.
  {
    const lab = new Lab(":memory:");
    t.after(() => lab.db.close());
    const replies: (string | Outcome)[] = [
      { status: "timeout" },
      { status: "error", failure: "provider-transient" },
      JSON.stringify({
        action: "assign",
        employee: "Maya Chen",
        task: "Draft resilience verification plan",
        criteria: "Cover retry behavior and open gaps.",
        reason: "Maya owns verification plans.",
      }),
      "Resilience verification plan covering retries and open gaps.",
      JSON.stringify({
        action: "finish",
        reason: "Resilience plan verified.",
      }),
    ];
    const runner = new Runner(
      lab,
      async () => {
        const next = replies.shift();
        assert.ok(next !== undefined);
        return typeof next === "object"
          ? next
          : { status: "ok", tokens: 4, text: next };
      },
      20,
      480000,
    );
    disableLimits(runner);
    const desk = new OfficeService(new Conversations(runner));
    desk.retryBackoffMs = 25;

    desk.ongoingGoals.act(desk, o, {
      op: "start",
      id: randomUUID(),
      goal: "Document internal retry resilience plan",
      assignmentCount: 1,
      managerContinuation: true,
      managerRuns: true,
      confirm: true,
    });
    await desk.resume(o);

    const deadline = Date.now() + 2000;
    while (
      desk.ongoingGoals.get(o)?.record.status !== "Completed" &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    assert.equal(desk.list(o)[0].state, "Ready");
    assert.equal(desk.ongoingGoals.get(o)?.record.status, "Completed");
    assert.equal(replies.length, 0);
  }

  // Part B: Simulated host restart (manager_drains + Canceled) + >24h sleep keeps 5-min manager heartbeat alive & recovers.
  {
    const lab = new Lab(":memory:");
    t.after(() => lab.db.close());
    const replies: unknown[] = [
      "Draft completed after host restart.",
      { action: "finish", reason: "Verified after restart recovery." },
    ];
    const runner = new Runner(
      lab,
      async () => {
        const next = replies.shift();
        assert.ok(next !== undefined);
        return {
          status: "ok",
          tokens: 4,
          text: typeof next === "string" ? next : JSON.stringify(next),
        };
      },
      20,
      480000,
    );
    const desk = new OfficeService(new Conversations(runner));
    desk.retryBackoffMs = 0;

    // Newly created company starts with 5-minute manager recovery heartbeat enabled by default.
    const companyOffice = createCompany(
      runner,
      {
        name: "Northstar Labs",
        type: "Independent workspace",
        job: "Build durable internal operations",
        employee: "Elena Vance",
        role: "Manager",
        signal: "reviewed evidence",
        contact: "confirmed identity",
      },
      {
        manager: "Elena Vance",
        staff: [{ name: "Kai Lin", specialty: "Operations" }],
        limit: 3,
        remember: false,
        hiring: false,
      },
    );
    const managerId = companyOffice + "-manager";
    const workerId = companyOffice + "-researcher";
    assert.equal(desk.checks.list(companyOffice)[managerId]?.minutes, 5);
    disableLimits(runner, companyOffice);

    const goalId = randomUUID();
    const projectId = ongoingProjectId(companyOffice, goalId, 1);
    desk.ongoingGoals.act(desk, companyOffice, {
      op: "start",
      id: goalId,
      goal: "Build durable internal operations guide",
      assignmentCount: 1,
      managerContinuation: true,
      managerRuns: true,
      confirm: true,
    });
    const p = desk.list(companyOffice).find((x) => x.id === projectId)!;
    desk.assign(
      companyOffice,
      p,
      {
        employee: workerId,
        task: "Draft durable operations guide",
        criteria: "Include restart recovery steps.",
      },
      managerId,
    );
    desk.save(companyOffice, p);

    // Record simulated host drain before the project gets canceled & paused.
    const live = desk.list(companyOffice).find((x) => x.id === projectId)!;
    const drainEvent = "talk-" + live.step;
    lab.db.exec(
      "CREATE TABLE IF NOT EXISTS manager_drains(office TEXT,project TEXT,event TEXT,revision INTEGER,PRIMARY KEY(office,project))",
    );
    lab.db
      .prepare("INSERT OR REPLACE INTO manager_drains VALUES(?,?,?,?)")
      .run(companyOffice, live.id, drainEvent, live.revision);
    live.receipts = [
      {
        stage: "Assigned",
        actor: workerId,
        at: Date.now(),
        event: drainEvent,
        result: "Canceled",
        settings: {},
      },
    ];
    desk.block(live, "Canceled · Check Runner and provide instructions to resume.");
    desk.save(companyOffice, live);
    const snap = desk.ongoingGoals.get(companyOffice)!;
    lab.db
      .prepare("UPDATE ongoing_goals SET version=version+1,body=? WHERE office=?")
      .run(
        JSON.stringify({
          ...snap.record,
          status: "Paused",
          reason:
            "Paused because assignment 1 needs input: Canceled · Check Runner and provide instructions to resume.",
        }),
        companyOffice,
      );

    // Simulate >24h host sleep: 5-min manager heartbeat must NOT disable itself!
    const afterSleep = Date.now() + 30 * 3600000;
    assert.equal(desk.checks.tick(afterSleep), 1);
    const checkAfter = desk.checks.list(companyOffice)[managerId];
    assert.equal(checkAfter.minutes, 5);
    assert.equal(checkAfter.review, undefined);
    assert.ok(checkAfter.due >= afterSleep + 300000);

    await desk.resume(companyOffice);

    const finished = desk.list(companyOffice).find((x) => x.id === projectId)!;
    assert.equal(finished.state, "Ready", finished.reason);
    assert.equal(desk.ongoingGoals.get(companyOffice)?.record.status, "Completed");
    assert.equal(replies.length, 0);
  }
});

test("6. manager-controlled follow-up chaining and parallel departments run beyond legacy caps without looping", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let activeCalls = 0;
  let maxConcurrent = 0;
  let engRevisions = 0;

  const invoke: Invoke = async (_engine, prompt) => {
    activeCalls++;
    maxConcurrent = Math.max(maxConcurrent, activeCalls);
    try {
      // Small async yield so parallel wave concurrency is observable.
      await new Promise((resolve) => setTimeout(resolve, 15));
      const isSecondGoal = prompt.includes("Build concrete onboarding MVP");
      const isGrowthDept =
        prompt.includes("department and lead Growth · Jo") ||
        prompt.includes("growth funnel assumptions") ||
        prompt.includes("onboarding MVP launch messaging") ||
        prompt.includes('"employee":"Jo"');

      if (
        prompt.includes("Use assign to select one exact employee name") &&
        !prompt.includes("Check current.output") &&
        !prompt.includes("Do the current task")
      ) {
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "assign",
            employee: isGrowthDept ? "Jo" : "Maya Chen",
            task: isSecondGoal
              ? isGrowthDept
                ? "Prepare onboarding MVP launch messaging"
                : "Build onboarding MVP architecture and QA tests"
              : isGrowthDept
                ? "Define initial growth funnel assumptions"
                : "Define initial technical discovery spec",
            criteria: "List concrete checks and explicit evidence gaps.",
            reason: "Assigned to department owner.",
          }),
        };
      }
      if (prompt.includes("Check current.output")) {
        // Push Engineering card in Goal 1 past the legacy 9-run cap (5 revisions = 12+ runs on this card).
        if (!isSecondGoal && !isGrowthDept && engRevisions < 5) {
          return {
            status: "ok",
            tokens: 4,
            text: JSON.stringify({
              action: "revise",
              reason: "Tighten acceptance test #" + (engRevisions + 1),
            }),
          };
        }
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "finish",
            reason: isSecondGoal
              ? "MVP work reviewed and verified."
              : "Discovery work verified; moving to MVP execution.",
            // Goal 1 chains into Goal 2; Goal 2 tries to propose Goal 1's goal (must NOT loop!).
            ...(!isGrowthDept
              ? {
                  nextGoal: isSecondGoal
                    ? "Plan internal product discovery and launch"
                    : "Build concrete onboarding MVP and QA suite",
                }
              : {}),
          }),
        };
      }
      if (!isSecondGoal && !isGrowthDept) engRevisions++;
      return {
        status: "ok",
        tokens: 4,
        text: isSecondGoal
          ? isGrowthDept
            ? "MVP launch messaging with explicit evidence gaps."
            : "Onboarding MVP architecture and QA tests with explicit gaps."
          : isGrowthDept
            ? "Growth funnel assumptions with explicit gaps."
            : "Technical discovery spec v" + engRevisions + " with explicit gaps.",
      };
    } finally {
      activeCalls--;
    }
  };

  const runner = new Runner(lab, invoke, 3, 480000);
  disableLimits(runner);
  const desk = new OfficeService(new Conversations(runner));
  const [baseSeat] = chart(desk.c, o);
  organize(
    desk.c,
    o,
    [
      { ...baseSeat, department: "Engineering" },
      { ...baseSeat, name: "Jo", department: "Growth" },
    ],
    true,
  );

  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: "Plan internal product discovery and launch",
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    coverDepartments: true,
    confirm: true,
  });
  await desk.resume(o);

  const finalGoal = desk.ongoingGoals.get(o)!.record;
  const projects = desk.list(o);

  // Chained cleanly from Goal 1 -> Goal 2 with managerRuns + coverDepartments preserved, and stopped without looping!
  assert.equal(finalGoal.status, "Completed");
  assert.equal(finalGoal.goal, "Build concrete onboarding MVP and QA suite");
  assert.equal(finalGoal.managerRuns, true);
  assert.equal(finalGoal.managerContinuation, true);
  assert.equal(finalGoal.coverDepartments, true);
  assert.equal(finalGoal.chainDepth, 1);
  assert.equal(projects.length, 4);
  assert.ok(projects.every((p) => p.state === "Ready"));
  assert.ok(
    projects.some((p) => p.used > 9),
    "Expected card to progress beyond legacy 9-run cap when limits are disabled",
  );
  assert.ok(
    maxConcurrent >= 2,
    "Expected independent department cards to run in parallel (saw maxConcurrent=" +
      maxConcurrent +
      ")",
  );
});

test("7. CEO can hire a missing specialist mid-goal on a managerRuns slot 2 assignment into a target department", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const prompts: string[] = [];
  const replies: unknown[] = [
    // Slot 1 Planning -> assign existing specialist
    {
      action: "assign",
      employee: "Maya Chen",
      task: "Draft internal product launch readiness summary",
      criteria: "List launch checklist and open gaps.",
      reason: "Maya owns launch summaries.",
    },
    // Slot 1 Draft
    "Launch readiness summary with explicit evidence gaps.",
    // Slot 1 Review
    { action: "finish", reason: "Slot 1 launch summary verified." },
    // Slot 2 Planning -> hire missing Security specialist mid-goal into Security department
    {
      action: "hire",
      hire: {
        name: "Nora Reid",
        specialty: "Security Engineering",
        department: "Security",
      },
      task: "Draft internal threat model and access audit",
      criteria: "Cover auth boundaries and open verification gaps.",
      reason: "Security engineering specialty is missing for slot 2.",
    },
    // Slot 2 Draft by newly hired Nora Reid
    "Internal threat model and access audit covering auth boundaries and open gaps.",
    // Slot 2 Review
    { action: "finish", reason: "Security threat model verified." },
  ];

  const runner = new Runner(
    lab,
    async (_engine, prompt) => {
      prompts.push(prompt);
      const next = replies.shift();
      assert.ok(next !== undefined, "Unexpected extra call " + prompts.length);
      return {
        status: "ok",
        tokens: 5,
        text: typeof next === "string" ? next : JSON.stringify(next),
      };
    },
    20,
    480000,
  );
  disableLimits(runner);
  const desk = new OfficeService(new Conversations(runner));

  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: "Complete internal launch readiness and security audit",
    assignmentCount: 2,
    managerContinuation: true,
    managerRuns: true,
    confirm: true,
  });
  await desk.resume(o);

  assert.equal(replies.length, 0);
  assert.equal(desk.ongoingGoals.get(o)?.record.status, "Completed");
  const projects = desk.list(o);
  assert.equal(projects.length, 2);
  assert.ok(projects.every((p) => p.state === "Ready"));
  // Slot 2 Planning prompt must advertise the mid-goal hire capability.
  assert.match(prompts[3], /"action":"hire"/);

  const hired = desk.c.people(o).find((e) => e.name === "Nora Reid");
  assert.ok(hired, "Expected CEO mid-goal hire Nora Reid to join roster");
  assert.equal(hired.specialty, "Security Engineering");
  const seat = chart(desk.c, o).find((s) => s.name === "Nora Reid");
  assert.equal(seat?.department, "Security");

  const slot2 = projects.find((p) => p.ongoing?.slot === 2)!;
  assert.ok(slot2);
  assert.equal(slot2.tickets[0]?.employee, hired.id);
  assert.ok(
    slot2.log.some((e) => e.text.includes("Hired Nora Reid for this goal")),
  );
  assert.ok(desk.currentReview(o, slot2));
});
