import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import type { Invoke } from "../../../server/runtime/cli.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { chart, organize } from "../../../server/team/organization.ts";
import { goalSimilarity } from "../../../server/operations/ongoingGoal.ts";
import { kanbanMeta, kanbanStatus } from "../../../src/projects/kanban.ts";
import type { WorkProject } from "../../../src/projects/taskHandoff.ts";
import type { Office } from "../../../src/contracts.ts";

const o: Office = "studio";

function disableLimits(runner: Runner, office: Office = o) {
  const cap = runner.capacity(office);
  if (cap.enforced) runner.setEnforcement(office, false, cap.version, true);
}

test("1. phased Agile dependencies: QA waits with zero calls while Phase 1 runs, then wakes with saved upstreamArtifacts", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());

  let desk!: OfficeService;
  let qualityCallsWhilePhase1Incomplete = 0;
  let qualityCalls = 0;
  let sawWaitingSnapshot = false;
  let deliverySawArtifactInstruction = false;
  let qualitySawUpstreamArtifacts = false;
  let qualitySawUpstreamGuidance = false;

  const invoke: Invoke = async (_engine, prompt) => {
    await new Promise((resolve) => setTimeout(resolve, 10));

    const isGrowthDept =
      prompt.includes("department and lead Growth · Maya Chen") ||
      prompt.includes("Draft client portal launch messaging");
    const isQualityDept =
      prompt.includes("department and lead Quality · Elias") ||
      prompt.includes("Verify client portal code artifacts");

    const allCards = desk.list(o);
    const primaryCard = allCards.find((p) => !p.ongoing?.department);
    const growthCard = allCards.find((p) =>
      p.ongoing?.department?.startsWith("Growth ·"),
    );
    const qualityCard = allCards.find((p) =>
      p.ongoing?.department?.startsWith("Quality ·"),
    );

    if (qualityCard && primaryCard && growthCard) {
      const phase1Ready =
        ["Ready", "Complete"].includes(primaryCard.state) &&
        ["Ready", "Complete"].includes(growthCard.state);
      if (!phase1Ready) {
        const viewCard = desk
          .view(o)
          .projects.find((p) => p.id === qualityCard.id);
        if (viewCard?.waitingOnProjects?.length) {
          sawWaitingSnapshot = true;
        }
      }
      if (isQualityDept) {
        qualityCalls++;
        if (!phase1Ready) {
          qualityCallsWhilePhase1Incomplete++;
        }
        if (
          prompt.includes("upstreamArtifacts") &&
          prompt.includes("src/app.ts") &&
          prompt.includes("portalStatus")
        ) {
          qualitySawUpstreamArtifacts = true;
        }
        if (
          prompt.includes(
            "Use upstreamArtifacts as the actual completed deliverables and saved files from upstream departments",
          )
        ) {
          qualitySawUpstreamGuidance = true;
        }
      }
    }

    // Planning
    if (
      prompt.includes("Use assign to select one exact employee name") &&
      !prompt.includes("Check current.output") &&
      !prompt.includes("Do the current task")
    ) {
      if (isQualityDept) {
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "assign",
            employee: "Elias",
            task: "Verify client portal code artifacts and launch messaging",
            criteria: "Inspect saved code files and list concrete defects or gaps.",
            reason: "Elias owns Quality Assurance.",
          }),
        };
      }
      if (isGrowthDept) {
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "assign",
            employee: "Maya Chen",
            task: "Draft client portal launch messaging",
            criteria: "Provide positioning summary and list evidence gaps.",
            reason: "Maya Chen owns Growth.",
          }),
        };
      }
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "assign",
          employee: "Daniel",
          task: "Build interactive client portal skeleton",
          criteria: "Deliver concrete TypeScript module and flag test gaps.",
          reason: "Daniel owns Software Delivery.",
        }),
      };
    }

    // Review
    if (prompt.includes("Check current.output")) {
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "finish",
          reason: isQualityDept
            ? "QA verification against src/app.ts and Growth messaging passed."
            : isGrowthDept
              ? "Growth messaging brief verified."
              : "Software Delivery portal prototype verified.",
        }),
      };
    }

    // Draft (Assigned)
    if (isQualityDept) {
      return {
        status: "ok",
        tokens: 5,
        text: "## QA Verification Report\nVerified `src/app.ts` (`portalStatus`) and Growth launch brief. Open gap: staging load test pending.",
      };
    }
    if (isGrowthDept) {
      return {
        status: "ok",
        tokens: 5,
        text: "## Launch Messaging Brief\nClient portal positioning summary. Open gap: customer interview validation pending.",
      };
    }
    if (prompt.includes("```file:src/app.ts")) {
      deliverySawArtifactInstruction = true;
    }
    return {
      status: "ok",
      tokens: 6,
      text: [
        "## Client Portal Skeleton",
        "```file:src/app.ts",
        "export function portalStatus() {",
        '  return "ready";',
        "}",
        "```",
        "Open gap: automated browser smoke test pending.",
      ].join("\n"),
    };
  };

  const runner = new Runner(lab, invoke, 20, 480000);
  disableLimits(runner);
  desk = new OfficeService(new Conversations(runner));

  const [baseSeat] = chart(desk.c, o);
  organize(
    desk.c,
    o,
    [
      { ...baseSeat, department: "Growth", specialty: "Growth & Acquisition" },
      {
        ...baseSeat,
        name: "Daniel",
        department: "Software Delivery",
        specialty: "Software Delivery",
      },
      {
        ...baseSeat,
        name: "Elias",
        department: "Quality",
        specialty: "Quality Assurance",
      },
    ],
    true,
  );

  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: "Deliver and verify the internal client portal prototype",
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    coverDepartments: true,
    confirm: true,
  });

  await desk.resume(o);

  const cards = desk.list(o);
  assert.equal(cards.length, 3);
  assert.ok(
    cards.every((p) => p.state === "Ready"),
    JSON.stringify(cards.map((p) => [p.ongoing?.department, p.state, p.reason])),
  );
  assert.equal(desk.ongoingGoals.get(o)?.record.status, "Completed");

  const primary = cards.find((p) => !p.ongoing?.department)!;
  const growth = cards.find((p) => p.ongoing?.department?.startsWith("Growth"))!;
  const quality = cards.find((p) =>
    p.ongoing?.department?.startsWith("Quality"),
  )!;

  assert.equal(primary.dependsOnProjects, undefined);
  assert.equal(growth.dependsOnProjects, undefined);
  assert.deepEqual(quality.dependsOnProjects, [primary.id, growth.id]);

  assert.equal(
    qualityCallsWhilePhase1Incomplete,
    0,
    "Quality must make zero inference calls while Phase 1 departments are still running",
  );
  assert.ok(qualityCalls >= 3, "Quality must wake up and run after Phase 1 finishes");
  assert.ok(
    sawWaitingSnapshot,
    "Expected Quality card to expose waitingOnProjects while Phase 1 was active",
  );
  assert.ok(
    deliverySawArtifactInstruction,
    "Expected Delivery assigned prompt to include fenced file artifact instruction",
  );
  assert.ok(
    qualitySawUpstreamArtifacts,
    "Expected Quality to receive upstreamArtifacts containing src/app.ts",
  );
  assert.ok(
    qualitySawUpstreamGuidance,
    "Expected Quality prompt to include upstreamArtifacts verification guidance",
  );

  const savedFile = desk.artifacts.read(o, "src/app.ts");
  assert.ok(savedFile, "Expected src/app.ts to be saved to CompanyArtifacts");
  assert.match(JSON.stringify(savedFile), /portalStatus/);

  const finalViewQuality = desk
    .view(o)
    .projects.find((p) => p.id === quality.id);
  assert.equal(finalViewQuality?.waitingOnProjects, undefined);
});

test("2. semantic goal-loop breaker blocks near-duplicate reworded goals while allowing distinct next-phase goals", async (t) => {
  // Direct unit checks on goalSimilarity
  assert.equal(
    goalSimilarity(
      "Plan internal onboarding workflow",
      "Plan internal onboarding workflow!",
    ),
    1,
  );
  assert.equal(goalSimilarity("", "Build prototype"), 0);
  const repeatScore = goalSimilarity(
    "Prepare internal discovery plan for Daniel, Priya, and Nora onboarding workflow",
    "Draft internal discovery plan for Daniel, Priya, and Nora onboarding workflow",
  );
  assert.ok(
    repeatScore >= 0.55,
    `Expected near-duplicate reworded goals to score >= 0.55 (got ${repeatScore})`,
  );
  const distinctScore = goalSimilarity(
    "Prepare internal discovery plan for Daniel, Priya, and Nora onboarding workflow",
    "Build the interactive React Native client portal prototype and unit tests",
  );
  assert.ok(
    distinctScore < 0.55,
    `Expected distinct next-phase goal to score < 0.55 (got ${distinctScore})`,
  );

  // End-to-end OngoingGoals chaining test
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());

  let sawPriorCompanyGoals = false;
  let calls = 0;

  const invoke: Invoke = async (_engine, prompt) => {
    calls++;
    const isPhase2 = prompt.includes("React Native client portal prototype");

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
          employee: "Maya Chen",
          task: isPhase2
            ? "Build React Native client portal prototype and unit tests"
            : "Write Daniel, Priya, and Nora onboarding discovery plan",
          criteria: "Include concrete checks and explicit gaps.",
          reason: "Maya Chen owns this phase.",
        }),
      };
    }

    if (prompt.includes("Check current.output")) {
      if (isPhase2 && prompt.includes("priorCompanyGoals")) {
        sawPriorCompanyGoals = true;
      }
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "finish",
          reason: isPhase2
            ? "React Native prototype and unit tests reviewed."
            : "Discovery plan reviewed; ready to move to prototype implementation.",
          nextGoal: isPhase2
            ? "Draft internal discovery plan for Daniel, Priya, and Nora onboarding workflow"
            : "Build the interactive React Native client portal prototype and unit tests",
        }),
      };
    }

    return {
      status: "ok",
      tokens: 4,
      text: isPhase2
        ? "React Native portal prototype and unit tests with open device-testing gap."
        : "Onboarding discovery plan for Daniel, Priya, and Nora with open validation gaps.",
    };
  };

  const runner = new Runner(lab, invoke, 20, 480000);
  disableLimits(runner);
  const desk = new OfficeService(new Conversations(runner));

  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: "Prepare internal discovery plan for Daniel, Priya, and Nora onboarding workflow",
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    confirm: true,
  });

  await desk.resume(o);

  const finalGoal = desk.ongoingGoals.get(o)!.record;
  const projects = desk.list(o);

  assert.equal(finalGoal.status, "Completed");
  assert.equal(
    finalGoal.goal,
    "Build the interactive React Native client portal prototype and unit tests",
  );
  assert.equal(finalGoal.chainDepth, 1);
  assert.equal(
    finalGoal.reason,
    "Completed: skipped a semantically repeated follow-up goal. Review saved artifacts or set a new objective.",
  );
  assert.equal(projects.length, 2);
  assert.ok(projects.every((p) => p.state === "Ready"));
  assert.equal(calls, 6);
  assert.ok(
    sawPriorCompanyGoals,
    "Expected CEO Review prompt on Goal 2 to include priorCompanyGoals",
  );
});

test("3. Kanban dependency visibility surfaces waitingOnProjects in Queued lane and dependency cue without overriding Closed/Blocked", () => {
  const names: Record<string, string> = {
    m: "Manager",
    w: "Elias",
  };
  const name = (id: string) => names[id] ?? id;
  const departments: Record<string, string> = {
    m: "Executive",
    w: "Quality",
  };

  const waiting = {
    id: "qa-1",
    goal: "Verify client portal",
    manager: "m",
    actor: "m",
    state: "Planning",
    running: false,
    used: 0,
    limit: 9,
    memory: { stale: false },
    tickets: [],
    log: [],
    comparisons: [],
    ongoing: {
      goalId: "g1",
      slot: 1,
      department: "Quality · Elias",
      managerRuns: true,
    },
    waitingOnProjects: [
      { id: "p1", label: "Software Delivery · Daniel", state: "Assigned" },
      { id: "p2", label: "Growth · Maya", state: "Planning" },
    ],
  } as unknown as WorkProject;

  assert.deepEqual(kanbanStatus(waiting, name), {
    lane: "Queued",
    detail: "Waiting on Software Delivery, Growth",
    owner: "Manager",
  });

  const meta = kanbanMeta(waiting, name, departments);
  assert.equal(meta.responsibleId, "m");
  assert.equal(
    meta.dependency,
    "Depends on Software Delivery · Daniel, Growth · Maya",
  );
  assert.equal(meta.department, "Quality · Elias");

  // Closed and Blocked states still take precedence over waitingOnProjects
  assert.equal(
    kanbanStatus({ ...waiting, state: "Complete" } as WorkProject, name).lane,
    "Closed",
  );
  assert.equal(
    kanbanStatus({ ...waiting, state: "Canceled" } as WorkProject, name).lane,
    "Closed",
  );
  assert.equal(
    kanbanStatus({ ...waiting, ownerPause: "Planning" } as WorkProject, name)
      .lane,
    "Blocked",
  );
  assert.equal(
    kanbanStatus({ ...waiting, recoveryHeld: true } as WorkProject, name).lane,
    "Blocked",
  );
  assert.equal(
    kanbanStatus({ ...waiting, state: "Ready" } as WorkProject, name).lane,
    "In review",
  );
});
