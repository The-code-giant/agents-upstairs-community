import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import type { Invoke } from "../../../server/runtime/cli.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { hashText } from "../../../server/projects/projects.ts";
import { chart, organize } from "../../../server/team/organization.ts";
import type { Office } from "../../../src/contracts.ts";

const o: Office = "studio";

type PromptGoalArtifact = {
  path: string;
  kind: string;
  department: string;
  author: string;
  size: number;
  summary: string;
  content?: string;
  pruned?: true;
};

type PromptWorkGraph = {
  engine: "graphify" | "static";
  artifactMap: {
    path: string;
    kind: string;
    department: string;
    status: "verified" | "failed" | "unverified";
    symbols: string[];
    imports: string[];
    summary: string;
  }[];
  openDefects: { id: string; path?: string; message: string; taskId: string }[];
  relatedMemories: { id: string; title: string; via: string }[];
  crmLeads: { company: string; domain: string; stage: string }[];
  prunedFiles: number;
  savedCharsEstimate: number;
};

type PromptPayload = {
  data: {
    goal?: string;
    goalArtifacts?: PromptGoalArtifact[];
    workGraph?: PromptWorkGraph;
  };
};

function disableLimits(runner: Runner, office: Office = o) {
  const cap = runner.capacity(office);
  if (cap.enforced) runner.setEnforcement(office, false, cap.version, true);
}

function parsePrompt(prompt: string): {
  instructions: string;
  payload: PromptPayload;
} {
  const newlineIdx = prompt.indexOf("\n");
  assert.ok(
    newlineIdx > 0,
    "prompt should contain instruction line and JSON payload",
  );
  return {
    instructions: prompt.slice(0, newlineIdx),
    payload: JSON.parse(prompt.slice(newlineIdx + 1)) as PromptPayload,
  };
}

function setupDeliveryTeam(desk: OfficeService, office: Office = o) {
  const [baseSeat] = chart(desk.c, office);
  organize(
    desk.c,
    office,
    [
      {
        ...baseSeat,
        department: "Software Delivery",
        specialty: "Software Delivery",
      },
      {
        ...baseSeat,
        name: "Daniel",
        department: "Software Delivery",
        specialty: "Software Delivery",
      },
    ],
    true,
  );
}

function setupDeliveryAndGrowthTeam(desk: OfficeService, office: Office = o) {
  const [baseSeat] = chart(desk.c, office);
  organize(
    desk.c,
    office,
    [
      {
        ...baseSeat,
        department: "Software Delivery",
        specialty: "Software Delivery",
      },
      {
        ...baseSeat,
        name: "Daniel",
        department: "Software Delivery",
        specialty: "Software Delivery",
      },
      {
        ...baseSeat,
        name: "Maya",
        department: "Growth",
        specialty: "Growth & Acquisition",
      },
    ],
    true,
  );
}

function buildLargeDocsJs(): string {
  const entries = Array.from({ length: 28 }, (_, i) => {
    const idx = i + 1;
    return `  { id: "faq-${idx}", heading: "Workspace onboarding guide section ${idx}", body: "Step-by-step operating instructions for workspace onboarding chapter ${idx} covering account setup, calendar reminders, and archiving." },`;
  });
  return [
    "export const WORKSPACE_GUIDES = [",
    ...entries,
    "];",
    "export function findGuideById(id) {",
    "  return WORKSPACE_GUIDES.find((entry) => entry.id === id) || null;",
    "}",
  ].join("\n");
}

function buildLargeThemeCss(): string {
  const rules = Array.from({ length: 30 }, (_, i) => {
    const idx = i + 1;
    return `.surface-card-${idx} { display: flex; flex-direction: column; gap: 12px; padding: 16px; border: 1px solid #d4d4d8; border-radius: 10px; background: #ffffff; color: #18181b; }`;
  });
  return [":root { --brand-ink: #111827; --brand-bg: #f8fafc; }", ...rules].join(
    "\n",
  );
}

function buildLargeAnalyticsJs(): string {
  const helpers = Array.from({ length: 24 }, (_, i) => {
    const idx = i + 1;
    return `export function trackMetricBucket${idx}(events) { return events.filter((e) => e.bucket === "bucket-${idx}").length; }`;
  });
  return [
    "export const TELEMETRY_SCHEMA_VERSION = 3;",
    ...helpers,
    "export function summarizeTelemetry(events) {",
    "  return { total: events.length, schema: TELEMETRY_SCHEMA_VERSION };",
    "}",
  ].join("\n");
}

function buildMultiFileAppDraft(opts?: {
  buggyRate?: boolean;
  prospectNote?: string;
}): string {
  const rate = opts?.buggyRate ? 100 : 150;
  const docsJs = buildLargeDocsJs();
  const themeCss = buildLargeThemeCss();
  const analyticsJs = buildLargeAnalyticsJs();

  const totalChars = docsJs.length + themeCss.length + analyticsJs.length;
  assert.ok(
    totalChars > 7000,
    `Expected multi-file fixture to exceed 7,000 chars (got ${totalChars})`,
  );

  return [
    "## Billing Estimator Web App",
    opts?.prospectNote ?? "Delivered the billing estimator web app and supporting static modules.",
    "",
    "```file:index.html",
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="utf-8">',
    "  <title>Billing Estimator</title>",
    "</head>",
    "<body>",
    "  <main>",
    "    <h1>Billing Estimator</h1>",
    '    <p id="total">$0</p>',
    "  </main>",
    '  <script type="module" src="./app.js"></script>',
    "</body>",
    "</html>",
    "```",
    "",
    "```file:app.js",
    'import { estimate } from "./estimator.js";',
    "",
    "export function renderTotal(hours) {",
    "  const total = estimate(hours);",
    '  return "$" + String(total);',
    "}",
    "```",
    "",
    "```file:estimator.js",
    "export function estimate(hours) {",
    `  return hours * ${rate};`,
    "}",
    "```",
    "",
    "```file:estimator.test.mjs",
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import { estimate } from "./estimator.js";',
    "",
    'test("estimate computes $150/hour rate", () => {',
    "  assert.equal(estimate(4), 600);",
    "});",
    "```",
    "",
    "```file:docs.js",
    docsJs,
    "```",
    "",
    "```file:theme.css",
    themeCss,
    "```",
    "",
    "```file:analytics.js",
    analyticsJs,
    "```",
    "",
    "Open gap: pending host verification.",
  ].join("\n");
}

test("multi-file app QA defect triggers graph-pruned fix with 1-hop neighbor and openDefects", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());

  const GOAL_1_TEXT = "Build multi-file billing estimator web app";
  const GOAL_2_TEXT = "Fix QA defect in estimator.js hourly rate calculation";

  let goal2AssignedInstructions = "";
  let goal2AssignedArtifacts: PromptGoalArtifact[] | undefined;
  let goal2AssignedWorkGraph: PromptWorkGraph | undefined;

  const invoke: Invoke = async (_engine, prompt) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const { instructions, payload } = parsePrompt(prompt);
    const isGoal2 = payload.data.goal === GOAL_2_TEXT;

    // Planning
    if (
      instructions.includes("Use assign to select one exact employee name") &&
      !instructions.includes("Check current.output") &&
      !instructions.includes("Do the current task")
    ) {
      if (isGoal2) {
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "assign",
            employee: "Daniel",
            task: "Fix estimate() hourly rate defect in estimator.js so estimator.test.mjs passes",
            criteria:
              "Return updated estimator.js and estimator.test.mjs in fenced file blocks with passing unit tests.",
            reason: "Daniel owns Software Delivery.",
          }),
        };
      }
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "assign",
          employee: "Daniel",
          task: "Build billing estimator web app with index.html, app.js, estimator.js, tests, docs, theme, and analytics",
          criteria: "Deliver complete fenced file blocks for the app.",
          reason: "Daniel owns Software Delivery.",
        }),
      };
    }

    // Review
    if (instructions.includes("Check current.output")) {
      if (isGoal2) {
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "finish",
            reason:
              "Fixed estimator.js hourly rate to $150/hour and confirmed tests pass.",
          }),
        };
      }
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "finish",
          reason:
            "Saved multi-file web app; handing off failing QA check on estimator.js to follow-up goal.",
          nextGoal: GOAL_2_TEXT,
        }),
      };
    }

    // Draft (Assigned)
    if (isGoal2) {
      goal2AssignedInstructions = instructions;
      goal2AssignedArtifacts = payload.data.goalArtifacts;
      goal2AssignedWorkGraph = payload.data.workGraph;
      return {
        status: "ok",
        tokens: 8,
        text: [
          "## Billing Estimator Fix",
          "Updated `estimator.js` to multiply hours by 150.",
          "",
          "```file:estimator.js",
          "export function estimate(hours) {",
          "  return hours * 150;",
          "}",
          "```",
          "",
          "```file:estimator.test.mjs",
          'import test from "node:test";',
          'import assert from "node:assert/strict";',
          'import { estimate } from "./estimator.js";',
          "",
          'test("estimate computes $150/hour rate", () => {',
          "  assert.equal(estimate(4), 600);",
          "});",
          "```",
          "",
          "Open gap: none.",
        ].join("\n"),
      };
    }

    return {
      status: "ok",
      tokens: 12,
      text: buildMultiFileAppDraft({ buggyRate: true }),
    };
  };

  const runner = new Runner(lab, invoke, 20, 480000);
  disableLimits(runner);
  const desk = new OfficeService(new Conversations(runner));
  setupDeliveryTeam(desk);

  const goal1Id = randomUUID();
  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: goal1Id,
    goal: GOAL_1_TEXT,
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    confirm: true,
  });

  await desk.resume(o);

  const projects = desk.list(o);
  assert.equal(projects.length, 2, "Both Goal 1 and follow-up Goal 2 should exist");
  const goal2Project = projects.find((p) => p.goal === GOAL_2_TEXT)!;
  assert.equal(goal2Project.state, "Ready");

  // Prompt must include the compact Work Graph guidance
  assert.ok(
    goal2AssignedInstructions.includes(
      "Use workGraph (extracted locally without AI) as the authoritative index of company artifacts, symbols/imports, open QA defects, related memories, and staged CRM leads.",
    ),
    "Assigned prompt should include workGraph guidance",
  );

  // workGraph must report open QA defects and token savings from pruning
  assert.ok(goal2AssignedWorkGraph, "Goal 2 Assigned context must include workGraph");
  assert.ok(
    goal2AssignedWorkGraph.openDefects.length >= 1,
    `Expected workGraph.openDefects to include failing QA defect; got ${JSON.stringify(goal2AssignedWorkGraph.openDefects)}`,
  );
  assert.ok(
    goal2AssignedWorkGraph.prunedFiles >= 3,
    `Expected at least 3 unrelated large files to be pruned; got ${goal2AssignedWorkGraph.prunedFiles}`,
  );
  assert.ok(
    goal2AssignedWorkGraph.savedCharsEstimate > 0,
    `Expected savedCharsEstimate > 0; got ${goal2AssignedWorkGraph.savedCharsEstimate}`,
  );

  // goalArtifacts must retain full content for estimator.js and its 1-hop Graphify neighbor app.js
  assert.ok(
    Array.isArray(goal2AssignedArtifacts) && goal2AssignedArtifacts.length >= 6,
    `Expected all saved goal files to appear in goalArtifacts metadata; got ${goal2AssignedArtifacts?.length}`,
  );
  const estimatorItem = goal2AssignedArtifacts.find((f) => f.path === "estimator.js");
  const appItem = goal2AssignedArtifacts.find((f) => f.path === "app.js");
  assert.ok(estimatorItem, "estimator.js must be present in goalArtifacts");
  assert.equal(estimatorItem.pruned, undefined, "estimator.js must not be pruned");
  assert.ok(
    estimatorItem.content?.includes("return hours * 100;"),
    "estimator.js must include full source content",
  );
  assert.ok(appItem, "1-hop Graphify neighbor app.js must be present in goalArtifacts");
  assert.equal(appItem.pruned, undefined, "1-hop neighbor app.js must not be pruned");
  assert.ok(
    appItem.content?.includes("./estimator.js"),
    "1-hop neighbor app.js must include full source content",
  );

  // Unrelated large files must be pruned without content
  for (const unrelatedPath of ["docs.js", "theme.css", "analytics.js"]) {
    const item: PromptGoalArtifact | undefined = goal2AssignedArtifacts.find(
      (f) => f.path === unrelatedPath,
    );
    assert.ok(item, `${unrelatedPath} metadata must still be listed in goalArtifacts`);
    assert.equal(item.pruned, true, `${unrelatedPath} must be marked pruned: true`);
    assert.equal(
      Object.hasOwn(item, "content"),
      false,
      `${unrelatedPath} must omit raw content when pruned`,
    );
  }

  // Follow-up fix should pass deterministic verification
  const [goal2Report] = desk.verifications.forProjects(o, [goal2Project.id]);
  assert.ok(goal2Report, "Goal 2 must have a verification report");
  assert.equal(goal2Report.ok, true, "Fixed estimator.js must pass verification");
});

test("non-technical department prunes raw source content while keeping workGraph artifactMap and crmLeads", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());

  const GOAL_1_TEXT =
    "Build billing estimator app and stage prospect acme.example for Growth launch";
  const GOAL_2_TEXT =
    "Draft Growth positioning and messaging for Acme Corp (acme.example)";

  let growthAssignedArtifacts: PromptGoalArtifact[] | undefined;
  let growthAssignedWorkGraph: PromptWorkGraph | undefined;

  const invoke: Invoke = async (_engine, prompt) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const { instructions, payload } = parsePrompt(prompt);
    const isGoal2 = payload.data.goal === GOAL_2_TEXT;

    // Planning
    if (
      instructions.includes("Use assign to select one exact employee name") &&
      !instructions.includes("Check current.output") &&
      !instructions.includes("Do the current task")
    ) {
      if (isGoal2) {
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "assign",
            employee: "Maya",
            task: "Draft Growth launch positioning and value messaging for Acme Corp",
            criteria:
              "Produce concise launch positioning grounded in the product features and staged CRM lead.",
            reason: "Maya leads Growth.",
          }),
        };
      }
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "assign",
          employee: "Daniel",
          task: "Build billing estimator web app for Acme Corp evaluation",
          criteria: "Deliver complete fenced file blocks for the estimator app.",
          reason: "Daniel leads Software Delivery.",
        }),
      };
    }

    // Review
    if (instructions.includes("Check current.output")) {
      if (isGoal2) {
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "finish",
            reason: "Growth launch positioning for Acme Corp is ready.",
          }),
        };
      }
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "finish",
          reason:
            "Billing estimator app saved and Acme Corp (acme.example) staged in Local CRM.",
          tools: {
            createCrm: true,
            leads: [
              {
                domain: "acme.example",
                company: "Acme Corp",
                stage: "Research",
                serviceFit: "Billing estimator web app",
                next: "Prepare Growth positioning",
              },
            ],
            requests: [],
          },
          nextGoal: GOAL_2_TEXT,
        }),
      };
    }

    // Draft (Assigned)
    if (isGoal2) {
      growthAssignedArtifacts = payload.data.goalArtifacts;
      growthAssignedWorkGraph = payload.data.workGraph;
      return {
        status: "ok",
        tokens: 6,
        text: [
          "## Acme Corp Growth Positioning",
          "Position the Billing Estimator around transparent hourly project estimates for Acme Corp.",
          "Open gap: customer discovery call pending owner approval.",
        ].join("\n"),
      };
    }

    return {
      status: "ok",
      tokens: 12,
      text: buildMultiFileAppDraft({
        buggyRate: false,
        prospectNote:
          "Built billing estimator web app tailored for pilot prospect acme.example.",
      }),
    };
  };

  const runner = new Runner(lab, invoke, 20, 480000);
  disableLimits(runner);
  const desk = new OfficeService(new Conversations(runner));
  setupDeliveryAndGrowthTeam(desk);

  const manager = desk.c.people(o).find((p) => p.role === "Manager")!;
  assert.equal(
    desk.c.r.companyTools.grantLocalCrm(o, manager.id, true),
    true,
    "Local CRM permission should be granted to manager",
  );

  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: GOAL_1_TEXT,
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    confirm: true,
  });

  await desk.resume(o);

  const projects = desk.list(o);
  assert.equal(projects.length, 2);
  const goal2Project = projects.find((p) => p.goal === GOAL_2_TEXT)!;
  assert.equal(goal2Project.state, "Ready");

  // Non-technical Growth assignment must receive zero raw source content
  assert.ok(
    Array.isArray(growthAssignedArtifacts) && growthAssignedArtifacts.length >= 6,
    "Growth assignment should see pruned metadata entries for prior goal artifacts",
  );
  for (const item of growthAssignedArtifacts) {
    assert.equal(
      item.pruned,
      true,
      `Non-technical Growth turn must prune raw source file ${item.path}`,
    );
    assert.equal(
      Object.hasOwn(item, "content"),
      false,
      `Non-technical Growth turn must omit content for ${item.path}`,
    );
  }

  // workGraph must still supply artifactMap and staged crmLeads
  assert.ok(growthAssignedWorkGraph, "Growth turn must receive workGraph");
  assert.ok(
    growthAssignedWorkGraph.prunedFiles >= 6,
    `Expected all source artifacts to be pruned for Growth; got ${growthAssignedWorkGraph.prunedFiles}`,
  );
  assert.ok(growthAssignedWorkGraph.savedCharsEstimate > 0);
  assert.ok(
    growthAssignedWorkGraph.artifactMap.some((a) => a.path === "estimator.js") &&
      growthAssignedWorkGraph.artifactMap.some((a) => a.path === "app.js"),
    `Expected workGraph.artifactMap to list app.js and estimator.js; got ${JSON.stringify(growthAssignedWorkGraph.artifactMap)}`,
  );
  assert.ok(
    growthAssignedWorkGraph.crmLeads.some(
      (lead) =>
        lead.domain === "acme.example" &&
        lead.company.toLowerCase().includes("acme"),
    ),
    `Expected workGraph.crmLeads to contain staged Acme Corp lead; got ${JSON.stringify(growthAssignedWorkGraph.crmLeads)}`,
  );
});

test("finished learning creates live graphRelations in officeService.view while excluding private projects", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());

  const GOAL_TEXT = "Implement integer-cents invoice calculator module";
  const PRIVATE_GOAL_TEXT = "Review confidential executive compensation memo";

  const invoke: Invoke = async (_engine, prompt) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const { instructions, payload } = parsePrompt(prompt);
    const isPrivate = payload.data.goal === PRIVATE_GOAL_TEXT;

    // Planning
    if (
      instructions.includes("Use assign to select one exact employee name") &&
      !instructions.includes("Check current.output") &&
      !instructions.includes("Do the current task")
    ) {
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "assign",
          employee: "Daniel",
          task: "Implement invoice/calc.js and invoice/calc.test.mjs using integer cents",
          criteria: "Deliver fenced code and unit test artifacts that pass verification.",
          reason: "Daniel owns Software Delivery.",
        }),
      };
    }

    // Review
    if (instructions.includes("Check current.output")) {
      if (isPrivate) {
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "finish",
            reason: "Reviewed private executive compensation memo.",
            memory: {
              title: "Confidential Comp Note",
              note: "Private compensation bands must never leak into company graph.",
              scope: "project",
            },
          }),
        };
      }
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "finish",
          reason: "Invoice calculator uses integer cents and passes unit tests.",
          memory: {
            title: "Invoice Integer-Cents Standard",
            note: "Always compute invoice totals in integer cents before formatting currency strings.",
            scope: "department",
          },
        }),
      };
    }

    // Draft (Assigned)
    if (isPrivate) {
      return {
        status: "ok",
        tokens: 5,
        text: [
          "## Confidential Summary",
          "```file:secret/comp.js",
          "export const SECRET_BAND = 999000;",
          "```",
          "Open gap: HR owner sign-off pending.",
        ].join("\n"),
      };
    }

    return {
      status: "ok",
      tokens: 8,
      text: [
        "## Invoice Calculator",
        "```file:invoice/calc.js",
        "export function sumCents(items) {",
        "  return items.reduce((acc, item) => acc + Math.round(item * 100), 0);",
        "}",
        "```",
        "",
        "```file:invoice/calc.test.mjs",
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { sumCents } from "./calc.js";',
        "",
        'test("sumCents avoids floating point drift", () => {',
        "  assert.equal(sumCents([0.1, 0.2]), 30);",
        "});",
        "```",
        "",
        "Open gap: multi-currency rounding rules pending.",
      ].join("\n"),
    };
  };

  const runner = new Runner(lab, invoke, 20, 480000);
  disableLimits(runner);
  const desk = new OfficeService(new Conversations(runner));
  setupDeliveryTeam(desk);

  const started = desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: GOAL_TEXT,
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    confirm: true,
  });

  await desk.resume(o);

  const view = desk.view(o);
  const savedNote = view.notes.find((n) => n.note.includes("integer cents"));
  assert.ok(
    savedNote,
    `Expected saved Company Memory note about integer cents; got ${JSON.stringify(view.notes)}`,
  );

  // graphRelations must link the learned memory note to the finished task and saved artifacts
  assert.ok(view.graphRelations, "officeService.view(o) must expose graphRelations");
  const relation = view.graphRelations[savedNote.id];
  assert.ok(
    relation,
    `Expected graphRelations[${savedNote.id}] to exist; got keys ${Object.keys(view.graphRelations).join(", ")}`,
  );
  assert.ok(
    Array.isArray(relation.tasks) && relation.tasks.length >= 1,
    `Expected graphRelations[${savedNote.id}].tasks to contain linked task; got ${JSON.stringify(relation)}`,
  );
  assert.ok(
    Array.isArray(relation.artifacts) && relation.artifacts.length >= 1,
    `Expected graphRelations[${savedNote.id}].artifacts to contain linked artifacts; got ${JSON.stringify(relation)}`,
  );
  const serializedArtifacts = JSON.stringify(relation.artifacts);
  assert.ok(
    serializedArtifacts.includes("invoice/calc.js"),
    `Expected linked artifacts to include invoice/calc.js; got ${serializedArtifacts}`,
  );
  const serializedTasks = JSON.stringify(relation.tasks);
  assert.ok(
    Boolean(started.projectId && serializedTasks.includes(started.projectId)) ||
      serializedTasks.toLowerCase().includes("invoice"),
    `Expected linked tasks to reference the finished project/task; got ${serializedTasks}`,
  );

  // graphStats must reflect indexed nodes, edges, and artifacts
  assert.ok(view.graphStats, "officeService.view(o) must expose graphStats");
  assert.ok(
    view.graphStats.engine === "graphify" || view.graphStats.engine === "static",
  );
  assert.ok(view.graphStats.nodes > 0);
  assert.ok(view.graphStats.edges > 0);
  assert.ok(view.graphStats.indexedArtifacts >= 2);
  const statsBeforePrivate = { ...view.graphStats };

  // Private attachment project must neither read workGraph nor write into workGraph
  const daniel = desk.c.people(o).find((p) => p.name === "Daniel")!;
  const attachedId = randomUUID();
  desk.start(o, {
    id: attachedId,
    goal: PRIVATE_GOAL_TEXT,
    due: "",
    limit: 5,
    employee: daniel.id,
    attachment: "Confidential executive compensation bands",
    recall: false,
  });
  const attachedProject = desk.list(o).find((p) => p.id === attachedId)!;
  const attachedCtx = desk.context(o, attachedProject);
  assert.equal(
    attachedCtx.workGraph,
    undefined,
    "Private attachment project must never receive workGraph context",
  );

  await desk.resume(o);

  // Private document excerpt project must also never receive workGraph context
  const excerptText = "Line 1: Confidential salary schedule.\nLine 2: Internal only.";
  const excerptHash = hashText(excerptText);
  const docId = randomUUID();
  desk.start(o, {
    id: docId,
    goal: "Check confidential salary schedule excerpt",
    due: "",
    limit: 5,
    employee: daniel.id,
    document: {
      name: "salary-schedule.txt",
      employee: daniel.id,
      first: 1,
      last: 2,
      fileHash: excerptHash,
      excerptHash,
      text: excerptText,
      confirm: true,
    },
    recall: false,
  });
  const docProject = desk.list(o).find((p) => p.id === docId)!;
  const docCtx = desk.context(o, docProject);
  assert.equal(
    docCtx.workGraph,
    undefined,
    "Private document project must never receive workGraph context",
  );

  // Private projects must never pollute graphStats or graphRelations
  const viewAfterPrivate = desk.view(o);
  assert.deepEqual(
    viewAfterPrivate.graphStats,
    statsBeforePrivate,
    "Private projects must not add nodes, edges, or artifacts to graphStats",
  );
  assert.equal(
    JSON.stringify(viewAfterPrivate.graphRelations).includes("secret/comp.js"),
    false,
    "Private artifacts must never appear in graphRelations",
  );
  assert.equal(
    JSON.stringify(viewAfterPrivate.graphRelations).includes(attachedId),
    false,
    "Private project IDs must never appear in graphRelations",
  );
});
