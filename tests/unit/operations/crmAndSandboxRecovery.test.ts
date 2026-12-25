import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import type { Outcome } from "../../../server/runtime/cli.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { createCompany } from "../../../server/team/companies.ts";
import type { Office } from "../../../src/contracts.ts";

const o: Office = "studio";

function disableLimits(runner: Runner, office: Office = o) {
  const cap = runner.capacity(office);
  if (cap.enforced) runner.setEnforcement(office, false, cap.version, true);
}

test("1. bounded sandbox-denied recovery retries up to 2 times with RETRY NOTICE on managed goals and stops cleanly after 3 consecutive tool denials", async (t) => {
  // Part A: Managed goal hits sandbox-denied once on specialist draft, retries with RETRY NOTICE, and succeeds on attempt 2.
  {
    const lab = new Lab(":memory:");
    t.after(() => lab.db.close());
    const prompts: string[] = [];
    const replies: (string | Outcome)[] = [
      JSON.stringify({
        action: "assign",
        employee: "Maya Chen",
        task: "Implement pricing calculator module and smoke tests",
        criteria: "Deliver fenced code and test blocks with explicit gaps.",
        reason: "Maya owns internal pricing tooling.",
      }),
      // Specialist attempt 1: invokes a disabled shell/filesystem tool -> sandbox-denied
      { status: "unsafe", failureDetail: "command_execution blocked" },
      // Specialist attempt 2: follows RETRY NOTICE and returns fenced file block
      [
        "## Pricing Calculator",
        "```file:src/pricing.js",
        "export function estimateTotal(hours, rate) { return hours * rate; }",
        "```",
        "Gap: production billing integration pending.",
      ].join("\n"),
      // CEO finish review
      JSON.stringify({
        action: "finish",
        reason: "Pricing module delivered cleanly without tool calls.",
      }),
    ];

    const runner = new Runner(
      lab,
      async (_, prompt) => {
        prompts.push(prompt);
        const next = replies.shift();
        assert.ok(next !== undefined, "Unexpected extra call #" + prompts.length);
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
      goal: "Build internal pricing calculator module and unit test",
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
    assert.equal(prompts.length, 4);
    assert.equal(replies.length, 0);
    // Pure-JSON / no-tools guard present on planning/review and no-tools guard on draft.
    assert.match(
      prompts[0],
      /Respond with pure JSON text only; do not invoke shell, terminal, or filesystem tools\./,
    );
    assert.match(
      prompts[1],
      /do not invoke shell, terminal, or filesystem tools\./,
    );
    // Retry prompt includes explicit RETRY NOTICE + fenced file block guidance.
    assert.match(prompts[2], /RETRY NOTICE: Your previous attempt invoked a shell or filesystem tool/);
    assert.match(prompts[2], /fenced file blocks \(like ```file:src\/app\.ts\)/);
    assert.ok(
      project.log.some((entry) =>
        entry.text.includes("Retrying step without tool calls (attempt 1 of 2)"),
      ),
      "Expected sandbox-denied retry log entry",
    );
  }

  // Part B: 3 consecutive sandbox-denied attempts exhaust the 2-retry cap and stop cleanly in Needs input (never infinite loops).
  {
    const lab = new Lab(":memory:");
    t.after(() => lab.db.close());
    const prompts: string[] = [];
    const replies: (string | Outcome)[] = [
      JSON.stringify({
        action: "assign",
        employee: "Maya Chen",
        task: "Draft internal onboarding guide",
        criteria: "Include steps and gaps.",
        reason: "Maya owns onboarding docs.",
      }),
      { status: "unsafe" },
      { status: "unsafe" },
      { status: "unsafe" },
    ];

    const runner = new Runner(
      lab,
      async (_, prompt) => {
        prompts.push(prompt);
        const next = replies.shift();
        assert.ok(next !== undefined, "Must not loop beyond 2 sandbox-denied retries (call #" + prompts.length + ")");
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
      goal: "Create internal onboarding checklist",
      assignmentCount: 1,
      managerContinuation: true,
      managerRuns: true,
      confirm: true,
    });
    await desk.resume(o);

    const [blocked] = desk.list(o);
    assert.equal(blocked.state, "Needs input");
    assert.match(blocked.reason ?? "", /outside the approved runner policy/i);
    assert.equal(blocked.stepRecovery?.code, "sandbox-denied");
    assert.equal(blocked.stepRecovery?.attempts, 2);
    assert.equal(desk.ongoingGoals.get(o)?.record.status, "Paused");
    assert.equal(prompts.length, 4);
    assert.match(prompts[2], /RETRY NOTICE:/);
    assert.match(prompts[3], /RETRY NOTICE:/);

    // Neither resume() nor heartbeat recoverBlockedProject() may re-arm after 2 retries.
    assert.equal(desk.recoverBlockedProject(o, blocked, true), false);
    await desk.resume(o);
    assert.equal(prompts.length, 4);
  }

  // Part C: Non-managed project does NOT auto-retry sandbox-denied; blocks immediately on first unsafe attempt.
  {
    const lab = new Lab(":memory:");
    t.after(() => lab.db.close());
    const prompts: string[] = [];
    const replies: (string | Outcome)[] = [
      JSON.stringify({
        action: "assign",
        employee: "Maya Chen",
        task: "Draft internal status memo",
        criteria: "Include milestones and gaps.",
        reason: "Maya owns status memos.",
      }),
      { status: "unsafe" },
    ];
    const runner = new Runner(
      lab,
      async (_, prompt) => {
        prompts.push(prompt);
        const next = replies.shift();
        assert.ok(next !== undefined, "Non-managed project must not auto-retry sandbox-denied");
        return typeof next === "object"
          ? next
          : { status: "ok", tokens: 5, text: next };
      },
      20,
      480000,
    );
    const desk = new OfficeService(new Conversations(runner));
    desk.start(o, {
      id: randomUUID(),
      goal: "Write an internal status memo",
      due: "",
      employee: "",
      limit: 6,
      recall: false,
    });
    await desk.resume(o);

    const [blocked] = desk.list(o);
    assert.equal(blocked.state, "Needs input");
    assert.match(blocked.reason ?? "", /outside the approved runner policy/i);
    assert.equal(blocked.stepRecovery, undefined);
    assert.equal(prompts.length, 2);
  }
});

test("2. autonomous client acquisition grants Local CRM via ongoingGoal localCrm, creates CRM on Planning, stages grounded leads on CEO Review finish, and rejects hallucinated domains with zero external email", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const prompts: string[] = [];

  const replies: string[] = [
    // 1. Planning: CEO creates Local CRM and delegates prospect research to Maya Chen
    JSON.stringify({
      action: "assign",
      employee: "Maya Chen",
      task: "Research two qualified SMB target accounts for our web & portal agency",
      criteria: "Return exact company names, domains, service fit, and verification gaps.",
      reason: "Maya leads Growth prospect research.",
      tools: {
        createCrm: true,
        requests: [],
      },
    }),
    // 2. Assigned draft: Growth specialist returns two grounded prospects
    [
      "## Qualified Target Accounts",
      "1. **Acme Software LLC** (`acmesoftware.example`) — Strong fit for Web/SEO modernization; public site lacks structured onboarding.",
      "2. **Bright Clinic Health** (`brightclinic.example`) — Regional clinic needing Patient Portal UX overhaul; contact channel still needs verification.",
      "Gap: No outbound contact sent; verify public role inboxes before any outreach.",
    ].join("\n"),
    // 3. Review (CEO finish): stages the two grounded leads plus one hallucinated domain (must be rejected) and an outreach item (must be stripped/ignored)
    JSON.stringify({
      action: "finish",
      reason: "Prospect shortlist verified and staged into the local CRM with zero external sends.",
      tools: {
        leads: [
          {
            domain: "acmesoftware.example",
            company: "Acme Software LLC",
            stage: "Qualified",
            serviceFit: "Web/SEO",
            next: "Prepare tailored discovery brief",
          },
          {
            domain: "brightclinic.example",
            company: "Bright Clinic Health",
            stage: "Research",
            serviceFit: "Patient Portal",
            next: "Verify public contact channel",
          },
          {
            domain: "unmentioned.example",
            company: "Ghost Corp",
            stage: "Qualified",
            serviceFit: "SEO",
            next: "Must be rejected because domain is ungrounded",
          },
        ],
        outreach: [
          {
            domain: "acmesoftware.example",
            subject: "Do not send",
            body: "No external email may be sent from review.",
          },
        ],
        requests: [],
      },
    }),
  ];

  const runner = new Runner(
    lab,
    async (_, prompt) => {
      prompts.push(prompt);
      const next = replies.shift();
      assert.ok(next !== undefined, "Unexpected extra call #" + prompts.length);
      return { status: "ok", tokens: 6, text: next };
    },
    20,
    480000,
  );
  disableLimits(runner);
  const desk = new OfficeService(new Conversations(runner));
  const managerId = desk.c.people(o).find((e) => e.role === "Manager")!.id;

  // Before starting the ongoing goal, studio's company_tools is empty (manager: null).
  assert.equal(runner.companyTools.view(o).manager, null);
  assert.equal(runner.companyTools.view(o).mode, "none");
  assert.equal(
    runner.companyTools.available(o, managerId)?.localCrm,
    "permission required",
  );

  // Start manager-controlled ongoing goal with localCrm: true
  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: "Build an internal SMB client acquisition shortlist and stage verified leads in the local CRM",
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    localCrm: true,
    confirm: true,
  });

  // CEO immediately receives Local CRM authority + staging without manual Extensions setup.
  assert.equal(desk.ongoingGoals.get(o)?.record.localCrm, true);
  assert.equal(runner.companyTools.view(o).manager, managerId);
  assert.equal(runner.companyTools.view(o).staging, true);
  assert.equal(
    runner.companyTools.available(o, managerId)?.localCrm,
    "can create",
  );

  await desk.resume(o);

  const [project] = desk.list(o);
  assert.equal(project.state, "Ready", project.reason);
  assert.equal(desk.ongoingGoals.get(o)?.record.status, "Completed");
  assert.equal(prompts.length, 3);
  assert.equal(replies.length, 0);
  assert.ok(desk.currentReview(o, project), "Review evidence digest must stay valid");

  // Planning saw localCrm "can create"; Review saw localCrm "ready" + review CRM prompt.
  assert.match(prompts[0], /"localCrm":"can create"/);
  assert.match(prompts[2], /"localCrm":"ready"/);
  assert.match(
    prompts[2],
    /every domain must appear in the goal or reviewed draft\/artifacts; never send external email/,
  );

  // Local CRM created and contains ONLY the 2 grounded leads (hallucinated domain rejected).
  const crm = runner.companyTools.view(o);
  assert.equal(crm.mode, "local");
  assert.equal(crm.createdBy, managerId);
  assert.equal(crm.leads.length, 2);

  const acme = crm.leads.find((l) => l.domain === "acmesoftware.example");
  assert.ok(acme);
  assert.equal(acme.company, "Acme Software LLC");
  assert.equal(acme.stage, "Qualified");
  assert.equal(acme.serviceFit, "Web/SEO");
  assert.equal(acme.next, "Prepare tailored discovery brief");

  const clinic = crm.leads.find((l) => l.domain === "brightclinic.example");
  assert.ok(clinic);
  assert.equal(clinic.company, "Bright Clinic Health");
  assert.equal(clinic.stage, "Research");
  assert.equal(clinic.serviceFit, "Patient Portal");
  assert.equal(clinic.next, "Verify public contact channel");

  assert.equal(
    crm.leads.some((l) => l.domain === "unmentioned.example"),
    false,
    "Hallucinated domain must never be staged",
  );

  // Zero external emails queued or sent.
  assert.equal(crm.outbox?.length ?? 0, 0);
  assert.ok(
    project.log.some((entry) => entry.text === "Created the local CRM"),
    "Expected CRM creation log entry",
  );
  assert.ok(
    project.log.some((entry) => entry.text.includes("acmesoftware.example")),
    "Expected grounded lead staging log entry",
  );

  // Newly created companies via setup grant Local CRM to their CEO by default, while held draft imports (defaultHeartbeat: false) do not.
  const activeOrg = createCompany(
    runner,
    {
      name: "Apex Digital Co",
      type: "Independent workspace",
      job: "Acquire and serve SMB web clients",
      employee: "Elena Vance",
      role: "Manager",
      signal: "reviewed evidence",
      contact: "confirmed identity",
    },
    {
      manager: "Elena Vance",
      staff: [{ name: "Samira Patel", specialty: "Growth" }],
      limit: 3,
      remember: false,
      hiring: false,
    },
  );
  assert.equal(
    runner.companyTools.available(activeOrg, activeOrg + "-manager")?.localCrm,
    "can create",
  );
  assert.equal(
    runner.companyTools.available(activeOrg, activeOrg + "-manager")?.staging,
    true,
  );

  const heldDraftOrg = createCompany(
    runner,
    {
      name: "Blueprint Draft Co",
      type: "Custom team",
      job: "Imported blueprint waiting for owner review",
      employee: "Jordan Lee",
      role: "Manager",
      signal: "reviewed evidence",
      contact: "confirmed identity",
    },
    {
      manager: "Jordan Lee",
      staff: [{ name: "Alex Kim", specialty: "Operations" }],
      limit: 3,
      remember: false,
      hiring: false,
      defaultHeartbeat: false,
    },
  );
  assert.equal(runner.companyTools.view(heldDraftOrg).manager, null);
  assert.equal(
    runner.companyTools.available(heldDraftOrg, heldDraftOrg + "-manager")
      ?.localCrm,
    "permission required",
  );
});

test("3. revoking Local CRM mid-goal is preserved across automatic nextGoal follow-up and never silently re-granted", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const prompts: string[] = [];

  const replies: string[] = [
    // Goal 1 Planning: CEO creates Local CRM and assigns Maya Chen
    JSON.stringify({
      action: "assign",
      employee: "Maya Chen",
      task: "Research two qualified SMB target accounts for our web & portal agency",
      criteria: "Return exact company names, domains, and verification gaps.",
      reason: "Maya owns prospect research.",
      tools: {
        createCrm: true,
        requests: [],
      },
    }),
    // Goal 1 Specialist draft (owner revokes Local CRM right before this returns)
    [
      "## Target Shortlist",
      "1. **Acme Software LLC** (`acmesoftware.example`) — Strong Web/SEO fit.",
      "Gap: verify public contact channel before any outreach.",
    ].join("\n"),
    // Goal 1 CEO Review: finishes with a distinct nextGoal and attempts to stage a lead (must be ignored while revoked)
    JSON.stringify({
      action: "finish",
      reason: "Shortlist complete; proceeding to internal engineering onboarding documentation.",
      nextGoal: "Draft an internal engineering onboarding checklist and delivery QA rubric",
      tools: {
        leads: [
          {
            domain: "acmesoftware.example",
            company: "Acme Software LLC",
            stage: "Qualified",
            next: "Must not stage after owner revocation",
          },
        ],
      },
    }),
    // Follow-up Goal Planning: CEO assigns Maya Chen (Local CRM must remain revoked)
    JSON.stringify({
      action: "assign",
      employee: "Maya Chen",
      task: "Write the engineering onboarding checklist and delivery QA rubric",
      criteria: "Include clear verification steps and explicit gaps.",
      reason: "Maya owns internal engineering checklists.",
    }),
    // Follow-up Goal Specialist draft
    [
      "## Engineering Onboarding Checklist",
      "- Confirm local setup and automated test pass for followup-lead.example integration notes.",
      "Gap: production deployment credentials remain owner-managed.",
    ].join("\n"),
    // Follow-up Goal CEO Review: finishes and attempts to stage a lead (must remain rejected)
    JSON.stringify({
      action: "finish",
      reason: "Engineering onboarding checklist and QA rubric are ready for owner review.",
      tools: {
        leads: [
          {
            domain: "followup-lead.example",
            company: "Followup Lead Co",
            stage: "Research",
            next: "Must not stage because revocation persisted across nextGoal",
          },
        ],
      },
    }),
  ];

  let runner!: Runner;
  let revokedMidGoal = false;
  runner = new Runner(
    lab,
    async (_, prompt) => {
      prompts.push(prompt);
      if (prompts.length === 2 && !revokedMidGoal) {
        revokedMidGoal = true;
        runner.companyTools.act(o, {
          op: "revoke",
          version: runner.companyTools.view(o).version,
        });
      }
      const next = replies.shift();
      assert.ok(next !== undefined, "Unexpected extra call #" + prompts.length);
      return { status: "ok", tokens: 6, text: next };
    },
    20,
    480000,
  );
  disableLimits(runner);
  const desk = new OfficeService(new Conversations(runner));
  const managerId = desk.c.people(o).find((e) => e.role === "Manager")!.id;

  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: "Build an internal SMB client acquisition shortlist and stage verified leads in the local CRM",
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    localCrm: true,
    confirm: true,
  });

  // Initial owner-started goal grants Local CRM and staging.
  assert.equal(runner.companyTools.view(o).manager, managerId);
  assert.equal(runner.companyTools.view(o).staging, true);

  await desk.resume(o);

  assert.equal(revokedMidGoal, true);
  assert.equal(prompts.length, 6);
  assert.equal(replies.length, 0);

  const projects = desk.list(o);
  assert.equal(projects.length, 2);
  assert.ok(projects.every((p) => p.state === "Ready"));

  const finalGoal = desk.ongoingGoals.get(o);
  assert.equal(finalGoal?.record.status, "Completed");
  assert.equal(finalGoal?.record.chainDepth, 1);

  // Revocation persisted through the automatic nextGoal follow-up.
  const crm = runner.companyTools.view(o);
  assert.equal(crm.manager, null);
  assert.equal(crm.staging, false);
  assert.equal(crm.leads.length, 0);
  assert.equal(
    runner.companyTools.available(o, managerId)?.localCrm,
    "permission required",
  );
  assert.match(prompts[3], /"localCrm":"permission required"/);
});
