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

type PromptPayload = {
  data: {
    goal?: string;
    goalArtifacts?: {
      path: string;
      kind: string;
      department: string;
      author: string;
      size: number;
      summary: string;
      content?: string;
    }[];
    goalVerifications?: {
      projectId: string;
      ok: boolean;
      passed: number;
      failed: number;
      summary: string;
      checks: {
        path: string;
        check: string;
        ok: boolean;
        detail: string;
        issues?: string[];
      }[];
    }[];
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
  assert.ok(newlineIdx > 0, "prompt should contain instruction line and JSON payload");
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

test("follow-up goal receives goalArtifacts and failing goalVerifications, then fixes and passes verification", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());

  const GOAL_1_TEXT = "Build billing rate estimator module and unit tests";
  const GOAL_2_TEXT = "Fix failing unit test in calc/estimator.js";

  let goal2PlanningInstructions = "";
  let goal2PlanningArtifacts: PromptPayload["data"]["goalArtifacts"];
  let goal2PlanningVerifications: PromptPayload["data"]["goalVerifications"];

  let goal2AssignedInstructions = "";
  let goal2AssignedArtifacts: PromptPayload["data"]["goalArtifacts"];
  let goal2AssignedVerifications: PromptPayload["data"]["goalVerifications"];

  let goal2ReviewArtifacts: PromptPayload["data"]["goalArtifacts"];
  let goal2ReviewVerifications: PromptPayload["data"]["goalVerifications"];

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
        goal2PlanningInstructions = instructions;
        goal2PlanningArtifacts = payload.data.goalArtifacts;
        goal2PlanningVerifications = payload.data.goalVerifications;
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "assign",
            employee: "Daniel",
            task: "Fix estimate() hourly rate bug in calc/estimator.js so calc/estimator.test.mjs passes",
            criteria:
              "Output updated calc/estimator.js and calc/estimator.test.mjs in fenced file blocks so all unit tests pass.",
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
          task: "Implement billing estimator in calc/estimator.js and unit test in calc/estimator.test.mjs",
          criteria:
            "Deliver calc/estimator.js and calc/estimator.test.mjs as fenced file artifacts.",
          reason: "Daniel leads Software Delivery.",
        }),
      };
    }

    // Review
    if (instructions.includes("Check current.output")) {
      if (isGoal2) {
        goal2ReviewArtifacts = payload.data.goalArtifacts;
        goal2ReviewVerifications = payload.data.goalVerifications;
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "finish",
            reason:
              "Fixed calc/estimator.js to multiply hours by 150 and confirmed calc/estimator.test.mjs matches.",
          }),
        };
      }
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "finish",
          reason:
            "Initial billing estimator files saved; handing off failing unit test fix to follow-up goal.",
          nextGoal: GOAL_2_TEXT,
        }),
      };
    }

    // Draft (Assigned)
    if (isGoal2) {
      goal2AssignedInstructions = instructions;
      goal2AssignedArtifacts = payload.data.goalArtifacts;
      goal2AssignedVerifications = payload.data.goalVerifications;
      return {
        status: "ok",
        tokens: 8,
        text: [
          "## Billing Estimator Fix",
          "Updated `calc/estimator.js` from `hours * 100` to `hours * 150` to satisfy `calc/estimator.test.mjs`.",
          "",
          "```file:calc/estimator.js",
          "export function estimate(hours) {",
          "  return hours * 150;",
          "}",
          "```",
          "",
          "```file:calc/estimator.test.mjs",
          'import test from "node:test";',
          'import assert from "node:assert/strict";',
          'import { estimate } from "./estimator.js";',
          "",
          'test("estimate computes $150/hour rate", () => {',
          "  assert.equal(estimate(4), 600);",
          "});",
          "```",
          "",
          "Open gap: none; unit test covers the $150/hour calculation.",
        ].join("\n"),
      };
    }

    // Goal 1 Draft (Assigned): deliberate math bug (hours * 100 instead of hours * 150)
    return {
      status: "ok",
      tokens: 8,
      text: [
        "## Billing Estimator Draft",
        "```file:calc/estimator.js",
        "export function estimate(hours) {",
        "  return hours * 100;",
        "}",
        "```",
        "",
        "```file:calc/estimator.test.mjs",
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { estimate } from "./estimator.js";',
        "",
        'test("estimate computes $150/hour rate", () => {',
        "  assert.equal(estimate(4), 600);",
        "});",
        "```",
        "",
        "Open gap: pending host test verification.",
      ].join("\n"),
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
  assert.equal(projects.length, 2, "Goal 1 and auto-started follow-up Goal 2 should both exist");

  const goal1Project = projects.find((p) => p.goal === GOAL_1_TEXT)!;
  const goal2Project = projects.find((p) => p.goal === GOAL_2_TEXT)!;
  assert.ok(goal1Project, "Goal 1 project must exist");
  assert.ok(goal2Project, "Goal 2 follow-up project must exist");
  assert.equal(goal1Project.state, "Ready");
  assert.equal(goal2Project.state, "Ready");

  // Verify sourceGoalIds propagation on Goal 2 project and OngoingGoalRecord
  assert.deepEqual(goal2Project.ongoing?.sourceGoalIds, [goal1Id]);
  const finalGoalRecord = desk.ongoingGoals.get(o)?.record;
  assert.equal(finalGoalRecord?.status, "Completed");
  assert.deepEqual(finalGoalRecord?.sourceGoalIds, [goal1Id]);

  // Verify Goal 1 persisted verification recorded ok: false with failing unit-test
  const [goal1Report] = desk.verifications.forProjects(o, [goal1Project.id]);
  assert.ok(goal1Report, "Goal 1 must have a persisted verification report");
  assert.equal(goal1Report.ok, false);
  const goal1UnitTest = goal1Report.checks.find(
    (c) => c.path === "calc/estimator.test.mjs" && c.check === "unit-test",
  );
  assert.ok(goal1UnitTest, "Goal 1 verification must include unit-test check");
  assert.equal(goal1UnitTest.ok, false);

  // Verify Planning turn only received lean metadata (no content, no goalVerifications)
  assert.ok(
    Array.isArray(goal2PlanningArtifacts) && goal2PlanningArtifacts.length === 2,
    `Goal 2 Planning should receive lean metadata for 2 saved files (got ${JSON.stringify(goal2PlanningArtifacts)})`,
  );
  for (const item of goal2PlanningArtifacts) {
    assert.equal(
      Object.hasOwn(item, "content"),
      false,
      `Planning goalArtifacts item ${item.path} must not include content`,
    );
    assert.ok(item.size > 0, `Planning goalArtifacts item ${item.path} should include size`);
  }
  assert.equal(
    goal2PlanningVerifications,
    undefined,
    "Planning turn must not include goalVerifications",
  );
  assert.equal(
    goal2PlanningInstructions.includes("Use goalArtifacts as the actual current source"),
    false,
    "Planning prompt must not append Assigned/Review goalArtifacts editing instructions",
  );

  // Verify Goal 2 Assigned turn received actual source code in goalArtifacts
  assert.ok(
    Array.isArray(goal2AssignedArtifacts) && goal2AssignedArtifacts.length === 2,
    `Goal 2 Assigned should receive 2 goalArtifacts (got ${JSON.stringify(goal2AssignedArtifacts)})`,
  );
  const estFile = goal2AssignedArtifacts.find((f) => f.path === "calc/estimator.js");
  const testFile = goal2AssignedArtifacts.find((f) => f.path === "calc/estimator.test.mjs");
  assert.ok(estFile?.content?.includes("return hours * 100;"), "Assigned prompt must contain calc/estimator.js source");
  assert.ok(
    testFile?.content?.includes("assert.equal(estimate(4), 600);"),
    "Assigned prompt must contain calc/estimator.test.mjs source",
  );
  assert.ok(
    goal2AssignedInstructions.includes(
      "Use goalArtifacts as the actual current source, UI, config, and test files saved by earlier assignments on this goal",
    ),
    "Assigned prompt must include goalArtifacts instruction",
  );

  // Verify Goal 2 Assigned turn received failing goalVerifications with expected/actual detail
  assert.ok(
    Array.isArray(goal2AssignedVerifications) && goal2AssignedVerifications.length === 1,
    `Goal 2 Assigned should receive 1 goalVerification report (got ${JSON.stringify(goal2AssignedVerifications)})`,
  );
  assert.equal(goal2AssignedVerifications[0].projectId, goal1Project.id);
  assert.equal(goal2AssignedVerifications[0].ok, false);
  const assignedUnitTest = goal2AssignedVerifications[0].checks.find(
    (c) => c.path === "calc/estimator.test.mjs" && c.check === "unit-test",
  );
  assert.ok(assignedUnitTest, "goalVerifications must include failing unit-test check");
  assert.equal(assignedUnitTest.ok, false);
  assert.ok(
    assignedUnitTest.detail.includes("400") && assignedUnitTest.detail.includes("600"),
    `failing unit-test detail must include actual (400) and expected (600), got: ${assignedUnitTest.detail}`,
  );
  assert.ok(
    /expected|actual|strictly equal/i.test(assignedUnitTest.detail),
    `failing unit-test detail must include expected/actual assertion detail, got: ${assignedUnitTest.detail}`,
  );
  assert.ok(
    goal2AssignedInstructions.includes(
      "Use goalVerifications as real host-executed syntax, HTML/a11y, and sandboxed unit-test results for goalArtifacts.",
    ),
    "Assigned prompt must include goalVerifications instruction",
  );

  // Verify Goal 2 Review turn also saw goalArtifacts and goalVerifications
  assert.ok(goal2ReviewArtifacts?.length === 2);
  assert.ok(goal2ReviewVerifications?.length === 1);

  // Verify Goal 2 fixed artifacts were automatically verified as ok: true
  const [goal2Report] = desk.verifications.forProjects(o, [goal2Project.id]);
  assert.ok(goal2Report, "Goal 2 must have a persisted verification report");
  assert.equal(
    goal2Report.ok,
    true,
    `Goal 2 verification must pass after bug fix (got ${JSON.stringify(goal2Report)})`,
  );
  assert.equal(goal2Report.failed, 0);
  const goal2UnitTest = goal2Report.checks.find(
    (c) => c.path === "calc/estimator.test.mjs" && c.check === "unit-test",
  );
  assert.equal(goal2UnitTest?.ok, true, "Fixed calc/estimator.test.mjs must pass sandboxed unit-test");

  // Verify latest saved artifact in DB has the fixed source
  const latestEstimator = desk.artifacts.read(o, "calc/estimator.js");
  assert.ok(latestEstimator?.content.includes("return hours * 150;"));
});

test("private document and attachment projects never receive goalArtifacts or goalVerifications", (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());

  const invoke: Invoke = async () => ({ status: "ok", tokens: 1, text: "{}" });
  const runner = new Runner(lab, invoke, 20, 480000);
  disableLimits(runner);
  const desk = new OfficeService(new Conversations(runner));
  setupDeliveryTeam(desk);

  const daniel = desk.c.people(o).find((p) => p.name === "Daniel")!;
  const goal1Id = randomUUID();
  const sourceProjectId = randomUUID();

  // Save code + test artifacts under goal1Id WITHOUT a pre-existing verification report
  // (also exercises lazy verification backfill for non-private projects)
  desk.artifacts.saveOne(o, {
    path: "calc/estimator.js",
    kind: "code",
    department: "Software Delivery",
    author: "Daniel",
    projectId: sourceProjectId,
    goalId: goal1Id,
    content: "export function estimate(hours) { return hours * 100; }\n",
    summary: "Estimator module",
  });
  desk.artifacts.saveOne(o, {
    path: "calc/estimator.test.mjs",
    kind: "test",
    department: "Software Delivery",
    author: "Daniel",
    projectId: sourceProjectId,
    goalId: goal1Id,
    content: [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { estimate } from "./estimator.js";',
      'test("rate check", () => { assert.equal(estimate(4), 600); });',
    ].join("\n"),
    summary: "Estimator unit test",
  });

  // 1. Attachment-backed project
  const attachedId = randomUUID();
  desk.start(
    o,
    {
      id: attachedId,
      goal: "Review private attached notes for billing estimator",
      due: "",
      limit: 5,
      employee: daniel.id,
      attachment: "Internal confidential pricing memo",
      recall: false,
    },
    undefined,
    {
      goalId: randomUUID(),
      sourceGoalIds: [goal1Id],
      slot: 1,
    },
  );
  const attachedProject = desk.list(o).find((p) => p.id === attachedId)!;
  assert.equal(attachedProject.state, "Assigned");
  const attachedCtx = desk.context(o, attachedProject);
  assert.equal(attachedCtx.goalArtifacts, undefined);
  assert.equal(attachedCtx.goalVerifications, undefined);

  // 2. Document-backed private excerpt project
  const excerptText = "Line 1: Confidential client rate sheet.\nLine 2: Do not share.";
  const excerptHash = hashText(excerptText);
  const docId = randomUUID();
  desk.start(
    o,
    {
      id: docId,
      goal: "Check private excerpt against billing rules",
      due: "",
      limit: 5,
      employee: daniel.id,
      document: {
        name: "rate-sheet.txt",
        employee: daniel.id,
        first: 1,
        last: 2,
        fileHash: excerptHash,
        excerptHash,
        text: excerptText,
        confirm: true,
      },
      recall: false,
    },
    undefined,
    {
      goalId: randomUUID(),
      sourceGoalIds: [goal1Id],
      slot: 1,
    },
  );
  const docProject = desk.list(o).find((p) => p.id === docId)!;
  assert.equal(docProject.state, "Assigned");
  const docCtx = desk.context(o, docProject);
  assert.equal(docCtx.goalArtifacts, undefined);
  assert.equal(docCtx.goalVerifications, undefined);

  // 3. Control: non-private ongoing project on the same sourceGoalIds DOES receive
  //    goalArtifacts and automatically backfills missing goalVerifications
  const openId = randomUUID();
  desk.start(
    o,
    {
      id: openId,
      goal: "Fix estimator calculation based on saved artifacts",
      due: "",
      limit: 5,
      employee: daniel.id,
      recall: false,
    },
    undefined,
    {
      goalId: randomUUID(),
      sourceGoalIds: [goal1Id],
      slot: 1,
    },
  );
  const openProject = desk.list(o).find((p) => p.id === openId)!;
  assert.equal(openProject.state, "Assigned");
  const openCtx = desk.context(o, openProject);
  assert.equal(openCtx.goalArtifacts?.length, 2);
  assert.equal(openCtx.goalVerifications?.length, 1);
  assert.equal(openCtx.goalVerifications?.[0].projectId, sourceProjectId);
  assert.equal(openCtx.goalVerifications?.[0].ok, false);
});
