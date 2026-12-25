import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Setup } from "../../../server/workspace/setup.ts";
import { listInternalApps } from "../../../server/projects/internalApps.ts";
import type { Office } from "../../../src/contracts.ts";
import type { Invoke } from "../../../server/runtime/cli.ts";

test("fresh company autonomously establishes heartbeat, verified multi-file app, Local CRM, recurring workflow >30 domains, memory, graph, and survives restart", async (t) => {
  const lab = new Lab(":memory:", false);
  t.after(() => lab.db.close());

  const invoke: Invoke = async (_engine, prompt) => {
    // 1. Recurring outreach run by Leo
    if (prompt.includes("Recurring Operation:") && prompt.includes("Do the current task.")) {
      return {
        status: "ok",
        tokens: 280,
        text: [
          "Found two real prospective customers: https://harborlogistics.example/ and https://redwoodmfg.example/contact.",
          "",
          "```json",
          JSON.stringify({
            leads: [
              {
                company: "Harbor Logistics",
                domain: "harborlogistics.example",
                stage: "Qualified",
                serviceFit: "Customer portal and warehouse workflow web app",
                next: "Owner review of staged outreach draft",
              },
              {
                company: "Redwood Manufacturing",
                domain: "redwoodmfg.example",
                stage: "Qualified",
                serviceFit: "Custom quoting calculator and ERP automation",
                next: "Owner review of staged outreach draft",
              },
            ],
            outreachDrafts: [
              {
                company: "Harbor Logistics",
                to: "info@harborlogistics.example",
                subject: "Workflow support for Harbor Logistics",
                body: "Hello Harbor Logistics team, happy to discuss custom web workflow support.",
                sourceUrl: "https://harborlogistics.example/",
              },
              {
                company: "Redwood Manufacturing",
                to: "hello@redwoodmfg.example",
                subject: "Quoting automation for Redwood Manufacturing",
                body: "Hello Redwood team, happy to share ideas for your quoting portal.",
              },
            ],
          }),
          "```",
        ].join("\n"),
      };
    }

    // 2. Multi-file internal app deliverable by Daniel
    if (prompt.includes("Do the current task.")) {
      return {
        status: "ok",
        tokens: 340,
        text: [
          "Delivered the verified internal Client Estimator web app.",
          "",
          "```file:estimator-app/index.html",
          '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Client Estimator</title><link rel="stylesheet" href="./styles.css"></head><body><main><h1>Client Estimator</h1></main><script type="module" src="./app.js"></script></body></html>',
          "```",
          "",
          "```file:estimator-app/styles.css",
          "body { font-family: system-ui, sans-serif; margin: 0; background: #faf5ef; color: #241d17; }",
          "```",
          "",
          "```file:estimator-app/logic.mjs",
          "export function estimateTotal(hours, rate) { return Math.max(0, Number(hours) || 0) * Math.max(0, Number(rate) || 0); }",
          "```",
          "",
          "```file:estimator-app/app.js",
          'import { estimateTotal } from "./logic.mjs"; console.log(estimateTotal(10, 150));',
          "```",
          "",
          "```file:estimator-app/logic.test.mjs",
          'import assert from "node:assert/strict"; import { estimateTotal } from "./logic.mjs"; assert.equal(estimateTotal(10, 150), 1500);',
          "```",
        ].join("\n"),
      };
    }

    // 3. CEO / Reviewer approval
    return {
      status: "ok",
      tokens: 80,
      text: JSON.stringify({
        action: "finish",
        reason: "Verified deliverable meets quality criteria.",
      }),
    };
  };

  const runner = new Runner(lab, invoke);
  const setup = new Setup(runner);
  await setup.act("owner", { name: "Founder", password: "fresh-company-password-2026" });

  const created = await setup.act("team", {
    company: "Northstar Digital",
    manager: "Astrid",
    goal: "Operate a full-service software and growth agency autonomously",
    staff: [
      { name: "Daniel Okafor", specialty: "Web application engineering" },
      { name: "Leo Martinez", specialty: "Lead research" },
    ],
    limit: 3,
    disableLimits: true,
    remember: true,
    hiring: true,
  });
  assert("id" in created && created.id);
  const office = created.id as Office;

  const desk = new OfficeService(new Conversations(runner));
  const people = desk.c.people(office);
  const ceo = people.find((p) => p.role === "Manager")!;
  const engineer = people.find((p) => p.name === "Daniel Okafor")!;
  const researcher = people.find((p) => p.name === "Leo Martinez")!;

  // 1. Verify effortless local defaults: limits off + automatic 5-min CEO heartbeat
  assert.equal(desk.view(office).limitsOff, true);
  assert.equal(desk.checks.list(office)[ceo.id]?.minutes, 5);

  // 2. Build a real multi-file internal app and verify artifacts + verification + memory + Work Graph
  const appProjectId = randomUUID();
  desk.start(office, {
    id: appProjectId,
    goal: "Build an internal Client Estimator web app with automated tests",
    success: "Verified multi-file HTML/CSS/JS app with passing tests",
    employee: engineer.id,
    due: "",
    limit: 12,
    recall: true,
    origin: { person: ceo.id },
  });
  const pApp = desk.list(office).find((x) => x.id === appProjectId)!;
  pApp.tickets[0].assignedBy = ceo.id;
  desk.save(office, pApp);

  for (let step = 0; step < 6; step++) {
    const cur = desk.list(office).find((x) => x.id === appProjectId)!;
    if (cur.state === "Ready") break;
    await desk.advance(office, cur);
  }
  const finishedApp = desk.list(office).find((x) => x.id === appProjectId)!;
  assert.equal(finishedApp.state, "Ready");
  assert.equal(finishedApp.tickets[0].accepted, true);

  const internalApps = listInternalApps(
    office,
    desk.artifacts,
    desk.verifications,
    runner.companyTools,
  );
  const estimator = internalApps.find((a) => a.entry === "estimator-app/index.html");
  assert.ok(estimator, "Built multi-file internal app should appear in Apps registry");
  assert.equal(estimator.fileCount, 5);
  assert.equal(estimator.status, "verified");

  // 3. CEO creates 30-min recurring outreach workflow and runs it live through completion
  const [op] = desk.recurringOperations.upsertFromCeo(office, ceo.id, [
    {
      title: "Research and stage qualified client prospects",
      assignee: researcher.id,
      intervalMinutes: 30,
      kind: "lead_outreach",
      maxOutreach: 2,
      prompt: "Find two net-new software agency prospects and stage personalized outreach drafts.",
    },
  ]);
  assert.equal(op.intervalMinutes, 30);

  // Seed 35 existing domains in Local CRM (in realistic batches of 5) to verify >30-domain exclusion list scaling
  runner.companyTools.grantLocalCrm(office, ceo.id, true);
  for (let start = 0; start < 35; start += 5) {
    const access = runner.companyTools.available(office, ceo.id)!;
    const batch = Array.from({ length: 5 }, (_, offset) => {
      const code = String(start + offset + 1).padStart(2, "0");
      return {
        company: `Seeded Co ${code}`,
        domain: `z-seeded-${code}.example`,
        stage: "Research" as const,
        next: "Review",
      };
    });
    runner.companyTools.apply(
      office,
      ceo.id,
      access.version,
      "",
      { createCrm: true, leads: batch },
      [],
      `seed-proj-${start}`,
      batch.map((l) => `https://${l.domain}/`).join(" "),
    );
  }

  const goalWith35 = desk.recurringOperations.buildRunGoal(office, {
    id: op.id,
    title: op.title,
    prompt: op.prompt,
    kind: op.kind,
    maxOutreach: op.maxOutreach,
    intervalMinutes: op.intervalMinutes,
  });
  assert.ok(
    goalWith35.includes("z-seeded-35.example"),
    "Exclusion prompt must include domains beyond the first 30",
  );

  const launch = desk.recurringOperations.runNow(office, op.id);
  assert.equal(launch.launched, true);
  assert.ok(launch.projectId);

  for (let step = 0; step < 6; step++) {
    const cur = desk.list(office).find((x) => x.id === launch.projectId)!;
    if (cur.state === "Ready") break;
    await desk.advance(office, cur);
  }

  const afterOp = desk.recurringOperations.view(office)[0];
  assert.equal(afterOp.runCount, 1);
  assert.equal(afterOp.consecutiveFailures, 0);
  assert.equal(afterOp.lastStatus, "ok");
  assert.equal(afterOp.recentRuns[0].leadsStaged, 2);
  assert.equal(afterOp.recentRuns[0].draftsStaged, 2);
  assert.deepEqual(
    afterOp.drafts.map((d) => d.domain).sort(),
    ["harborlogistics.example", "redwoodmfg.example"],
  );
  assert.equal(runner.companyTools.view(office, false).leads.length, 37);

  // 4. Verify Company Memory & Work Graph populated automatically
  const memCount = Number(
    (
      runner.db
        .prepare("SELECT COUNT(*) AS n FROM knowledge WHERE office=?")
        .get(office) as { n: number }
    ).n,
  );
  const graphNodeCount = Number(
    (
      runner.db
        .prepare("SELECT COUNT(*) AS n FROM company_graph_nodes WHERE office=?")
        .get(office) as { n: number }
    ).n,
  );
  assert.ok(memCount >= 1, "Company Memory should record learned deliverables");
  assert.ok(graphNodeCount >= 1, "Work Graph should persist nodes for completed deliverables");

  // 5. Simulate server restart (fresh Runner + OfficeService on the same SQLite DB)
  const restartedDesk = new OfficeService(new Conversations(new Runner(lab, invoke)));
  assert.equal(restartedDesk.checks.list(office)[ceo.id]?.minutes, 5);
  assert.equal(restartedDesk.recurringOperations.view(office)[0].runCount, 1);
  assert.equal(restartedDesk.recurringOperations.view(office)[0].drafts.length, 2);
  assert.equal(
    listInternalApps(
      office,
      restartedDesk.artifacts,
      restartedDesk.verifications,
      restartedDesk.c.r.companyTools,
    ).some((a) => a.entry === "estimator-app/index.html" && a.status === "verified"),
    true,
  );
});
