import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import {
  RecurringOperations,
  type RecurringInterval,
} from "../../../server/operations/recurringOperations.ts";
import {
  formatInternalAppTitle,
  listInternalApps,
} from "../../../server/projects/internalApps.ts";
import { CompanyArtifacts } from "../../../server/projects/artifacts.ts";
import { ArtifactVerifications } from "../../../server/projects/artifactVerifier.ts";

function createFixture() {
  const lab = new Lab(":memory:");
  const runner = new Runner(lab);
  const conversations = new Conversations(runner);
  const people = conversations.people("studio");
  const manager = people.find((e) => e.role === "Manager")!;
  const researcher = people.find((e) => e.role === "Researcher")!;

  // Assign a department in `reporting` to verify department resolution
  lab.db
    .prepare(
      "INSERT OR REPLACE INTO reporting(office,id,department,lead) VALUES(?,?,?,?)",
    )
    .run("studio", researcher.id, "Growth Research", manager.id);

  const launched: {
    office: string;
    operationId: string;
    assignee: string;
    goal: string;
    success: string;
    projectId: string;
  }[] = [];

  const activeProjects = new Set<string>();
  let seq = 0;

  const ops = new RecurringOperations(runner, {
    launchProject: ({ office, operation, goal, success }) => {
      const projectId = `proj-rec-${++seq}`;
      launched.push({
        office,
        operationId: operation.id,
        assignee: operation.assignee,
        goal,
        success,
        projectId,
      });
      activeProjects.add(projectId);
      return projectId;
    },
    isProjectActive: (_office, projectId) => activeProjects.has(projectId),
  });

  return {
    lab,
    runner,
    conversations,
    manager,
    researcher,
    ops,
    launched,
    activeProjects,
  };
}

test("create, pause, resume, remove, assignee resolution, and upsertFromCeo deduplication", (t) => {
  const { lab, ops, manager, researcher } = createFixture();
  t.after(() => lab.db.close());

  const t0 = 1_700_000_000_000;

  // Create by exact case-insensitive employee name & infer kind/maxOutreach
  const created = ops.create(
    "studio",
    {
      title: "30-min Lead Research & Outreach",
      assignee: researcher.name.toUpperCase(),
      intervalMinutes: 30,
      prompt:
        "Find two B2B software leads that match our agency services and draft personalized outreach emails.",
    },
    "Owner",
    t0,
  );

  assert.equal(created.assignee, researcher.id);
  assert.equal(created.assigneeName, researcher.name);
  assert.equal(created.department, "Growth Research");
  assert.equal(created.createdByName, "Owner");
  assert.equal(created.kind, "lead_outreach");
  assert.equal(created.maxOutreach, 2);
  assert.equal(created.autoSend, false);
  assert.equal(created.status, "active");
  assert.equal(created.nextDue, t0 + 30 * 60_000);
  assert.equal(created.lastStatus, "idle");

  // Pause & resume with stale nextDue -> bumps nextDue to at least now + 60s and resets failures
  const paused = ops.setStatus("studio", created.id, "paused", t0 + 5_000);
  assert.equal(paused.status, "paused");

  const staleNow = t0 + 120 * 60_000;
  const resumed = ops.setStatus("studio", created.id, "active", staleNow);
  assert.equal(resumed.status, "active");
  assert.equal(resumed.consecutiveFailures, 0);
  assert.equal(resumed.nextDue, staleNow + 60_000);

  // Resume when nextDue is already far in the future keeps future nextDue
  const futureOp = ops.create(
    "studio",
    {
      title: "Hourly research pulse",
      assignee: created.assignee,
      intervalMinutes: 60,
      kind: "research",
      prompt: "Monitor industry updates and note verified changes for the team.",
    },
    manager.id,
    t0,
  );
  ops.setStatus("studio", futureOp.id, "paused", t0 + 1_000);
  const resumedSoon = ops.setStatus("studio", futureOp.id, "active", t0 + 2_000);
  assert.equal(resumedSoon.nextDue, t0 + 60 * 60_000);
  ops.remove("studio", futureOp.id);

  // upsertFromCeo deduplicates by normalized lowercase title and falls back to active Researcher on specialty label
  const upserted = ops.upsertFromCeo(
    "studio",
    manager.id,
    [
      {
        title: "  30-min   lead research & outreach ",
        assignee: "Growth Specialist",
        intervalMinutes: 60,
        maxOutreach: 3,
        prompt:
          "Updated CEO brief: source three qualified agency leads and prepare personalized outreach drafts.",
      },
      {
        title: "Daily Market Digest",
        assignee: researcher.id,
        intervalMinutes: 1440,
        kind: "research",
        prompt:
          "Compile a concise daily market summary covering key competitor product announcements.",
      },
    ],
    staleNow + 10_000,
  );

  assert.equal(upserted.length, 2);
  assert.equal(upserted[0].id, created.id);
  assert.equal(upserted[0].intervalMinutes, 60);
  assert.equal(upserted[0].maxOutreach, 3);
  assert.equal(upserted[0].assignee, researcher.id);

  // New op from upsertFromCeo starts with nextDue = now so it can run promptly
  assert.equal(upserted[1].title, "Daily Market Digest");
  assert.equal(upserted[1].kind, "research");
  assert.equal(upserted[1].maxOutreach, 0);
  assert.equal(upserted[1].nextDue, staleNow + 10_000);
  assert.equal(upserted[1].createdByName, manager.name);

  assert.equal(ops.view("studio").length, 2);
  assert.equal(ops.view("cloud").length, 0);

  // contextLines formatting
  const lines = ops.contextLines("studio");
  assert.equal(lines.length, 2);
  assert.ok(lines.some((l) => l.includes("every 60 min") && l.includes(researcher.name)));

  // Cap at 12 active operations per office
  const many = Array.from({ length: 15 }, (_, i) => ({
    title: `Scheduled Op #${i + 1}`,
    assignee: researcher.id,
    intervalMinutes: 240 as RecurringInterval,
    kind: "general" as const,
    prompt: `Perform scheduled operational check number ${i + 1} across company deliverables.`,
  }));
  ops.upsertFromCeo("studio", manager.id, many, staleNow + 20_000);
  assert.equal(
    ops.view("studio").filter((o) => o.status === "active").length,
    12,
  );

  // Remove deletes operation cleanly
  assert.equal(ops.remove("studio", created.id), true);
  assert.equal(ops.remove("studio", created.id), false);
  assert.equal(
    ops.view("studio").some((o) => o.id === created.id),
    false,
  );
});

test("interval validation and secret screening rejection", (t) => {
  const { lab, ops, researcher } = createFixture();
  t.after(() => lab.db.close());

  // All allowed intervals succeed
  const validIntervals: RecurringInterval[] = [5, 15, 30, 60, 240, 1440];
  for (const intervalMinutes of validIntervals) {
    const op = ops.create("studio", {
      title: `Valid ${intervalMinutes}m Ops`,
      assignee: researcher.id,
      intervalMinutes,
      prompt: `Run a safe recurring check every ${intervalMinutes} minutes for the team.`,
    });
    assert.equal(op.intervalMinutes, intervalMinutes);
  }

  // Invalid interval rejected
  assert.throws(() =>
    ops.create("studio", {
      title: "Bad Interval Op",
      assignee: researcher.id,
      intervalMinutes: 45 as unknown as RecurringInterval,
      prompt: "Attempt to create an operation with an unsupported cadence.",
    }),
  );

  // Title too short / prompt too short rejected
  assert.throws(() =>
    ops.create("studio", {
      title: "Hi",
      assignee: researcher.id,
      intervalMinutes: 30,
      prompt: "Valid prompt length exceeding twelve characters.",
    }),
  );
  assert.throws(() =>
    ops.create("studio", {
      title: "Valid Title",
      assignee: researcher.id,
      intervalMinutes: 30,
      prompt: "Too short",
    }),
  );

  // Secret screening rejects credentials in title or prompt
  assert.throws(
    () =>
      ops.create("studio", {
        title: "Use api_key=sk-1234567890abcdef1234",
        assignee: researcher.id,
        intervalMinutes: 30,
        prompt: "Look up prospects and prepare daily outreach drafts for review.",
      }),
    /Remove credentials/i,
  );
  assert.throws(
    () =>
      ops.create("studio", {
        title: "Prospecting Cadence",
        assignee: researcher.id,
        intervalMinutes: 30,
        prompt: "Authenticate using Bearer superSecretToken123456 and fetch leads.",
      }),
    /Remove credentials/i,
  );
});

test("restart durability and single catch-up after missed intervals", (t) => {
  const { lab, runner, researcher, ops, launched, activeProjects } = createFixture();
  t.after(() => lab.db.close());

  const t0 = 1_700_000_000_000;
  const created = ops.create(
    "studio",
    {
      title: "30-min Lead Radar",
      assignee: researcher.id,
      intervalMinutes: 30,
      prompt: "Find fresh SaaS prospects and stage outreach drafts for approval.",
    },
    "Owner",
    t0,
  );

  assert.equal(created.nextDue, t0 + 30 * 60_000);
  // Not due yet before 30 min
  assert.deepEqual(ops.tick(t0 + 29 * 60_000), []);
  assert.equal(launched.length, 0);

  // Simulate process restart: construct a brand-new RecurringOperations instance on the same DB
  const restartedLaunched: string[] = [];
  const restartedOps = new RecurringOperations(runner);
  restartedOps.setLauncher(
    () => {
      const id = `proj-restarted-${restartedLaunched.length + 1}`;
      restartedLaunched.push(id);
      activeProjects.add(id);
      return id;
    },
    (_o, id) => activeProjects.has(id),
  );

  // 3 missed 30-min intervals (95 minutes past creation) -> exactly ONE catch-up launch!
  const lateNow = t0 + 125 * 60_000;
  const officesRun = restartedOps.tick(lateNow);
  assert.deepEqual(officesRun, ["studio"]);
  assert.equal(restartedLaunched.length, 1);

  const afterCatchUp = restartedOps.view("studio")[0];
  assert.equal(afterCatchUp.runCount, 1);
  assert.equal(afterCatchUp.nextDue, lateNow + 30 * 60_000);

  // Immediate subsequent ticks produce 0 additional launches (no burst)
  activeProjects.clear();
  restartedOps.onProjectComplete("studio", restartedLaunched[0], "Done.", true, undefined, lateNow + 1_000);
  assert.deepEqual(restartedOps.tick(lateNow + 5_000), []);
  assert.equal(restartedLaunched.length, 1);
});

test("overlap prevention when previous project is active and stale-running recovery when inactive", (t) => {
  const { lab, researcher, ops, launched, activeProjects } = createFixture();
  t.after(() => lab.db.close());

  const t0 = 1_700_000_000_000;
  const created = ops.create(
    "studio",
    {
      title: "Hourly Pipeline Check",
      assignee: researcher.id,
      intervalMinutes: 60,
      prompt: "Review inbound pipeline opportunities and prepare concise qualification notes.",
    },
    "Owner",
    t0,
  );

  // First run launches cleanly
  const first = ops.runNow("studio", created.id, t0 + 1_000);
  assert.equal(first.launched, true);
  assert.ok(first.projectId);
  assert.equal(launched.length, 1);

  // While first project is still active, neither runNow nor tick can launch a duplicate
  const overlapManual = ops.runNow("studio", created.id, t0 + 61 * 60_000);
  assert.equal(overlapManual.launched, false);
  assert.equal(overlapManual.projectId, first.projectId);
  assert.match(overlapManual.reason ?? "", /in progress/i);

  const overlapTick = ops.tick(t0 + 65 * 60_000);
  assert.deepEqual(overlapTick, []);
  assert.equal(launched.length, 1);

  // Simulate previous project disappearing/ending without calling onProjectComplete (stale running state)
  activeProjects.delete(first.projectId!);

  const recoveredTick = ops.tick(t0 + 70 * 60_000);
  assert.deepEqual(recoveredTick, ["studio"]);
  assert.equal(launched.length, 2);

  const view = ops.view("studio")[0];
  assert.equal(view.runCount, 2);
  assert.equal(view.recentRuns.length, 2);
  assert.equal(view.recentRuns[0].status, "running");
  assert.equal(view.recentRuns[1].status, "skipped");
  assert.ok(view.recentRuns[1].finishedAt !== null);
});

test("office hold and employee hold prevent dispatch", (t) => {
  const { lab, runner, researcher, ops, launched } = createFixture();
  t.after(() => lab.db.close());

  const t0 = 1_700_000_000_000;
  const created = ops.create(
    "studio",
    {
      title: "15-min Research Pulse",
      assignee: researcher.id,
      intervalMinutes: 15,
      prompt: "Scan recent announcements and capture structured competitor insights.",
    },
    "Owner",
    t0,
  );

  const due = t0 + 15 * 60_000;

  // Office hold blocks both tick and runNow
  runner.holds.change("studio", true, runner.holds.current("studio").revision);
  assert.deepEqual(ops.tick(due), []);
  assert.equal(ops.runNow("studio", created.id, due).launched, false);
  assert.equal(launched.length, 0);

  // Release office hold, then put employee on hold
  runner.holds.change("studio", false, runner.holds.current("studio").revision);
  const empHoldBefore = runner.holds.employee("studio", researcher.id);
  runner.holds.change(empHoldBefore.scope, true, empHoldBefore.revision);
  assert.deepEqual(ops.tick(due), []);
  assert.equal(ops.runNow("studio", created.id, due).launched, false);
  assert.equal(launched.length, 0);

  // Release employee hold -> dispatches cleanly
  const empHoldPaused = runner.holds.employee("studio", researcher.id);
  runner.holds.change(empHoldPaused.scope, false, empHoldPaused.revision);
  assert.deepEqual(ops.tick(due), ["studio"]);
  assert.equal(launched.length, 1);
});

test("onProjectComplete stages grounded CRM leads, caps drafts at maxOutreach, respects crm_suppression, deduplicates domains, and never sends silently", (t) => {
  const { lab, runner, researcher, ops, launched, activeProjects } = createFixture();
  t.after(() => lab.db.close());

  // Add a suppressed domain
  lab.db
    .prepare("INSERT INTO crm_suppression(office, domain) VALUES(?, ?)")
    .run("studio", "suppressed.io");

  const t0 = 1_700_000_000_000;
  const created = ops.create(
    "studio",
    {
      title: "30-min Lead Outreach",
      assignee: researcher.id,
      intervalMinutes: 30,
      kind: "lead_outreach",
      maxOutreach: 2,
      prompt: "Find qualified agency leads and prepare up to 2 tailored outreach drafts.",
    },
    "Owner",
    t0,
  );

  // Launch run 1 and verify buildRunGoal includes suppressed domain & JSON contract
  const run1 = ops.runNow("studio", created.id, t0 + 1_000);
  assert.equal(run1.launched, true);
  assert.match(launched[0].goal, /suppressed\.io/);
  assert.match(launched[0].goal, /outreachDrafts/);
  assert.match(launched[0].goal, /NEVER claim an email was sent externally/);

  // Deliverable mentions acme.io, northstar.co, brightpath.ai, and suppressed.io in prose,
  // while ungrounded-phantom.io ONLY appears inside the JSON block (should NOT be staged in CRM!).
  const deliverable1 = [
    "# Lead Research Run",
    "",
    "We evaluated four companies in this cycle:",
    "- Acme Labs (acme.io) is expanding its client portal and needs engineering support.",
    "- Northstar Analytics (northstar.co) is hiring for product design and web tooling.",
    "- BrightPath Systems (brightpath.ai) recently launched a new workflow suite.",
    "- Suppressed Co (suppressed.io) was noticed but must be skipped.",
    "",
    "```json",
    JSON.stringify(
      {
        leads: [
          {
            company: "Acme Labs",
            domain: "acme.io",
            stage: "Qualified",
            serviceFit: "Client portal engineering",
            next: "Review draft and confirm recipient",
          },
          {
            company: "Northstar Analytics",
            domain: "northstar.co",
            stage: "Proposal ready",
            serviceFit: "Design system sprint",
            next: "Share portfolio case study",
          },
          {
            company: "Suppressed Co",
            domain: "suppressed.io",
            stage: "Qualified",
            serviceFit: "Should be skipped",
            next: "Do not contact",
          },
          {
            company: "Ungrounded Phantom",
            domain: "ungrounded-phantom.io",
            stage: "Qualified",
            serviceFit: "Not mentioned in prose",
            next: "Should not be staged",
          },
        ],
        outreachDrafts: [
          {
            company: "Suppressed Co",
            domain: "suppressed.io",
            to: "hello@suppressed.io",
            subject: "Should be blocked by suppression",
            body: "This draft must never be stored because the domain is suppressed.",
            rationale: "Suppressed test",
          },
          {
            company: "Acme Labs",
            domain: "acme.io",
            to: "founders@acme.io",
            subject: "Client portal speed-up ideas for Acme Labs",
            body: "Hi team, we reviewed acme.io and put together two ideas for your client portal roadmap.",
            rationale: "Verified public role inbox (unverified personal contact).",
          },
          {
            company: "Acme Labs Duplicate",
            domain: "www.acme.io",
            to: "info@acme.io",
            subject: "Duplicate domain in same run",
            body: "This duplicate domain must be skipped in favor of the first draft.",
            rationale: "Duplicate check",
          },
          {
            company: "Northstar Analytics",
            domain: "northstar.co",
            to: "product@northstar.co",
            subject: "Design sprint notes for Northstar",
            body: "Hi Northstar team, sharing a quick teardown of your onboarding flow on northstar.co.",
            rationale: "Inferred role inbox — confirm before sending.",
          },
          {
            company: "BrightPath Systems",
            domain: "brightpath.ai",
            to: "hello@brightpath.ai",
            subject: "Third draft exceeds maxOutreach cap",
            body: "This third draft must be capped because maxOutreach is 2.",
            rationale: "Cap check",
          },
        ],
      },
      null,
      2,
    ),
    "```",
  ].join("\n");

  activeProjects.delete(run1.projectId!);
  ops.onProjectComplete("studio", run1.projectId!, deliverable1, true, undefined, t0 + 10_000);

  // Verify Local CRM leads: only grounded & non-suppressed leads (acme.io, northstar.co)
  const crm = runner.companyTools.view("studio", false);
  assert.equal(crm.mode, "local");
  const crmDomains = crm.leads.map((l) => l.domain).sort();
  assert.deepEqual(crmDomains, ["acme.io", "northstar.co"]);

  // Verify operation view, run counts, draft cap (2), draft status, and zero silent sends
  const afterRun1 = ops.view("studio")[0];
  assert.equal(afterRun1.lastStatus, "ok");
  assert.equal(afterRun1.consecutiveFailures, 0);
  assert.equal(
    afterRun1.lastSummary,
    "Staged 2 leads in Local CRM · 2 outreach drafts ready for approval",
  );
  assert.equal(afterRun1.recentRuns[0].leadsStaged, 2);
  assert.equal(afterRun1.recentRuns[0].draftsStaged, 2);
  assert.equal(afterRun1.recentRuns[0].emailsSent, 0);
  assert.equal(afterRun1.drafts.length, 2);
  assert.deepEqual(
    afterRun1.drafts.map((d) => d.domain).sort(),
    ["acme.io", "northstar.co"],
  );
  assert.ok(afterRun1.drafts.every((d) => d.status === "draft"));

  // Run 2: verify buildRunGoal now lists acme.io and northstar.co in dedupe context,
  // and re-submitting acme.io does NOT duplicate the draft!
  const run2 = ops.runNow("studio", created.id, t0 + 31 * 60_000);
  assert.equal(run2.launched, true);
  assert.match(launched[1].goal, /acme\.io/);
  assert.match(launched[1].goal, /northstar\.co/);

  const deliverable2 = [
    "We revisited acme.io and also found brightpath.ai.",
    "```json",
    JSON.stringify({
      leads: [
        { company: "Acme Labs", domain: "acme.io", stage: "Qualified", next: "Follow up" },
        { company: "BrightPath", domain: "brightpath.ai", stage: "Qualified", next: "Send deck" },
      ],
      outreachDrafts: [
        {
          company: "Acme Labs",
          domain: "acme.io",
          to: "founders@acme.io",
          subject: "Duplicate across runs",
          body: "Should be deduplicated against existing non-dismissed draft.",
        },
        {
          company: "BrightPath",
          domain: "brightpath.ai",
          to: "hello@brightpath.ai",
          subject: "Workflow ideas for BrightPath",
          body: "Hi team, we reviewed brightpath.ai and prepared a quick workflow prototype.",
        },
      ],
    }),
    "```",
  ].join("\n");

  activeProjects.delete(run2.projectId!);
  ops.onProjectComplete("studio", run2.projectId!, deliverable2, true, undefined, t0 + 32 * 60_000);

  const afterRun2 = ops.view("studio")[0];
  assert.equal(afterRun2.recentRuns[0].leadsStaged, 1);
  assert.equal(afterRun2.recentRuns[0].draftsStaged, 1);
  assert.equal(afterRun2.recentRuns[0].emailsSent, 0);
  assert.equal(afterRun2.drafts.length, 3);

  // Dismissing a draft hides it from view()
  const acmeDraft = afterRun2.drafts.find((d) => d.domain === "acme.io")!;
  assert.equal(ops.dismissDraft("studio", acmeDraft.id), true);
  assert.equal(
    ops.view("studio")[0].drafts.some((d) => d.id === acmeDraft.id),
    false,
  );
});

test("3 consecutive failures automatically pause the operation cleanly", (t) => {
  const { lab, researcher, ops, activeProjects } = createFixture();
  t.after(() => lab.db.close());

  const t0 = 1_700_000_000_000;
  const created = ops.create(
    "studio",
    {
      title: "Flaky External Research",
      assignee: researcher.id,
      intervalMinutes: 30,
      kind: "research",
      prompt: "Check competitor pricing changes and summarize notable adjustments.",
    },
    "Owner",
    t0,
  );

  for (let attempt = 1; attempt <= 3; attempt++) {
    const now = t0 + attempt * 30 * 60_000;
    const launch = ops.runNow("studio", created.id, now);
    assert.equal(launch.launched, true);
    activeProjects.delete(launch.projectId!);
    ops.onProjectComplete(
      "studio",
      launch.projectId!,
      "",
      false,
      `Failure #${attempt}`,
      now + 1_000,
    );

    const state = ops.view("studio")[0];
    assert.equal(state.consecutiveFailures, attempt);
    assert.equal(state.lastStatus, "error");
    if (attempt < 3) {
      assert.equal(state.status, "active");
      assert.equal(state.lastSummary, `Failure #${attempt}`);
    } else {
      assert.equal(state.status, "paused");
      assert.equal(
        state.lastSummary,
        "Paused automatically after 3 consecutive failures. Review and resume when ready.",
      );
    }
  }

  // Subsequent ticks do NOT run the auto-paused operation
  assert.deepEqual(ops.tick(t0 + 300 * 60_000), []);

  // Resuming resets consecutiveFailures to 0
  const resumed = ops.setStatus("studio", created.id, "active", t0 + 301 * 60_000);
  assert.equal(resumed.status, "active");
  assert.equal(resumed.consecutiveFailures, 0);
});

test("formatInternalAppTitle and listInternalApps extract HTML <title> when path falls back to Web App", (t) => {
  const { lab, runner, researcher } = createFixture();
  t.after(() => lab.db.close());

  assert.equal(
    formatInternalAppTitle(
      "index.html",
      "<!doctype html><html><head><title>Client Scoping &amp; ROI Calculator</title></head><body></body></html>",
    ),
    "Client Scoping & ROI Calculator",
  );

  // Truncates long titles cleanly to <= 48 chars and strips tags/whitespace
  const longTitle = formatInternalAppTitle(
    "index.html",
    "<title>  <span>Ultra   Long</span>   Enterprise Operations &amp; Automation Workbench Suite  </title>",
  );
  assert.ok(longTitle.length <= 48);
  assert.equal(longTitle.startsWith("Ultra Long Enterprise Operations & Automation"), true);

  // Folder-based titles remain unchanged even if htmlContent is provided
  assert.equal(
    formatInternalAppTitle(
      "client-portal/index.html",
      "<title>Should Be Ignored</title>",
    ),
    "Client Portal",
  );

  // listInternalApps reads root index.html content to replace generic "Web App"
  const artifacts = new CompanyArtifacts(lab.db);
  const verifications = new ArtifactVerifications(lab.db);
  artifacts.saveOne("studio", {
    path: "index.html",
    kind: "design",
    department: "Software Delivery",
    author: researcher.name,
    projectId: "proj-root-app",
    summary: "Interactive scoping calculator",
    content:
      '<!doctype html><html lang="en"><head><title>Client Scoping &amp; ROI Calculator</title></head><body><main>App</main></body></html>',
    createdAt: 5_000,
  });

  const apps = listInternalApps("studio", artifacts, verifications, runner.companyTools);
  assert.equal(apps.length, 1);
  assert.equal(apps[0].entry, "index.html");
  assert.equal(apps[0].title, "Client Scoping & ROI Calculator");
});

test("outreachDrafts infers domain from sourceUrl, business email, or matching lead company when domain is omitted", (t) => {
  const { lab, researcher, ops, activeProjects } = createFixture();
  t.after(() => lab.db.close());

  const t0 = 1_700_000_000_000;
  const created = ops.create(
    "studio",
    {
      title: "Domain inference check",
      assignee: researcher.id,
      intervalMinutes: 30,
      kind: "lead_outreach",
      maxOutreach: 3,
      prompt: "Find qualified leads and draft personalized outreach emails.",
    },
    "Owner",
    t0,
  );

  const launch = ops.runNow("studio", created.id, t0 + 1_000);
  assert.equal(launch.launched, true);
  activeProjects.delete(launch.projectId!);

  const deliverable = [
    "Found prospects: https://primelinedist.com/ and https://www.specingredients.com/contact and https://cobaltworks.example/",
    "```json",
    JSON.stringify({
      leads: [
        { company: "Prime Line", domain: "primelinedist.com", stage: "Qualified" },
        { company: "Spec Ingredients", domain: "specingredients.com", stage: "Qualified" },
        { company: "Cobalt Works", domain: "cobaltworks.example", stage: "Qualified" },
      ],
      outreachDrafts: [
        {
          company: "Prime Line",
          to: "info@primelinedist.com",
          subject: "Workflow support for Prime Line",
          body: "Hello Prime Line team, would a brief call help?",
          sourceUrl: "https://primelinedist.com/",
        },
        {
          company: "Spec Ingredients",
          to: "linda@specingredients.com",
          subject: "Workflow support for Spec Ingredients",
          body: "Hello Linda, happy to share ideas.",
        },
        {
          company: "Cobalt Works",
          to: "founder@gmail.com",
          subject: "Web app support for Cobalt Works",
          body: "Hello Cobalt Works team, happy to chat.",
        },
      ],
    }),
    "```",
  ].join("\n");

  ops.onProjectComplete("studio", launch.projectId!, deliverable, true, undefined, t0 + 2_000);

  const after = ops.view("studio")[0];
  assert.equal(after.recentRuns[0].draftsStaged, 3);
  const domains = after.drafts.map((d) => d.domain).sort();
  assert.deepEqual(domains, ["cobaltworks.example", "primelinedist.com", "specingredients.com"]);

  const lines = ops.contextLines("studio");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /Recent completed cycles:/);
  assert.match(lines[0], /Latest staged drafts:/);
  assert.match(lines[0], /primelinedist\.com/);
  assert.match(lines[0], /info@primelinedist\.com/);
});
