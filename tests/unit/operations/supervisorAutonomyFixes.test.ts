import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { extractDeliverableLeads } from "../../../server/team/supervisor.ts";
import type { Office } from "../../../src/contracts.ts";

const o: Office = "studio";

function disableLimits(runner: Runner, office: Office = o) {
  const cap = runner.capacity(office);
  if (cap.enforced) runner.setEnforcement(office, false, cap.version, true);
}

test("1. specialist fenced JSON leads auto-stage into Local CRM on plain CEO finish when staging is enabled, and prompts include CRM + ES module guidance", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const prompts: string[] = [];

  const replies: string[] = [
    // 1. Planning: CEO assigns Maya Chen without manually creating Local CRM yet
    JSON.stringify({
      action: "assign",
      employee: "Maya Chen",
      task: "Research qualified SMB accounts and stage them for Local CRM",
      criteria: "List verified companies, domains, service fit, and next actions.",
      reason: "Maya owns Growth prospect research.",
    }),
    // 2. Assigned draft: specialist grounds two real domains in prose, includes a malformed JSON block (must not throw) + a valid leads JSON block with one ungrounded domain (must be filtered out)
    [
      "## Qualified SMB Prospect Shortlist",
      "1. **Acme Software LLC** (`acmesoftware.example`) — Strong fit for Web/SEO modernization.",
      "2. **Bright Clinic Health** (`brightclinic.example`) — Regional clinic needing Patient Portal UX overhaul.",
      "",
      "```json",
      "{ this is malformed json and must never crash acceptance",
      "```",
      "",
      "```json",
      JSON.stringify(
        {
          leads: [
            {
              company: "Acme Software LLC",
              domain: "https://www.acmesoftware.example/about",
              stage: "Qualified",
              serviceFit: "Web/SEO",
              next: "Prepare tailored discovery brief",
            },
            {
              company: "Bright Clinic Health",
              domain: "brightclinic.example",
              stage: "Proposal ready",
              serviceFit: "Patient Portal",
              next: "Verify public contact channel",
            },
            {
              company: "Ghost Corp",
              domain: "unmentioned-hallucination.example",
              stage: "Qualified",
              serviceFit: "SEO",
              next: "Must not stage because domain is ungrounded in deliverable prose",
            },
          ],
        },
        null,
        2,
      ),
      "```",
      "",
      "Gap: No outbound messages sent; verify public role inboxes before any outreach.",
    ].join("\n"),
    // 3. CEO Review: plain finish WITHOUT manually echoing tools.leads
    JSON.stringify({
      action: "finish",
      reason: "Looks great",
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

  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: "Research SMB prospects and stage grounded leads into the Local CRM",
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    localCrm: true,
    confirm: true,
  });

  assert.equal(runner.companyTools.view(o).staging, true);
  assert.equal(runner.companyTools.view(o).mode, "none");

  await desk.resume(o);

  const [project] = desk.list(o);
  assert.equal(project.state, "Ready", project.reason);
  assert.equal(desk.ongoingGoals.get(o)?.record.status, "Completed");
  assert.equal(prompts.length, 3);
  assert.equal(replies.length, 0);

  // Verify Planning & Assigned prompts include ES module testing guidance (and preserve ```file:src/app.ts).
  assert.match(prompts[0], /shared ES module \(e\.g\., calculator\.mjs/);
  assert.match(prompts[1], /```file:src\/app\.ts/);
  assert.match(
    prompts[1],
    /shared ES module \(e\.g\., calculator\.mjs with export function \.\.\.\) imported via standard ES import by both <script type="module" src="\.\/app\.js"> and \*\.test\.mjs using node:test and node:assert\/strict \(never use require, module\.exports, or globalThis\)\./,
  );

  // Verify Assigned prompt includes Local CRM fenced JSON staging guidance.
  assert.match(
    prompts[1],
    /When your task involves staging leads or prospects in the Local CRM, include a fenced ```json block/,
  );

  // Verify host auto-created Local CRM and staged ONLY the 2 grounded leads.
  const crm = runner.companyTools.view(o);
  assert.equal(crm.mode, "local");
  assert.equal(crm.leads.length, 2);

  const acme = crm.leads.find((l) => l.domain === "acmesoftware.example");
  assert.ok(acme, "Expected acmesoftware.example to be auto-staged");
  assert.equal(acme.company, "Acme Software LLC");
  assert.equal(acme.stage, "Qualified");
  assert.equal(acme.serviceFit, "Web/SEO");
  assert.equal(acme.next, "Prepare tailored discovery brief");

  const clinic = crm.leads.find((l) => l.domain === "brightclinic.example");
  assert.ok(clinic, "Expected brightclinic.example to be auto-staged");
  assert.equal(clinic.company, "Bright Clinic Health");
  assert.equal(clinic.stage, "Proposal ready");
  assert.equal(clinic.serviceFit, "Patient Portal");
  assert.equal(clinic.next, "Verify public contact channel");

  assert.equal(
    crm.leads.some((l) => l.domain === "unmentioned-hallucination.example"),
    false,
    "Ungrounded domain must not be auto-staged",
  );
});

test("2. when companyTools.staging is disabled (false), fenced leads in a deliverable are NOT auto-staged", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const prompts: string[] = [];

  const replies: string[] = [
    JSON.stringify({
      action: "assign",
      employee: "Maya Chen",
      task: "Draft internal prospect research notes",
      criteria: "List candidate companies and open gaps.",
      reason: "Maya owns Growth research.",
    }),
    [
      "## Candidate Accounts",
      "1. **Acme Software LLC** (`acmesoftware.example`) — Strong fit.",
      "```json",
      JSON.stringify({
        leads: [
          {
            company: "Acme Software LLC",
            domain: "acmesoftware.example",
            stage: "Qualified",
            serviceFit: "Web/SEO",
            next: "Must not auto-stage when staging is disabled",
          },
        ],
      }),
      "```",
      "Gap: Local CRM staging is disabled by owner.",
    ].join("\n"),
    JSON.stringify({
      action: "finish",
      reason: "Looks great",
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

  // Even when the manager is allowed to create a Local CRM, staging remains explicitly false.
  runner.companyTools.act(o, {
    op: "allow",
    manager: managerId,
    version: runner.companyTools.view(o).version,
  });
  assert.equal(runner.companyTools.view(o).staging, false);

  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: "Draft internal prospect research notes without CRM staging",
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    confirm: true,
  });

  assert.equal(runner.companyTools.view(o).staging, false);

  await desk.resume(o);

  const [project] = desk.list(o);
  assert.equal(project.state, "Ready", project.reason);
  assert.equal(prompts.length, 3);
  assert.equal(replies.length, 0);

  const crm = runner.companyTools.view(o);
  assert.equal(crm.staging, false);
  assert.equal(crm.mode, "none");
  assert.equal(crm.leads.length, 0, "Fenced leads must not auto-stage when staging is disabled");
});

test("3. outer catch block preserves active state on host pause/abort errors and retries unexpected transient errors before blocking", async (t) => {
  // Part A: AbortError and host pause leave project active (never permanently blocked to Needs input) and resume cleanly after restart.
  {
    const lab = new Lab(":memory:");
    t.after(() => lab.db.close());
    const replies: string[] = [
      JSON.stringify({
        action: "assign",
        employee: "Maya Chen",
        task: "Draft restart-resilient status summary",
        criteria: "Include milestones and gaps.",
        reason: "Maya owns status updates.",
      }),
      "## Status Summary\nAll systems healthy. Gap: staging check pending.",
      JSON.stringify({
        action: "finish",
        reason: "Summary complete.",
      }),
    ];

    const runner = new Runner(
      lab,
      async () => {
        const next = replies.shift();
        assert.ok(next !== undefined, "Unexpected extra runner call");
        return { status: "ok", tokens: 5, text: next };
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
      goal: "Write a restart-resilient internal status summary",
      assignmentCount: 1,
      managerContinuation: true,
      managerRuns: true,
      confirm: true,
    });

    const origInfer = desk.c.infer.bind(desk.c);

    // 1) AbortError during shutdown leaves project active in Planning
    desk.c.infer = async () => {
      const err = new Error("Operation aborted due to server shutdown");
      err.name = "AbortError";
      throw err;
    };
    await desk.advance(o, desk.list(o)[0]);

    let [project] = desk.list(o);
    assert.equal(project.state, "Planning", "AbortError must not block project to Needs input");
    assert.equal(project.reason, undefined);
    assert.ok(
      project.log.some(
        (e) =>
          e.kind === "settings" &&
          e.text === "Step interrupted during host pause/restart; will resume automatically.",
      ),
      "Expected restart-safe settings log note",
    );

    // 2) Generic error while researchPaused() is true also leaves project active
    desk.researchPaused = () => true;
    desk.c.infer = async () => {
      throw new Error("Connection closed");
    };
    await desk.advance(o, desk.list(o)[0]);

    [project] = desk.list(o);
    assert.equal(project.state, "Planning", "Host pause must not block project to Needs input");
    assert.equal(project.reason, undefined);

    // 3) After host restarts/unpauses, the project resumes cleanly and finishes
    desk.researchPaused = () => false;
    desk.c.infer = origInfer;
    await desk.resume(o);

    [project] = desk.list(o);
    assert.equal(project.state, "Ready", project.reason);
    assert.equal(replies.length, 0);
  }

  // Part B: Unexpected transient error retries automatically up to 3 times before falling back to Needs input.
  {
    const lab = new Lab(":memory:");
    t.after(() => lab.db.close());
    const replies: string[] = [
      JSON.stringify({
        action: "assign",
        employee: "Maya Chen",
        task: "Draft internal recovery check",
        criteria: "Include gaps.",
        reason: "Maya owns recovery docs.",
      }),
      "## Recovery Check\nRecovered cleanly. Gap: none.",
      JSON.stringify({
        action: "finish",
        reason: "Recovery check verified.",
      }),
    ];
    const runner = new Runner(
      lab,
      async () => {
        const next = replies.shift();
        assert.ok(next !== undefined, "Unexpected extra runner call");
        return { status: "ok", tokens: 5, text: next };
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
      goal: "Verify transient catch-block retry recovery",
      assignmentCount: 1,
      managerContinuation: true,
      managerRuns: true,
      confirm: true,
    });

    const origInfer = desk.c.infer.bind(desk.c);
    let injectedFailures = 0;
    desk.c.infer = async (...args) => {
      if (injectedFailures < 1) {
        injectedFailures++;
        throw new Error("ECONNRESET: temporary socket hang up");
      }
      return origInfer(...args);
    };

    await desk.resume(o);

    const [project] = desk.list(o);
    assert.equal(project.state, "Ready", project.reason);
    assert.equal(project.stepRecovery, undefined);
    assert.ok(
      project.log.some(
        (e) =>
          e.kind === "settings" &&
          e.text.includes("Retrying step automatically after unexpected error (attempt 1 of 3)"),
      ),
      "Expected automatic retry log entry on unexpected transient error",
    );
  }

  // Part C: Exhausting 3 consecutive unexpected errors in the outer catch block falls back cleanly to Needs input.
  {
    const lab = new Lab(":memory:");
    t.after(() => lab.db.close());
    const runner = new Runner(
      lab,
      async () => ({ status: "ok", tokens: 5, text: "{}" }),
      20,
      480000,
    );
    disableLimits(runner);
    const desk = new OfficeService(new Conversations(runner));
    desk.retryBackoffMs = 0;

    desk.ongoingGoals.act(desk, o, {
      op: "start",
      id: randomUUID(),
      goal: "Verify outer catch block stops after 3 failed retries",
      assignmentCount: 1,
      managerContinuation: true,
      managerRuns: true,
      confirm: true,
    });

    let throwCount = 0;
    desk.c.infer = async () => {
      throwCount++;
      throw new Error("Persistent unexpected error #" + throwCount);
    };

    await desk.resume(o);

    const [project] = desk.list(o);
    assert.equal(project.state, "Needs input");
    assert.equal(
      project.reason,
      "Could not confirm this step. Check the assignee and response before resuming.",
    );
    assert.equal(throwCount, 4);
    assert.equal(project.stepRecovery?.attempts, 3);
  }
});

test("4. extractDeliverableLeads safely parses fenced JSON leads, normalizes fields, dedupes domains, and ignores malformed blocks", () => {
  const sample = [
    "```json",
    "{ invalid json",
    "```",
    "```json",
    JSON.stringify({
      leads: [
        {
          company: "Alpha Co",
          domain: "https://www.Alpha.example/pricing",
          stage: "Qualified",
          serviceFit: "Web",
          next: "Review site",
        },
        {
          company: "Duplicate Alpha",
          domain: "alpha.example",
          stage: "Research",
          next: "Should be deduped",
        },
        {
          company: "Beta Co",
          domain: "beta.example",
          stage: "UnknownStage",
        },
        {
          company: "Not a domain",
          domain: "calculator.mjs",
          stage: "Research",
          next: "Skip file extension",
        },
      ],
    }),
    "```",
  ].join("\n");

  const leads = extractDeliverableLeads(sample);
  assert.deepEqual(leads, [
    {
      domain: "alpha.example",
      company: "Alpha Co",
      stage: "Qualified",
      serviceFit: "Web",
      next: "Review site",
    },
    {
      domain: "beta.example",
      company: "Beta Co",
      stage: "Research",
      next: "Verify fit and contact channel",
    },
  ]);
});
