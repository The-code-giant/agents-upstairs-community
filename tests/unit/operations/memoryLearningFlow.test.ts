import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import type { Invoke } from "../../../server/runtime/cli.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Notebook } from "../../../server/knowledge/notebook.ts";
import { projectMemory } from "../../../server/knowledge/projectMemory.ts";
import { Vault } from "../../../server/workspace/vault.ts";
import { chart, organize } from "../../../server/team/organization.ts";
import type { Office } from "../../../src/contracts.ts";

const o: Office = "studio";

type PromptReference = {
  scope: string;
  reference: string;
  text: string;
};

type PromptPayload = {
  data: {
    goal?: string;
    references?: PromptReference[];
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

test("managed ongoing goal saves CEO finish memory into Notebook & Vault and recalls it into future goals", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());

  const GOAL_1_TEXT =
    "Define mobile UX architecture standards for habit-tracking apps";
  const GOAL_2_TEXT = "Build a habit-tracking mobile app UI";
  const LEARNED_TITLE = "Mobile UX Architecture Standard";
  const LEARNED_NOTE =
    "All habit-tracking mobile apps must include offline-first SQLite sync, WCAG AA contrast, and dark mode tokens.";

  let goal1ReviewSawMemoryInstruction = false;
  let goal2PlanningRefs: PromptReference[] | undefined;
  let goal2AssignedRefs: PromptReference[] | undefined;
  let goal2PlanningSawReferencesGuidance = false;
  let goal2AssignedSawReferencesGuidance = false;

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
        goal2PlanningRefs = payload.data.references;
        goal2PlanningSawReferencesGuidance = instructions.includes(
          "Use references as recalled Company Memory and Knowledge Base context",
        );
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "assign",
            employee: "Daniel",
            task: "Build the habit-tracking mobile app UI shell following architecture standards",
            criteria:
              "Deliver UI prototype with offline-first SQLite sync notes, WCAG AA contrast, and dark mode tokens.",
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
          task: "Document mobile UX architecture standards for habit-tracking apps",
          criteria:
            "Specify offline-first sync, accessibility contrast, and theme tokens.",
          reason: "Daniel leads Software Delivery.",
        }),
      };
    }

    // Review
    if (instructions.includes("Check current.output")) {
      if (!isGoal2) {
        goal1ReviewSawMemoryInstruction = instructions.includes(
          'include "memory":{"title":"Short topic"',
        );
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "finish",
            reason:
              "Mobile UX architecture standard verified and ready to guide future habit-tracking builds.",
            memory: {
              title: LEARNED_TITLE,
              note: LEARNED_NOTE,
              scope: "department",
            },
          }),
        };
      }
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "finish",
          reason:
            "Habit-tracking mobile app UI aligns with the recalled Mobile UX Architecture Standard.",
        }),
      };
    }

    // Draft (Assigned)
    if (isGoal2) {
      goal2AssignedRefs = payload.data.references;
      goal2AssignedSawReferencesGuidance = instructions.includes(
        "Use references as recalled Company Memory and Knowledge Base context",
      );
      return {
        status: "ok",
        tokens: 6,
        text: [
          "## Habit-Tracking Mobile App UI",
          "Built offline-first SQLite sync queue, WCAG AA contrast palette, and dark mode tokens.",
          "Open gap: on-device accessibility audit pending.",
        ].join("\n"),
      };
    }

    return {
      status: "ok",
      tokens: 6,
      text: [
        "## Mobile UX Architecture Standard",
        "```file:docs/mobile-ux-standard.md",
        "# Mobile UX Architecture Standard",
        "- Offline-first SQLite sync",
        "- WCAG AA contrast",
        "- Dark mode design tokens",
        "```",
        "Open gap: iOS Dynamic Type scaling benchmark pending.",
      ].join("\n"),
    };
  };

  const runner = new Runner(lab, invoke, 20, 480000);
  disableLimits(runner);
  const desk = new OfficeService(new Conversations(runner));
  setupDeliveryTeam(desk);

  // Goal 1: finish deliverable with CEO-supplied memory
  const goal1Id = randomUUID();
  const started1 = desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: goal1Id,
    goal: GOAL_1_TEXT,
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    confirm: true,
  });
  await desk.resume(o);

  const goal1Project = desk
    .list(o)
    .find((p) => p.id === started1.projectId);
  assert.ok(goal1Project, "Goal 1 project should exist");
  assert.equal(goal1Project.state, "Ready");
  assert.equal(goal1Project.ongoing?.managerRuns, true);
  assert.equal(
    goal1ReviewSawMemoryInstruction,
    true,
    "CEO Review prompt should instruct including optional memory object on finish",
  );

  // 1. Notebook.all(o) contains the saved learned note (department-scoped or project-scoped)
  const notebookEntries = new Notebook(desk.c).all(o);
  const savedNotebookEntry = notebookEntries.find(
    (entry) =>
      (entry.scope === "department" || entry.scope === "project") &&
      entry.note.includes("offline-first SQLite sync") &&
      entry.note.includes("WCAG AA contrast"),
  );
  assert.ok(
    savedNotebookEntry,
    `Expected Notebook.all(o) to contain department- or project-scoped learned note; got ${JSON.stringify(notebookEntries)}`,
  );

  // 2. Vault.read(o) contains "Mobile UX Architecture Standard" with the learned note text
  const vaultEntries = new Vault(lab).read(o);
  const savedVaultEntry = vaultEntries.find(
    (entry) =>
      (entry.source.includes(LEARNED_TITLE) ||
        entry.text.includes(LEARNED_TITLE)) &&
      entry.text.includes("offline-first SQLite sync") &&
      entry.text.includes("dark mode tokens"),
  );
  assert.ok(
    savedVaultEntry,
    `Expected Vault.read(o) to contain "${LEARNED_TITLE}" with the learned note text; got ${JSON.stringify(vaultEntries)}`,
  );

  // 3. Goal 1's project log contains "Saved learning to Company Memory and Knowledge Base"
  assert.ok(
    goal1Project.log.some(
      (entry) =>
        entry.person === "System" &&
        entry.kind === "settings" &&
        entry.text === "Saved learning to Company Memory and Knowledge Base",
    ),
    "Goal 1 log should record that learning was saved to Company Memory and Knowledge Base",
  );

  // Goal 2: second managed ongoing goal on a related topic
  const goal2Id = randomUUID();
  const started2 = desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: goal2Id,
    goal: GOAL_2_TEXT,
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    confirm: true,
  });
  await desk.resume(o);

  const goal2Project = desk
    .list(o)
    .find((p) => p.id === started2.projectId);
  assert.ok(goal2Project, "Goal 2 project should exist");
  assert.equal(goal2Project.state, "Ready");

  // 4. Goal 2's project is managed and recalls Company Memory automatically
  assert.equal(goal2Project.ongoing?.managerRuns, true);

  // 5. Goal 2's Planning & Assigned prompts receive the learned note inside references
  assert.ok(
    goal2PlanningRefs?.some(
      (ref) =>
        ref.text.includes("offline-first SQLite sync") &&
        ref.text.includes("dark mode tokens"),
    ),
    `Expected Goal 2 Planning prompt references to include learned note; got ${JSON.stringify(goal2PlanningRefs)}`,
  );
  assert.ok(
    goal2AssignedRefs?.some(
      (ref) =>
        ref.text.includes("offline-first SQLite sync") &&
        ref.text.includes("dark mode tokens"),
    ),
    `Expected Goal 2 Assigned prompt references to include learned note; got ${JSON.stringify(goal2AssignedRefs)}`,
  );
  assert.equal(goal2PlanningSawReferencesGuidance, true);
  assert.equal(goal2AssignedSawReferencesGuidance, true);

  // No false staleness on either project
  assert.equal(projectMemory(desk.c, o, goal1Project).stale, false);
  assert.equal(projectMemory(desk.c, o, goal2Project).stale, false);
});

test("parallel department cards writing new memories do not cause false staleness on sibling cards", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());

  let growthSawSeededRef = false;
  let qualitySawRefs = false;

  const invoke: Invoke = async (_engine, prompt) => {
    const { instructions, payload } = parsePrompt(prompt);
    const isGrowthDept =
      instructions.includes("department and lead Growth · Maya Chen") ||
      prompt.includes("Draft habit-tracking launch positioning");
    const isQualityDept =
      instructions.includes("department and lead Quality · Elias") ||
      prompt.includes("Verify habit-tracking mobile app artifacts");

    // Stagger Growth slightly slower than Primary so Primary finishes and saves
    // its new memory while Growth is still in-flight.
    await new Promise((resolve) =>
      setTimeout(resolve, isGrowthDept ? 35 : 5),
    );

    if (
      isGrowthDept &&
      payload.data.references?.some((r) =>
        r.text.includes("offline-first SQLite sync"),
      )
    ) {
      growthSawSeededRef = true;
    }
    if (isQualityDept && (payload.data.references?.length ?? 0) > 0) {
      qualitySawRefs = true;
    }

    // Planning
    if (
      instructions.includes("Use assign to select one exact employee name") &&
      !instructions.includes("Check current.output") &&
      !instructions.includes("Do the current task")
    ) {
      if (isQualityDept) {
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "assign",
            employee: "Elias",
            task: "Verify habit-tracking mobile app artifacts and launch positioning",
            criteria: "Check sync code and accessibility requirements.",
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
            task: "Draft habit-tracking launch positioning",
            criteria: "Highlight offline reliability and privacy.",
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
          task: "Build habit-tracking mobile app sync module",
          criteria: "Implement offline-first SQLite sync queue helper.",
          reason: "Daniel owns Software Delivery.",
        }),
      };
    }

    // Review
    if (instructions.includes("Check current.output")) {
      if (isQualityDept) {
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "finish",
            reason: "QA verification completed for habit-tracking mobile app.",
            memory: {
              title: "Habit App QA Baseline",
              note: "Verify offline SQLite queue replay and WCAG AA contrast ratios before every habit-tracking release.",
              scope: "department",
            },
          }),
        };
      }
      if (isGrowthDept) {
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "finish",
            reason: "Growth positioning verified for habit-tracking mobile app.",
            memory: {
              title: "Habit App Launch Copy Standard",
              note: "Lead habit-tracking mobile app launch copy with offline-first reliability and local-first privacy.",
              scope: "department",
            },
          }),
        };
      }
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "finish",
          reason: "Delivery sync module verified for habit-tracking mobile app.",
          memory: {
            title: "Habit App Sync Pattern",
            note: "Use SQLite write-ahead logging and idempotent mutation IDs for habit-tracking mobile sync queues.",
            scope: "department",
          },
        }),
      };
    }

    // Draft (Assigned)
    if (isQualityDept) {
      return {
        status: "ok",
        tokens: 5,
        text: "## QA Report\nVerified `src/sync.js` and Growth launch copy. Open gap: device battery benchmark pending.",
      };
    }
    if (isGrowthDept) {
      return {
        status: "ok",
        tokens: 5,
        text: "## Launch Positioning\nOffline-first habit tracking with private local storage. Open gap: landing page copy test pending.",
      };
    }
    return {
      status: "ok",
      tokens: 6,
      text: [
        "## Sync Module",
        "```file:src/sync.js",
        "export function enqueueHabit(queue, item) {",
        "  return [...queue, item];",
        "}",
        "```",
        "Open gap: conflict resolution stress test pending.",
      ].join("\n"),
    };
  };

  const runner = new Runner(lab, invoke, 20, 480000);
  disableLimits(runner);
  const desk = new OfficeService(new Conversations(runner));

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

  // Seed an existing Knowledge Base note so all parallel cards record live memory IDs in receipts
  new Vault(lab).handle(o, {
    kind: "save",
    draft: {
      source: "Seeded Mobile Standard",
      text: "Habit-tracking mobile apps require offline-first SQLite sync and WCAG AA contrast.",
    },
  });

  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: "Build and launch habit-tracking mobile app MVP",
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    coverDepartments: true,
    confirm: true,
  });

  await desk.resume(o);

  const cards = desk.list(o);
  assert.equal(cards.length, 3);
  assert.equal(desk.ongoingGoals.get(o)?.record.status, "Completed");
  assert.equal(growthSawSeededRef, true);
  assert.equal(qualitySawRefs, true);

  for (const card of cards) {
    assert.equal(
      card.ongoing?.managerRuns,
      true,
      `Card ${card.ongoing?.department ?? "Primary"} should be manager-controlled for automatic memory recall`,
    );
    assert.equal(
      card.state,
      "Ready",
      `Card ${card.ongoing?.department ?? "Primary"} should finish Ready without staleness block; reason=${card.reason}`,
    );
    assert.ok(
      card.receipts?.some((r) => (r.memory?.length ?? 0) > 0),
      `Card ${card.ongoing?.department ?? "Primary"} should have recalled live memory IDs in receipts`,
    );
    assert.equal(
      projectMemory(desk.c, o, card).stale,
      false,
      `Card ${card.ongoing?.department ?? "Primary"} must not become stale when sibling cards write new memories`,
    );
    assert.ok(
      card.log.some(
        (e) =>
          e.person === "System" &&
          e.kind === "settings" &&
          e.text === "Saved learning to Company Memory and Knowledge Base",
      ),
      `Card ${card.ongoing?.department ?? "Primary"} should log saved learning`,
    );
  }
});

test("CEO finish tolerates department-name memory.scope and includes fenced-file build guidance across Planning/Assigned/Review", async () => {
  const lab = new Lab(":memory:");
  const seenPrompts: { state: string; instructions: string }[] = [];

  const invoke: Invoke = async (_provider, prompt) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const { instructions } = parsePrompt(prompt);

    if (
      instructions.includes("Use assign to select one exact employee name") &&
      !instructions.includes("Check current.output") &&
      !instructions.includes("Do the current task")
    ) {
      seenPrompts.push({ state: "Planning", instructions });
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "assign",
          employee: "Daniel",
          task: "Build interactive ROI web app with unit tests in fenced file blocks.",
          criteria: "Includes runnable HTML, JS, and pure-JS unit tests.",
          reason: "Daniel owns Software Delivery.",
        }),
      };
    }

    if (instructions.includes("Do the current task")) {
      seenPrompts.push({ state: "Assigned", instructions });
      return {
        status: "ok",
        tokens: 6,
        text: [
          "# Growth Service Catalog & Scoping App",
          "",
          "```file:scoping-app/index.html",
          "<!doctype html><html lang=\"en\"><head><title>Scoping</title></head><body><main><h1>Scoping</h1></main></body></html>",
          "```",
        ].join("\n"),
      };
    }

    if (instructions.includes("Check current.output")) {
      seenPrompts.push({ state: "Review", instructions });
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "finish",
          reason: "Approved Growth catalog and scoping app draft.",
          memory: {
            title: "Growth service catalog",
            note: "Establish client-specific SEO/AEO/GEO baselines during scoping without guaranteeing rankings.",
            scope: "Growth",
          },
        }),
      };
    }

    return { status: "ok", tokens: 1, text: "Unexpected state" };
  };

  const runner = new Runner(lab, invoke);
  disableLimits(runner, o);
  const desk = new OfficeService(new Conversations(runner));
  setupDeliveryTeam(desk, o);

  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: "Build interactive Client Scoping Web App and Growth catalog",
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    confirm: true,
  });

  await desk.resume(o);

  const cards = desk.list(o);
  assert.equal(cards.length, 1);
  assert.equal(
    cards[0].state,
    "Ready",
    `Card should finish Ready even when memory.scope is a department name like "Growth"; got ${cards[0].state} (${cards[0].reason})`,
  );
  assert.equal(desk.notes.all(o).length, 1, "Normalized department-scoped note should be saved");

  const planningInstr = seenPrompts.find((p) => p.state === "Planning")?.instructions ?? "";
  const assignedInstr = seenPrompts.find((p) => p.state === "Assigned")?.instructions ?? "";
  const reviewInstr = seenPrompts.find((p) => p.state === "Review")?.instructions ?? "";
  assert.ok(planningInstr.includes("```file:scoping-app/index.html"), "Planning prompt should instruct fenced file blocks");
  assert.ok(assignedInstr.includes("IS your writable build channel"), "Assigned prompt should explicitly counter read-only refusal");
  assert.ok(reviewInstr.includes("inspect the actual fenced ```file:<path>"), "Review prompt should instruct checking fenced file blocks");
});
