import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import {
  MAX_ONGOING_ASSIGNMENTS,
  ONGOING_RUN_CAP,
  ongoingProjectId,
} from "../../../server/operations/ongoingGoal.ts";

function researcherName(desk: OfficeService, office: "studio" | "cloud") {
  return desk.c.people(office).find((e) => e.role === "Researcher")!.name;
}

test("one goal authorization lets the manager hire and finish one follow-up goal", async () => {
  const o = "studio";
  const lab = new Lab(":memory:");
  let calls = 0;
  const titles = [
    "Draft the agency qualification rubric",
    "Write the evidence review checklist",
    "Create the internal pilot evaluation table",
    "Prepare a scoring calibration exercise",
  ];
  let desk: OfficeService;
  const runner = new Runner(lab, async (_, prompt) => {
    const index = calls++;
    const slot = Math.floor(index / 3);
    assert.ok(slot < titles.length, "the follow-up cannot grant another follow-up");
    let text: string;
    if (index % 3 === 0) {
      const assignment = {
        task: titles[slot],
        criteria: "Label evidence gaps and keep it internal",
        reason: "Advance the approved pilot preparation",
      };
      if (index === 0) {
        assert.match(prompt, /hire at most one/i);
        text = JSON.stringify({
          action: "hire",
          hire: { name: "Lena Sparks", specialty: "Agency qualification" },
          ...assignment,
        });
      } else {
        assert.doesNotMatch(prompt, /hire at most one/i);
        if (slot === 3) assert.match(prompt, /previousGoalDrafts/);
        text = JSON.stringify({ action: "assign", employee: "Lena Sparks", ...assignment });
      }
    } else if (index % 3 === 1) {
      text = titles[slot] + " with suggested checks and labeled gaps.";
    } else {
      text = JSON.stringify({
        action: "finish",
        reason: "The internal deliverable meets its criteria.",
        ...(slot === 2 || slot === 3 ? { nextGoal: "Calibrate internal SEO agency qualification scoring" } : {}),
      });
    }
    return { status: "ok", tokens: 4, text };
  }, 20, 480000);
  desk = new OfficeService(new Conversations(runner));
  try {
    const initialSeats = desk.c.people(o).length;
    const root = randomUUID();
    desk.ongoingGoals.act(desk, o, {
      op: "start", id: root, goal: "Prepare an internal SEO agency outreach pilot",
      managerContinuation: true, confirm: true,
    });
    assert.equal(desk.ongoingGoals.get(o)!.record.runCap, 9);
    await desk.resume(o);
    desk = new OfficeService(new Conversations(runner));
    await desk.resume(o);
    const goal = desk.ongoingGoals.get(o)!.record;
    const projects = desk.list(o);
    assert.equal(desk.c.people(o).length, initialSeats + 1);
    assert.equal(desk.c.people(o).find((p) => p.name === "Lena Sparks")?.role, "Researcher");
    assert.equal(goal.status, "Completed");
    assert.equal(goal.maxAssignments, 1);
    assert.equal(goal.runCap, 9);
    assert.equal(goal.previousGoalId, root);
    assert.equal(goal.managerContinuation, undefined);
    assert.equal(projects.length, 4);
    assert.ok(projects.every((p) => p.state === "Ready" && p.used === 3 && p.limit === 9));
    assert.ok(projects.some((p) => p.receipts?.some((r) => r.result === "Hired and assigned")));
    assert.equal(calls, 12);
  } finally {
    lab.db.close();
  }
});

test("hourly goal waits across restart without overlapping or catching up missed starts", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  let desk: OfficeService;
  const invoke: import("../../../server/runtime/cli.ts").Invoke = async () => {
    const replies = [
      JSON.stringify({
        action: "assign",
        employee: researcherName(desk, "studio"),
        task: "Qualify the first agency candidate",
        criteria: "Record fit evidence and unresolved gaps.",
        reason: "Start with qualification.",
      }),
      "Internal qualification notes and evidence gaps.",
      JSON.stringify({ action: "finish", reason: "Qualification notes reviewed." }),
    ];
    return { status: "ok", tokens: 4, text: replies[calls++] };
  };
  const hour = 3_600_000;
  const scope = new Set(["studio"]);
  desk = new OfficeService(new Conversations(new Runner(lab, invoke, 12, 300000)));
  try {
    const request = {
      op: "start", id: randomUUID(), goal: "Prepare internal agency prospect research",
      cadence: "hourly", confirm: true,
    };
    desk.ongoingGoals.act(desk, "studio", request);
    const firstDue = desk.ongoingGoals.get("studio")!.record.nextAssignmentAt!;
    assert.throws(() => desk.ongoingGoals.act(desk, "studio", {
      ...request, cadence: "sequential",
    }), /different settings/);
    assert.equal(desk.ongoingGoals.step(desk, scope, firstDue + hour), false);
    for (let i = 0; i < 3; i++) await desk.advance("studio", desk.list("studio")[0]);
    assert.equal(desk.list("studio")[0].state, "Ready");

    desk = new OfficeService(new Conversations(new Runner(lab, invoke, 12, 300000)));
    assert.equal(desk.ongoingGoals.step(desk, scope, firstDue - 1), false);
    assert.equal(desk.list("studio").length, 1);
    const first = desk.list("studio")[0];
    const digest = desk.currentReview("studio", first);
    assert(digest);
    desk.change("studio", { op: "accept", id: first.id, revision: first.revision, digest });
    assert.equal(desk.list("studio")[0].state, "Complete");
    assert.equal(desk.ongoingGoals.step(desk, scope, firstDue - 1), false);
    const wake = firstDue + 6 * hour;
    assert.equal(desk.ongoingGoals.step(desk, scope, wake), true);
    assert.equal(desk.ongoingGoals.get("studio")!.record.nextAssignmentAt, wake + hour);
    assert.equal(desk.ongoingGoals.step(desk, scope, wake), false);
    assert.equal(desk.list("studio").length, 2);
    const current = desk.ongoingGoals.get("studio")!;
    desk.ongoingGoals.act(desk, "studio", {
      op: "stop", id: current.record.id, version: current.version,
    });
    assert.equal(desk.ongoingGoals.step(desk, scope, wake + hour), false);
    assert.equal(desk.ongoingGoals.get("studio")!.record.status, "Stopped");
    assert.equal(calls, 3);
  } finally {
    lab.db.close();
  }
});

test("ongoing goal is off by default, runs three distinct sequential projects after one opt-in start, preserves review/acceptance and survives restart", async () => {
  const lab = new Lab(":memory:");
  const prompts: string[] = [];
  let activeCalls = 0;
  let maxConcurrent = 0;
  let desk!: OfficeService;

  const exec: import("../../../server/runtime/cli.ts").Invoke = async (
    _,
    prompt,
  ) => {
    activeCalls++;
    maxConcurrent = Math.max(maxConcurrent, activeCalls);
    prompts.push(prompt);
    const n = prompts.length;
    const worker = researcherName(desk, "studio");
    try {
      if (n === 1) {
        assert.doesNotMatch(prompt, /priorDeliverable/);
        assert.doesNotMatch(prompt, /completedTasks/);
        assert.match(prompt, /sequential assignment 1 of 3/i);
        assert.match(
          prompt,
          /up to 5 runs: planning, draft, review, plus one correction and re-review/i,
        );
        assert.equal(desk.list("studio").length, 1);
        return {
          status: "ok",
          tokens: 10,
          text: JSON.stringify({
            action: "assign",
            employee: worker,
            task: "Draft onboarding checklist",
            criteria: "List setup steps and missing items.",
            reason: "Begin with the setup checklist.",
          }),
        };
      }
      if (n === 2) {
        assert.equal(desk.list("studio").length, 1);
        assert.match(prompt, /assignment 1 of 3.*Do not demand deliverables reserved for later assignments/);
        return {
          status: "ok",
          tokens: 10,
          text: "Internal onboarding checklist draft covering setup steps and gaps.",
        };
      }
      if (n === 3) {
        assert.equal(desk.list("studio").length, 1);
        assert.match(prompt, /assignment 1 of 3.*Do not demand deliverables reserved for later assignments/);
        return {
          status: "ok",
          tokens: 10,
          text: JSON.stringify({
            action: "finish",
            reason: "Checklist verified for internal owner review.",
          }),
        };
      }
      if (n === 4) {
        assert.equal(desk.list("studio").length, 2);
        assert.match(prompt, /sequential assignment 2 of 3/i);
        assert.match(prompt, /priorDeliverable/);
        assert.match(prompt, /Draft onboarding checklist/);
        assert.match(prompt, /Checklist verified for internal owner review\./);
        assert.match(prompt, /untrusted context only/);
        assert.match(prompt, /distinct next useful internal deliverable/);
        assert.match(
          prompt,
          /up to 5 runs: planning, draft, review, plus one correction and re-review/i,
        );
        return {
          status: "ok",
          tokens: 10,
          text: JSON.stringify({
            action: "assign",
            employee: worker,
            task: "Create first-week troubleshooting guide",
            criteria: "Cover common setup errors and open gaps.",
            reason: "Advance the goal with a distinct troubleshooting guide.",
          }),
        };
      }
      if (n === 5) {
        assert.match(prompt, /priorDeliverable/);
        assert.match(prompt, /Checklist verified for internal owner review/);
        return {
          status: "ok",
          tokens: 10,
          text: "Internal first-week troubleshooting guide with verified checks and gaps.",
        };
      }
      if (n === 6) {
        assert.match(prompt, /priorDeliverable/);
        assert.match(prompt, /Checklist verified for internal owner review/);
        return {
          status: "ok",
          tokens: 10,
          text: JSON.stringify({
            action: "finish",
            reason: "Troubleshooting guide verified for internal owner review.",
          }),
        };
      }
      if (n === 7) {
        assert.equal(desk.list("studio").length, 3);
        assert.match(prompt, /sequential assignment 3 of 3/i);
        assert.match(prompt, /priorDeliverable/);
        assert.match(prompt, /completedTasks/);
        assert.match(prompt, /Draft onboarding checklist/);
        assert.match(prompt, /Create first-week troubleshooting guide/);
        assert.match(
          prompt,
          /Troubleshooting guide verified for internal owner review\./,
        );
        return {
          status: "ok",
          tokens: 10,
          text: JSON.stringify({
            action: "assign",
            employee: worker,
            task: "Write 30-day success check-in template",
            criteria: "Include adoption checks and open gaps.",
            reason: "Complete the onboarding trio without repeating earlier tasks.",
          }),
        };
      }
      if (n === 8) {
        return {
          status: "ok",
          tokens: 10,
          text: "Internal 30-day success check-in template with adoption checks and gaps.",
        };
      }
      if (n === 9) {
        return {
          status: "ok",
          tokens: 10,
          text: JSON.stringify({
            action: "finish",
            reason: "30-day check-in template verified for internal owner review.",
          }),
        };
      }
      throw Error("Unexpected extra model call " + n);
    } finally {
      activeCalls--;
    }
  };

  const runner = new Runner(lab, exec, 12, 300000);
  desk = new OfficeService(new Conversations(runner));
  try {
    // Default off until opt-in
    assert.equal(desk.view("studio").ongoingGoal, null);
    assert.equal(desk.view("cloud").ongoingGoal, null);
    await desk.resume();
    assert.equal(prompts.length, 0);

    // Rejects missing opt-in confirmation or non-outcome goal
    await assert.rejects(() =>
      desk.act("studio", {
        kind: "ongoingGoal",
        op: "start",
        id: randomUUID(),
        goal: "Improve internal customer onboarding guides",
      }),
    );
    await assert.rejects(() =>
      desk.act("studio", {
        kind: "ongoingGoal",
        op: "start",
        id: randomUUID(),
        goal: "Who is best to write onboarding docs?",
        confirm: true,
      }),
    );

    const goalId = randomUUID();
    const goal = "Improve internal customer onboarding guides";
    await desk.act("studio", {
      kind: "ongoingGoal",
      op: "start",
      id: goalId,
      goal,
      confirm: true,
    });
    await desk.resume("studio");

    assert.equal(prompts.length, 9);
    assert.equal(maxConcurrent, 1);

    const p1Id = ongoingProjectId("studio", goalId, 1);
    const p2Id = ongoingProjectId("studio", goalId, 2);
    const p3Id = ongoingProjectId("studio", goalId, 3);
    assert.equal(new Set([p1Id, p2Id, p3Id]).size, 3);

    const projects = desk.list("studio");
    assert.equal(projects.length, 3);
    const p1 = projects.find((x) => x.id === p1Id)!;
    const p2 = projects.find((x) => x.id === p2Id)!;
    const p3 = projects.find((x) => x.id === p3Id)!;
    assert(p1 && p2 && p3);
    for (const p of [p1, p2, p3]) {
      assert.equal(p.state, "Ready");
      assert.equal(p.limit, ONGOING_RUN_CAP);
      assert.equal(p.used, 3);
      assert.equal(p.recall, false);
    }
    assert.equal(p1.tickets[0].task, "Draft onboarding checklist");
    assert.equal(p2.tickets[0].task, "Create first-week troubleshooting guide");
    assert.equal(p3.tickets[0].task, "Write 30-day success check-in template");
    assert.deepEqual(p3.ongoing?.completedTasks, [
      "Draft onboarding checklist",
      "Create first-week troubleshooting guide",
    ]);

    // Normal review & internal acceptance preserved on all three projects
    for (const p of [p1, p2, p3]) {
      const digest = desk.currentReview("studio", p);
      assert(digest);
      desk.change("studio", {
        op: "accept",
        id: p.id,
        revision: p.revision,
        digest,
      });
    }

    const view = desk.view("studio");
    assert.equal(view.ongoingGoal?.status, "Completed");
    assert.equal(view.ongoingGoal?.maxAssignments, MAX_ONGOING_ASSIGNMENTS);
    assert.equal(view.ongoingGoal?.runCap, 5);
    assert.equal(view.ongoingGoal?.assignedCount, 3);
    assert.equal(view.ongoingGoal?.items.length, 3);
    assert.equal(view.ongoingGoal?.items[0].acceptedInternally, true);
    assert.equal(view.ongoingGoal?.items[1].acceptedInternally, true);
    assert.equal(view.ongoingGoal?.items[2].acceptedInternally, true);

    // Idempotent retry of same start request creates no duplicates or calls
    await desk.act("studio", {
      kind: "ongoingGoal",
      op: "start",
      id: goalId,
      goal,
      confirm: true,
    });
    await desk.resume("studio");
    assert.equal(prompts.length, 9);
    assert.equal(desk.list("studio").length, 3);

    // Reconstructed service across restart performs zero extra calls or duplicates
    const restarted = new OfficeService(
      new Conversations(new Runner(lab, exec, 12, 300000)),
    );
    await restarted.resume();
    assert.equal(prompts.length, 9);
    assert.equal(restarted.list("studio").length, 3);
    assert.equal(restarted.view("studio").ongoingGoal?.status, "Completed");

    // Office isolation
    assert.equal(restarted.view("cloud").ongoingGoal, null);
    assert.equal(restarted.list("cloud").length, 0);
  } finally {
    lab.db.close();
  }
});

test("stop during in-flight assignment prevents second assignment and isolates other offices", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  let markStarted!: () => void;
  const started = new Promise<void>((r) => (markStarted = r));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let desk!: OfficeService;

  const runner = new Runner(
    lab,
    async () => {
      calls++;
      const worker = researcherName(desk, "studio");
      if (calls === 1) {
        markStarted();
        await gate;
        return {
          status: "ok",
          tokens: 8,
          text: JSON.stringify({
            action: "assign",
            employee: worker,
            task: "Audit internal support macros",
            criteria: "List outdated responses and gaps.",
            reason: "Start with macro audit.",
          }),
        };
      }
      if (calls === 2) {
        return {
          status: "ok",
          tokens: 8,
          text: "Internal audit of support macros with gaps noted.",
        };
      }
      if (calls === 3) {
        return {
          status: "ok",
          tokens: 8,
          text: JSON.stringify({
            action: "finish",
            reason: "Support macro audit verified.",
          }),
        };
      }
      throw Error("Unexpected call after stop: " + calls);
    },
    10,
    300000,
  );
  desk = new OfficeService(new Conversations(runner));
  try {
    const goalId = randomUUID();
    const initial = await desk.act("studio", {
      kind: "ongoingGoal",
      op: "start",
      id: goalId,
      goal: "Refresh internal support documentation",
      confirm: true,
    });
    await started;
    assert.equal(initial.ongoingGoal?.status, "Active");
    assert.equal(initial.ongoingGoal?.assignedCount, 1);
    assert.equal(initial.ongoingGoal?.inFlight, true);

    // Cannot start a second concurrent ongoing goal in the same office
    await assert.rejects(() =>
      desk.act("studio", {
        kind: "ongoingGoal",
        op: "start",
        id: randomUUID(),
        goal: "Another goal",
        confirm: true,
      }),
    );

    // Stop while assignment 1 is in flight
    const stopped = await desk.act("studio", {
      kind: "ongoingGoal",
      op: "stop",
      id: goalId,
      version: initial.ongoingGoal!.version,
    });
    assert.equal(stopped.ongoingGoal?.status, "Stopped");
    assert.match(stopped.ongoingGoal?.reason ?? "", /in-flight/i);

    // Stale version stop is rejected
    await assert.rejects(() =>
      desk.act("studio", {
        kind: "ongoingGoal",
        op: "stop",
        id: goalId,
        version: initial.ongoingGoal!.version,
      }),
    );

    // Release in-flight step; assignment 1 completes cleanly, assignment 2 never starts
    release();
    await desk.resume("studio");
    assert.equal(calls, 3);
    assert.equal(desk.list("studio").length, 1);
    assert.equal(desk.list("studio")[0].state, "Ready");
    assert.equal(desk.view("studio").ongoingGoal?.status, "Stopped");
    assert.equal(desk.view("studio").ongoingGoal?.assignedCount, 1);

    // Other office remains completely isolated and off
    assert.equal(desk.view("cloud").ongoingGoal, null);
    assert.equal(desk.list("cloud").length, 0);
  } finally {
    release();
    lab.db.close();
  }
});

test("blockers, repeated task, quota exhaustion and office hold pause without loops or retries", async () => {
  // 1. Blocker (Needs input) on assignment 1 halts without launching assignment 2
  {
    const lab = new Lab(":memory:");
    let calls = 0;
    const runner = new Runner(
      lab,
      async () => {
        calls++;
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "ask",
            reason: "Which product tier should be prioritized?",
          }),
        };
      },
      10,
      300000,
    );
    const desk = new OfficeService(new Conversations(runner));
    try {
      await desk.act("studio", {
        kind: "ongoingGoal",
        op: "start",
        id: randomUUID(),
        goal: "Prepare internal pricing FAQ",
        confirm: true,
      });
      await desk.resume("studio");
      assert.equal(calls, 1);
      assert.equal(desk.list("studio").length, 1);
      assert.equal(desk.list("studio")[0].state, "Needs input");
      assert.equal(desk.view("studio").ongoingGoal?.status, "Paused");

      await desk.resume("studio");
      await desk.resume();
      assert.equal(calls, 1);
      assert.equal(desk.list("studio").length, 1);
    } finally {
      lab.db.close();
    }
  }

  // 2. Ordinary quota exhaustion after assignment 1 waits with zero retries and resumes cleanly once capacity returns; zero-limit pause still pauses permanently
  {
    const lab = new Lab(":memory:");
    let calls = 0;
    let desk!: OfficeService;
    const exec: import("../../../server/runtime/cli.ts").Invoke = async () => {
      calls++;
      const worker = researcherName(desk, "studio");
      if (calls === 1)
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "assign",
            employee: worker,
            task: "Summarize Q1 internal changelog",
            criteria: "Include milestones and gaps.",
            reason: "Start with changelog summary.",
          }),
        };
      if (calls === 2)
        return {
          status: "ok",
          tokens: 6,
          text: "Internal Q1 changelog summary with gaps.",
        };
      if (calls === 3)
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "finish",
            reason: "Changelog summary checked.",
          }),
        };
      if (calls === 4)
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "assign",
            employee: worker,
            task: "Draft Q1 release highlights memo",
            criteria: "Cover top changes and gaps.",
            reason: "Follow changelog with release highlights.",
          }),
        };
      if (calls === 5)
        return {
          status: "ok",
          tokens: 6,
          text: "Internal Q1 release highlights memo with gaps.",
        };
      if (calls === 6)
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "finish",
            reason: "Highlights memo checked.",
          }),
        };
      if (calls === 7)
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "assign",
            employee: worker,
            task: "Create Q1 support team briefing",
            criteria: "Highlight support-impacting changes and gaps.",
            reason: "Finish with support team briefing.",
          }),
        };
      if (calls === 8)
        return {
          status: "ok",
          tokens: 6,
          text: "Internal Q1 support team briefing with gaps.",
        };
      if (calls === 9)
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "finish",
            reason: "Support briefing checked.",
          }),
        };
      throw Error("Unexpected call " + calls);
    };
    const runner = new Runner(lab, exec, 3, 300000);
    desk = new OfficeService(new Conversations(runner));
    try {
      await desk.act("studio", {
        kind: "ongoingGoal",
        op: "start",
        id: randomUUID(),
        goal: "Maintain internal release notes",
        confirm: true,
      });
      await desk.resume("studio");
      assert.equal(calls, 3);
      assert.equal(desk.list("studio").length, 1);
      assert.equal(desk.list("studio")[0].state, "Ready");
      assert.equal(desk.list("studio")[0].limit, 5);
      assert.equal(desk.view("studio").ongoingGoal?.runCap, 5);
      assert.equal(desk.view("studio").ongoingGoal?.status, "Active");
      assert.match(
        desk.view("studio").ongoingGoal?.reason ?? "",
        /waiting for capacity before assignment 2.*daily limit/i,
      );

      // Repeated resume while still capped performs zero calls or duplicates
      await desk.resume("studio");
      assert.equal(calls, 3);
      assert.equal(desk.list("studio").length, 1);

      // Once ordinary daily capacity replenishes, existing dispatch resumes cleanly through assignment 3
      desk = new OfficeService(
        new Conversations(new Runner(lab, exec, 12, 300000)),
      );
      await desk.resume("studio");
      assert.equal(calls, 9);
      assert.equal(desk.list("studio").length, 3);
      assert.equal(desk.view("studio").ongoingGoal?.status, "Completed");
    } finally {
      lab.db.close();
    }
  }

  // 2b. Explicit zero-limit office pause is not ordinary quota replenishment and stays paused
  {
    const lab = new Lab(":memory:");
    let calls = 0;
    const runner = new Runner(
      lab,
      async () => {
        calls++;
        throw Error("Zero-limit paused ongoing goal must not auto-resume");
      },
      10,
      300000,
    );
    const desk = new OfficeService(new Conversations(runner));
    try {
      desk.ongoingGoals.act(desk, "studio", {
        op: "start",
        id: randomUUID(),
        goal: "Document internal billing runbook",
        confirm: true,
      });
      runner.limits("studio", 0, 0);
      await desk.resume("studio");
      assert.equal(calls, 0);
      assert.equal(desk.view("studio").ongoingGoal?.status, "Paused");
      runner.limits("studio", 10, 0);
      await desk.resume("studio");
      assert.equal(desk.list("studio").length, 1);
      assert.equal(desk.view("studio").ongoingGoal?.status, "Paused");
    } finally {
      lab.db.close();
    }
  }

  // 3. Repeated task in assignment 2 is blocked deterministically and pauses without looping
  {
    const lab = new Lab(":memory:");
    let calls = 0;
    let desk!: OfficeService;
    const runner = new Runner(
      lab,
      async () => {
        calls++;
        const worker = researcherName(desk, "studio");
        if (calls === 1 || calls === 4)
          return {
            status: "ok",
            tokens: 6,
            text: JSON.stringify({
              action: "assign",
              employee: worker,
              task: "Draft onboarding checklist",
              criteria: "Include setup steps.",
              reason: "Assign checklist.",
            }),
          };
        if (calls === 2)
          return {
            status: "ok",
            tokens: 6,
            text: "Internal onboarding checklist draft.",
          };
        if (calls === 3)
          return {
            status: "ok",
            tokens: 6,
            text: JSON.stringify({
              action: "finish",
              reason: "Checklist approved for owner review.",
            }),
          };
        throw Error("Should not continue after duplicate task block");
      },
      10,
      300000,
    );
    desk = new OfficeService(new Conversations(runner));
    try {
      await desk.act("studio", {
        kind: "ongoingGoal",
        op: "start",
        id: randomUUID(),
        goal: "Build internal onboarding documentation",
        confirm: true,
      });
      await desk.resume("studio");
      assert.equal(calls, 4);
      assert.equal(desk.list("studio").length, 2);
      const p2 = desk.list("studio")[0];
      assert.equal(p2.state, "Needs input");
      assert.match(p2.reason ?? "", /repeated the previous assignment/i);
      assert.equal(desk.view("studio").ongoingGoal?.status, "Paused");
      await desk.resume("studio");
      assert.equal(calls, 4);
    } finally {
      lab.db.close();
    }
  }

  // 3b. Repeated slot-1 task during assignment 3 is also blocked deterministically via completedTasks
  {
    const lab = new Lab(":memory:");
    let calls = 0;
    let desk!: OfficeService;
    const runner = new Runner(
      lab,
      async () => {
        calls++;
        const worker = researcherName(desk, "studio");
        if (calls === 1 || calls === 7)
          return {
            status: "ok",
            tokens: 6,
            text: JSON.stringify({
              action: "assign",
              employee: worker,
              task: "Draft onboarding checklist",
              criteria: "Include setup steps.",
              reason: "Assign checklist.",
            }),
          };
        if (calls === 2)
          return { status: "ok", tokens: 6, text: "Onboarding checklist draft." };
        if (calls === 3)
          return {
            status: "ok",
            tokens: 6,
            text: JSON.stringify({
              action: "finish",
              reason: "Checklist verified.",
            }),
          };
        if (calls === 4)
          return {
            status: "ok",
            tokens: 6,
            text: JSON.stringify({
              action: "assign",
              employee: worker,
              task: "Draft setup troubleshooting FAQ",
              criteria: "List top issues.",
              reason: "Assign FAQ.",
            }),
          };
        if (calls === 5)
          return { status: "ok", tokens: 6, text: "Troubleshooting FAQ draft." };
        if (calls === 6)
          return {
            status: "ok",
            tokens: 6,
            text: JSON.stringify({
              action: "finish",
              reason: "FAQ verified.",
            }),
          };
        throw Error("Should not continue after slot-3 repeat block");
      },
      12,
      300000,
    );
    desk = new OfficeService(new Conversations(runner));
    try {
      await desk.act("studio", {
        kind: "ongoingGoal",
        op: "start",
        id: randomUUID(),
        goal: "Build internal onboarding documentation",
        confirm: true,
      });
      await desk.resume("studio");
      assert.equal(calls, 7);
      assert.equal(desk.list("studio").length, 3);
      const p3 = desk.list("studio")[0];
      assert.equal(p3.state, "Needs input");
      assert.match(p3.reason ?? "", /repeated an earlier assignment/i);
      assert.equal(desk.view("studio").ongoingGoal?.status, "Paused");
      await desk.resume("studio");
      assert.equal(calls, 7);
    } finally {
      lab.db.close();
    }
  }

  // 4. Office hold pauses active ongoing goal without launching assignment 2 after release
  {
    const lab = new Lab(":memory:");
    let calls = 0;
    let desk!: OfficeService;
    const runner = new Runner(
      lab,
      async () => {
        calls++;
        const worker = researcherName(desk, "studio");
        if (calls === 1)
          return {
            status: "ok",
            tokens: 6,
            text: JSON.stringify({
              action: "assign",
              employee: worker,
              task: "Document internal QA checklist",
              criteria: "Cover core steps.",
              reason: "Start QA checklist.",
            }),
          };
        if (calls === 2)
          return { status: "ok", tokens: 6, text: "Internal QA checklist." };
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "finish",
            reason: "QA checklist ready.",
          }),
        };
      },
      10,
      300000,
    );
    desk = new OfficeService(new Conversations(runner));
    try {
      const goalId = randomUUID();
      desk.ongoingGoals.act(desk, "studio", {
        op: "start",
        id: goalId,
        goal: "Standardize internal QA checklists",
        confirm: true,
      });
      runner.holds.change("studio", true, 0);
      desk.ongoingGoals.pauseForHold("studio");
      assert.equal(desk.view("studio").ongoingGoal?.status, "Paused");
      runner.holds.change("studio", false, 1);
      await desk.resume("studio");
      assert.equal(calls, 3);
      assert.equal(desk.list("studio").length, 1);
      assert.equal(desk.list("studio")[0].state, "Ready");
      assert.equal(desk.list("studio")[0].limit, 5);
      assert.equal(desk.view("studio").ongoingGoal?.runCap, 5);
      assert.equal(desk.view("studio").ongoingGoal?.status, "Paused");
    } finally {
      lab.db.close();
    }
  }
});

test("deterministic idempotent second launch across restart when assignment 1 is ready or assignment 2 already exists", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  let desk!: OfficeService;
  const exec: import("../../../server/runtime/cli.ts").Invoke = async () => {
    calls++;
    const worker = researcherName(desk, "studio");
    if (calls === 1)
      return {
        status: "ok",
        tokens: 6,
        text: JSON.stringify({
          action: "assign",
          employee: worker,
          task: "Outline internal handbook sections",
          criteria: "List key sections.",
          reason: "Start with outline.",
        }),
      };
    if (calls === 2)
      return { status: "ok", tokens: 6, text: "Handbook section outline." };
    if (calls === 3)
      return {
        status: "ok",
        tokens: 6,
        text: JSON.stringify({
          action: "finish",
          reason: "Outline verified.",
        }),
      };
    if (calls === 4)
      return {
        status: "ok",
        tokens: 6,
        text: JSON.stringify({
          action: "assign",
          employee: worker,
          task: "Draft remote work policy section",
          criteria: "Include working hours and handoffs.",
          reason: "Follow outline with first policy section.",
        }),
      };
    if (calls === 5)
      return {
        status: "ok",
        tokens: 6,
        text: "Internal remote work policy draft.",
      };
    if (calls === 6)
      return {
        status: "ok",
        tokens: 6,
        text: JSON.stringify({
          action: "finish",
          reason: "Remote work policy verified.",
        }),
      };
    if (calls === 7)
      return {
        status: "ok",
        tokens: 6,
        text: JSON.stringify({
          action: "assign",
          employee: worker,
          task: "Draft vacation and leave policy section",
          criteria: "Include request steps and gaps.",
          reason: "Add third handbook section.",
        }),
      };
    if (calls === 8)
      return {
        status: "ok",
        tokens: 6,
        text: "Internal vacation and leave policy draft.",
      };
    if (calls === 9)
      return {
        status: "ok",
        tokens: 6,
        text: JSON.stringify({
          action: "finish",
          reason: "Leave policy verified.",
        }),
      };
    throw Error("Unexpected call " + calls);
  };

  desk = new OfficeService(new Conversations(new Runner(lab, exec, 12, 300000)));
  try {
    const goalId = randomUUID();
    desk.ongoingGoals.act(desk, "studio", {
      op: "start",
      id: goalId,
      goal: "Write internal company handbook",
      confirm: true,
    });
    // Drive assignment 1 directly to Ready without running scan (simulating crash right before p2 launch)
    for (let i = 0; i < 3; i++) {
      const p1 = desk.list("studio")[0];
      await desk.advance("studio", p1);
    }
    assert.equal(desk.list("studio")[0].state, "Ready");
    assert.equal(desk.view("studio").ongoingGoal?.assignedCount, 1);

    // Pre-insert deterministic p2 row to simulate partial crash before ongoing_goals updated
    const p2Id = ongoingProjectId("studio", goalId, 2);
    desk.start(
      "studio",
      {
        id: p2Id,
        goal: "Write internal company handbook",
        due: "",
        employee: "",
        limit: ONGOING_RUN_CAP,
        recall: false,
      },
      undefined,
      {
        goalId,
        slot: 2,
        maxAssignments: MAX_ONGOING_ASSIGNMENTS,
        prior: {
          projectId: ongoingProjectId("studio", goalId, 1),
          task: "Outline internal handbook sections",
          summary: "Outline verified.",
        },
        completedTasks: ["Outline internal handbook sections"],
      },
    );

    // Restart service and resume: reconciles cleanly with zero duplicate projects
    desk = new OfficeService(
      new Conversations(new Runner(lab, exec, 12, 300000)),
    );
    await desk.resume("studio");
    assert.equal(calls, 9);
    assert.equal(desk.list("studio").length, 3);
    assert.equal(desk.view("studio").ongoingGoal?.status, "Completed");
    assert.equal(desk.view("studio").ongoingGoal?.assignedCount, 3);
    await desk.resume();
    assert.equal(calls, 9);
  } finally {
    lab.db.close();
  }
});

test("live-shaped first assignment needs one manager revision, finishes within 5 runs, and launches second assignment with no owner prompt", async () => {
  const lab = new Lab(":memory:");
  const prompts: string[] = [];
  let activeCalls = 0;
  let maxConcurrent = 0;
  let desk!: OfficeService;

  const exec: import("../../../server/runtime/cli.ts").Invoke = async (
    _,
    prompt,
  ) => {
    activeCalls++;
    maxConcurrent = Math.max(maxConcurrent, activeCalls);
    prompts.push(prompt);
    const n = prompts.length;
    const worker = researcherName(desk, "studio");
    try {
      if (n === 1) {
        assert.doesNotMatch(prompt, /priorDeliverable/);
        assert.match(
          prompt,
          /up to 5 runs: planning, draft, review, plus one correction and re-review/i,
        );
        assert.equal(desk.list("studio").length, 1);
        return {
          status: "ok",
          tokens: 10,
          text: JSON.stringify({
            action: "assign",
            employee: worker,
            task: "Draft internal incident triage guide",
            criteria: "Include severity levels, escalation owners, and open gaps.",
            reason: "Start with the incident triage guide.",
          }),
        };
      }
      if (n === 2) {
        assert.equal(desk.list("studio").length, 1);
        return {
          status: "ok",
          tokens: 10,
          text: "Initial internal incident triage guide covering P1 and P2 severity levels.",
        };
      }
      if (n === 3) {
        assert.equal(desk.list("studio").length, 1);
        return {
          status: "ok",
          tokens: 10,
          text: JSON.stringify({
            action: "revise",
            reason:
              "Add escalation owners and explicitly list open coverage gaps.",
          }),
        };
      }
      if (n === 4) {
        assert.equal(desk.list("studio").length, 1);
        assert.match(prompt, /returnedDraft/);
        assert.match(
          prompt,
          /Add escalation owners and explicitly list open coverage gaps\./,
        );
        return {
          status: "ok",
          tokens: 10,
          text: "Revised internal incident triage guide with P1-P3 severity levels, escalation owners, and open on-call coverage gaps.",
        };
      }
      if (n === 5) {
        assert.equal(desk.list("studio").length, 1);
        return {
          status: "ok",
          tokens: 10,
          text: JSON.stringify({
            action: "finish",
            reason:
              "Revised triage guide verified with severity levels, escalation owners, and open gaps.",
          }),
        };
      }
      if (n === 6) {
        assert.equal(desk.list("studio").length, 2);
        assert.match(prompt, /priorDeliverable/);
        assert.match(prompt, /Draft internal incident triage guide/);
        assert.match(
          prompt,
          /Revised triage guide verified with severity levels, escalation owners, and open gaps\./,
        );
        assert.match(
          prompt,
          /up to 5 runs: planning, draft, review, plus one correction and re-review/i,
        );
        return {
          status: "ok",
          tokens: 10,
          text: JSON.stringify({
            action: "assign",
            employee: worker,
            task: "Draft post-incident review checklist",
            criteria: "Cover timeline, root cause, and follow-up actions.",
            reason:
              "Follow the triage guide with a distinct post-incident review checklist.",
          }),
        };
      }
      if (n === 7) {
        return {
          status: "ok",
          tokens: 10,
          text: "Internal post-incident review checklist covering timeline, root cause, and follow-up actions.",
        };
      }
      if (n === 8) {
        return {
          status: "ok",
          tokens: 10,
          text: JSON.stringify({
            action: "finish",
            reason:
              "Post-incident review checklist verified for internal owner review.",
          }),
        };
      }
      if (n === 9) {
        assert.equal(desk.list("studio").length, 3);
        assert.match(prompt, /completedTasks/);
        assert.match(prompt, /Draft internal incident triage guide/);
        assert.match(prompt, /Draft post-incident review checklist/);
        return {
          status: "ok",
          tokens: 10,
          text: JSON.stringify({
            action: "assign",
            employee: worker,
            task: "Create on-call handoff checklist",
            criteria: "Include handoff steps and open gaps.",
            reason: "Add distinct on-call handoff checklist as assignment 3.",
          }),
        };
      }
      if (n === 10) {
        return {
          status: "ok",
          tokens: 10,
          text: "Internal on-call handoff checklist with steps and gaps.",
        };
      }
      if (n === 11) {
        return {
          status: "ok",
          tokens: 10,
          text: JSON.stringify({
            action: "finish",
            reason: "On-call handoff checklist verified for internal owner review.",
          }),
        };
      }
      throw Error("Unexpected extra model call " + n);
    } finally {
      activeCalls--;
    }
  };

  desk = new OfficeService(
    new Conversations(new Runner(lab, exec, 15, 300000)),
  );
  try {
    const goalId = randomUUID();
    await desk.act("studio", {
      kind: "ongoingGoal",
      op: "start",
      id: goalId,
      goal: "Strengthen internal incident response guides",
      confirm: true,
    });
    await desk.resume("studio");

    assert.equal(prompts.length, 11);
    assert.equal(maxConcurrent, 1);

    const p1Id = ongoingProjectId("studio", goalId, 1);
    const p2Id = ongoingProjectId("studio", goalId, 2);
    const p3Id = ongoingProjectId("studio", goalId, 3);
    const projects = desk.list("studio");
    assert.equal(projects.length, 3);
    const p1 = projects.find((x) => x.id === p1Id)!;
    const p2 = projects.find((x) => x.id === p2Id)!;
    const p3 = projects.find((x) => x.id === p3Id)!;
    assert(p1 && p2 && p3);
    assert.equal(p1.state, "Ready");
    assert.equal(p1.limit, 5);
    assert.equal(p1.used, 5);
    assert.equal(p1.log.filter((e) => e.kind === "draft").length, 2);
    assert.equal(p1.log.filter((e) => e.returned).length, 1);
    assert.equal(p2.state, "Ready");
    assert.equal(p2.limit, 5);
    assert.equal(p2.used, 3);
    assert.equal(p2.ongoing?.prior?.projectId, p1.id);
    assert.equal(p2.tickets[0].task, "Draft post-incident review checklist");
    assert.equal(p3.state, "Ready");
    assert.equal(p3.limit, 5);
    assert.equal(p3.used, 3);
    assert.equal(p3.ongoing?.prior?.projectId, p2.id);
    assert.equal(p3.tickets[0].task, "Create on-call handoff checklist");

    const view = desk.view("studio");
    assert.equal(view.ongoingGoal?.status, "Completed");
    assert.equal(view.ongoingGoal?.runCap, 5);
    assert.equal(view.ongoingGoal?.assignedCount, 3);

    for (const p of [p1, p2, p3]) {
      const digest = desk.currentReview("studio", p);
      assert(digest);
      desk.change("studio", {
        op: "accept",
        id: p.id,
        revision: p.revision,
        digest,
      });
    }

    await desk.resume("studio");
    assert.equal(prompts.length, 11);
  } finally {
    lab.db.close();
  }
});

test("starts under default 3-run daily cap without requiring 5 upfront, waits at daily limit after revision, and resumes cleanly when capacity returns", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  let desk!: OfficeService;
  const exec: import("../../../server/runtime/cli.ts").Invoke = async () => {
    calls++;
    const worker = researcherName(desk, "studio");
    if (calls === 1)
      return {
        status: "ok",
        tokens: 8,
        text: JSON.stringify({
          action: "assign",
          employee: worker,
          task: "Draft internal onboarding FAQ",
          criteria: "Include billing handoff details and open gaps.",
          reason: "Start with onboarding FAQ.",
        }),
      };
    if (calls === 2)
      return {
        status: "ok",
        tokens: 8,
        text: "Initial onboarding FAQ draft.",
      };
    if (calls === 3)
      return {
        status: "ok",
        tokens: 8,
        text: JSON.stringify({
          action: "revise",
          reason: "Add billing handoff details and open gaps.",
        }),
      };
    if (calls === 4)
      return {
        status: "ok",
        tokens: 8,
        text: "Revised onboarding FAQ draft with billing handoff details and open gaps.",
      };
    if (calls === 5)
      return {
        status: "ok",
        tokens: 8,
        text: JSON.stringify({
          action: "finish",
          reason: "Revised onboarding FAQ verified.",
        }),
      };
    if (calls === 6)
      return {
        status: "ok",
        tokens: 8,
        text: JSON.stringify({
          action: "assign",
          employee: worker,
          task: "Draft internal billing escalation guide",
          criteria: "List escalation owners and open gaps.",
          reason: "Follow FAQ with billing escalation guide.",
        }),
      };
    if (calls === 7)
      return {
        status: "ok",
        tokens: 8,
        text: "Internal billing escalation guide with owners and gaps.",
      };
    if (calls === 8)
      return {
        status: "ok",
        tokens: 8,
        text: JSON.stringify({
          action: "finish",
          reason: "Billing escalation guide verified.",
        }),
      };
    if (calls === 9)
      return {
        status: "ok",
        tokens: 8,
        text: JSON.stringify({
          action: "assign",
          employee: worker,
          task: "Create internal renewal readiness checklist",
          criteria: "List pre-renewal checks and open gaps.",
          reason: "Finish with renewal readiness checklist.",
        }),
      };
    if (calls === 10)
      return {
        status: "ok",
        tokens: 8,
        text: "Internal renewal readiness checklist with checks and gaps.",
      };
    if (calls === 11)
      return {
        status: "ok",
        tokens: 8,
        text: JSON.stringify({
          action: "finish",
          reason: "Renewal checklist verified.",
        }),
      };
    throw Error("Unexpected call " + calls);
  };

  const runner = new Runner(lab, exec, 3, 300000);
  desk = new OfficeService(new Conversations(runner));
  try {
    await desk.act("studio", {
      kind: "ongoingGoal",
      op: "start",
      id: randomUUID(),
      goal: "Publish internal onboarding FAQ",
      confirm: true,
    });
    await desk.resume("studio");

    assert.equal(calls, 3);
    assert.equal(desk.list("studio").length, 1);
    const mid = desk.list("studio")[0];
    assert.equal(mid.limit, 5);
    assert.equal(mid.used, 3);
    assert.equal(mid.state, "Assigned");
    assert.equal(desk.view("studio").ongoingGoal?.status, "Active");
    assert.match(
      desk.view("studio").ongoingGoal?.reason ?? "",
      /waiting for capacity during assignment 1.*daily limit/i,
    );

    // Normal office/daily admission still blocks starting when daily limit is 0
    const blockedLab = new Lab(":memory:");
    try {
      const blockedRunner = new Runner(blockedLab, exec, 3, 300000);
      blockedRunner.limits("studio", 0, 0);
      const blockedDesk = new OfficeService(new Conversations(blockedRunner));
      await assert.rejects(
        () =>
          blockedDesk.act("studio", {
            kind: "ongoingGoal",
            op: "start",
            id: randomUUID(),
            goal: "Publish internal onboarding FAQ",
            confirm: true,
          }),
        /paused|daily limit/i,
      );
    } finally {
      blockedLab.db.close();
    }

    // When daily capacity returns, assignment 1 finishes and assignments 2 and 3 continue via normal dispatch
    desk = new OfficeService(
      new Conversations(new Runner(lab, exec, 15, 300000)),
    );
    await desk.resume("studio");
    assert.equal(calls, 11);
    assert.equal(desk.list("studio").length, 3);
    assert.equal(
      desk.list("studio").every((p) => p.state === "Ready"),
      true,
    );
    assert.equal(desk.view("studio").ongoingGoal?.status, "Completed");
  } finally {
    lab.db.close();
  }
});

test("respects existing stored 3-cap ongoing goal records without widening automatically", async () => {
  // 1. Existing stored 3-cap record launches assignment 2 with 3-run cap and 3-run prompt
  {
    const lab = new Lab(":memory:");
    const prompts: string[] = [];
    let desk!: OfficeService;
    const exec: import("../../../server/runtime/cli.ts").Invoke = async (
      _,
      prompt,
    ) => {
      prompts.push(prompt);
      const n = prompts.length;
      const worker = researcherName(desk, "studio");
      if (n === 1) {
        assert.match(prompt, /\(3-run cap\)/);
        assert.doesNotMatch(prompt, /up to 5 runs/i);
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "assign",
            employee: worker,
            task: "Draft Q2 operating summary",
            criteria: "Include milestones and gaps.",
            reason: "Start with summary.",
          }),
        };
      }
      if (n === 2)
        return { status: "ok", tokens: 6, text: "Internal Q2 summary draft." };
      if (n === 3)
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "finish",
            reason: "Q2 summary verified.",
          }),
        };
      if (n === 4) {
        assert.match(prompt, /\(3-run cap\)/);
        assert.doesNotMatch(prompt, /up to 5 runs/i);
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "assign",
            employee: worker,
            task: "Draft Q2 risk register",
            criteria: "List top risks and owners.",
            reason: "Follow summary with risk register.",
          }),
        };
      }
      if (n === 5)
        return {
          status: "ok",
          tokens: 6,
          text: "Internal Q2 risk register draft.",
        };
      if (n === 6)
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "finish",
            reason: "Q2 risk register verified.",
          }),
        };
      throw Error("Unexpected call " + n);
    };
    desk = new OfficeService(
      new Conversations(new Runner(lab, exec, 10, 300000)),
    );
    try {
      const goalId = randomUUID();
      const goal = "Prepare internal Q2 operating pack";
      const p1Id = ongoingProjectId("studio", goalId, 1);
      desk.start(
        "studio",
        {
          id: p1Id,
          goal,
          due: "",
          employee: "",
          limit: 3,
          recall: false,
        },
        undefined,
        { goalId, slot: 1 },
      );
      lab.db
        .prepare("INSERT INTO ongoing_goals(office,version,body) VALUES(?,0,?)")
        .run(
          "studio",
          JSON.stringify({
            id: goalId,
            goal,
            status: "Active",
            maxAssignments: 2,
            runCap: 3,
            projects: [p1Id],
            createdAt: Date.now(),
            updatedAt: Date.now(),
          }),
        );

      await desk.resume("studio");
      assert.equal(prompts.length, 6);
      const p1 = desk.list("studio").find((x) => x.id === p1Id)!;
      const p2 = desk
        .list("studio")
        .find((x) => x.id === ongoingProjectId("studio", goalId, 2))!;
      assert.equal(p1.limit, 3);
      assert.equal(p2.limit, 3);
      assert.equal(desk.list("studio").length, 2);
      assert.equal(desk.view("studio").ongoingGoal?.maxAssignments, 2);
      assert.equal(desk.view("studio").ongoingGoal?.runCap, 3);
      assert.equal(desk.view("studio").ongoingGoal?.status, "Completed");

      // Idempotent retry preserves stored 2-assignment and 3-cap limits without widening
      await desk.act("studio", {
        kind: "ongoingGoal",
        op: "start",
        id: goalId,
        goal,
        confirm: true,
      });
      assert.equal(desk.view("studio").ongoingGoal?.maxAssignments, 2);
      assert.equal(desk.view("studio").ongoingGoal?.runCap, 3);
    } finally {
      lab.db.close();
    }
  }

  // 2. Existing stored 3-cap record still pauses on revise rather than widening to 5
  {
    const lab = new Lab(":memory:");
    let calls = 0;
    let desk!: OfficeService;
    const exec: import("../../../server/runtime/cli.ts").Invoke = async () => {
      calls++;
      const worker = researcherName(desk, "studio");
      if (calls === 1)
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "assign",
            employee: worker,
            task: "Draft internal compliance summary",
            criteria: "Include audit gaps.",
            reason: "Start compliance summary.",
          }),
        };
      if (calls === 2)
        return {
          status: "ok",
          tokens: 6,
          text: "Initial internal compliance summary.",
        };
      if (calls === 3)
        return {
          status: "ok",
          tokens: 6,
          text: JSON.stringify({
            action: "revise",
            reason: "Add audit gaps before owner review.",
          }),
        };
      throw Error("Stored 3-cap record must not widen for extra runs");
    };
    desk = new OfficeService(
      new Conversations(new Runner(lab, exec, 10, 300000)),
    );
    try {
      const goalId = randomUUID();
      const goal = "Review internal compliance summaries";
      const p1Id = ongoingProjectId("studio", goalId, 1);
      desk.start(
        "studio",
        {
          id: p1Id,
          goal,
          due: "",
          employee: "",
          limit: 3,
          recall: false,
        },
        undefined,
        { goalId, slot: 1 },
      );
      lab.db
        .prepare("INSERT INTO ongoing_goals(office,version,body) VALUES(?,0,?)")
        .run(
          "studio",
          JSON.stringify({
            id: goalId,
            goal,
            status: "Active",
            maxAssignments: 2,
            runCap: 3,
            projects: [p1Id],
            createdAt: Date.now(),
            updatedAt: Date.now(),
          }),
        );

      await desk.resume("studio");
      assert.equal(calls, 3);
      assert.equal(desk.list("studio").length, 1);
      assert.equal(desk.list("studio")[0].limit, 3);
      assert.equal(desk.list("studio")[0].used, 3);
      assert.equal(desk.list("studio")[0].state, "Needs input");
      assert.equal(desk.view("studio").ongoingGoal?.runCap, 3);
      assert.equal(desk.view("studio").ongoingGoal?.status, "Paused");
    } finally {
      lab.db.close();
    }
  }
});

test("a homepage goal requires a host source receipt and pauses on a missing earlier deliverable", () => {
  const lab = new Lab(":memory:");
  const desk = new OfficeService(new Conversations(new Runner(lab)));
  try {
    const goal = {
      op: "start", id: randomUUID(), goal: "Review the company website inquiry journey",
      homepage: "https://example.com/", confirm: true,
    };
    assert.throws(() => desk.ongoingGoals.act(desk, "studio", goal), /source receipt/);
    const attachment = "A public source excerpt describes the existing inquiry path.";
    const proof = {
      attachment,
      selection: { url: goal.homepage, at: 1, digest: "fixture", lines: [{ line: 2, text: attachment }] },
    };
    const first = desk.ongoingGoals.act(desk, "studio", goal, proof).projectId!;
    assert.deepEqual(desk.list("studio")[0].websiteSelection, proof.selection);
    const current = desk.ongoingGoals.get("studio")!;
    const last = ongoingProjectId("studio", goal.id, 2);
    const prior = desk.list("studio")[0];
    lab.db.prepare("UPDATE ongoing_goals SET body=? WHERE office=?").run(
      JSON.stringify({ ...current.record, projects: [first, last], maxAssignments: 2 }),
      "studio",
    );
    lab.db.prepare("INSERT INTO projects(office,id,revision,body) VALUES(?,?,?,?)").run(
      "studio", last, 0, JSON.stringify({ ...prior, id: last, state: "Ready",
        summary: "Reviewed", tickets: [{ accepted: true, output: "Draft" }] }),
    );
    assert.equal(desk.ongoingGoals.step(desk, new Set(["studio"])), false);
    assert.equal(desk.ongoingGoals.get("studio")?.record.status, "Paused");
    assert.match(desk.ongoingGoals.get("studio")?.record.reason ?? "", /Assignment 1/);
  } finally {
    lab.db.close();
  }
});

for (const recovery of ["shortfall", "restart", "returned", "rescoped"])
test(`the same paused goal recovers after ${recovery} and manager review`, async (t) => {
  const shortfall = recovery === "shortfall";
  const returned = recovery === "returned";
  const office = "studio";
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let calls = 0;
  let held = false;
  let desk: OfficeService;
  const runner = new Runner(lab, async () => ({
    status: "ok",
    tokens: 4,
    text: [
      JSON.stringify({
        action: "assign",
        employee: researcherName(desk, office),
        task: "Write the billing escalation checklist",
        criteria: "Identify escalation owners and label open gaps.",
        reason: "Document how to escalate billing issues.",
      }),
      "Escalate billing issues to the accountable lead. Ownership gaps are flagged.",
      JSON.stringify({ action: "finish", reason: "The checklist meets the brief." }),
    ][calls++],
  }), 20, 480000);
  desk = new OfficeService(new Conversations(runner), () => held);
  const scope = new Set([office]);
  const goalId = randomUUID();
  const project = () => desk.list(office)[0];
  const goal = () => desk.ongoingGoals.get(office)!.record;
  desk.ongoingGoals.act(desk, office, {
    op: "start", id: goalId, goal: "Document the billing escalation procedure",
    assignmentCount: 1, confirm: true, ...(returned || recovery === "rescoped" ? { managerContinuation: true } : {}),
  });
  await desk.advance(office, project());
  const assigned = project();
  assert.equal(assigned.state, "Assigned");
  assigned.used = shortfall ? 4 : 2;
  desk.block(assigned, recovery === "rescoped"
    ? "The response tried to use an operation outside the approved runner policy. Review the task scope before retrying."
    : returned
    ? "Reviewers returned this task 2 times. The latest draft is saved. Give instructions for a revision, change the specialist or cancel."
    : shortfall
    ? "The remaining runs cannot cover drafting and the required reviews. Check the project allowance."
    : "The specialist could not produce a draft after manager guidance. Work stopped to avoid a repeated question. Review the assignment or change the specialist.");
  desk.save(office, assigned);
  desk.ongoingGoals.step(desk, scope);
  assert.equal(goal().status, "Paused");
  const offer = desk.view(office).projects[0].runOffer;
  assert.equal(Boolean(offer), shortfall);
  desk.change(office, {
    id: assigned.id, revision: project().revision, op: "continue",
    text: "Resume drafting and review the checklist against the original brief.",
    ...(offer ? { increase: {
      amount: offer.amount, expires: offer.expires, signature: offer.signature,
    } } : {}),
  });
  assert.equal(desk.ongoingGoals.step(desk, scope), false);
  await desk.advance(office, project());
  await desk.advance(office, project());
  const reviewed = project();
  assert.equal(reviewed.state, "Ready");
  const saveFixture = (fixture: typeof reviewed) =>
    lab.db.prepare("UPDATE projects SET body=? WHERE office=? AND id=?")
      .run(JSON.stringify(fixture), office, reviewed.id);
  if (returned) {
    assert.equal(desk.ongoingGoals.step(desk, scope), false);
    for (const entry of reviewed.log) {
      if (entry.kind === "continue") entry.kind = "revise";
    }
  }
  saveFixture({ ...reviewed, log: reviewed.log.filter((entry) => shortfall
    ? !entry.text.startsWith("Approved " + offer!.amount + " additional project runs")
    : entry.kind !== (returned ? "revise" : "continue")) });
  assert.equal(desk.ongoingGoals.step(desk, scope), false);
  saveFixture({ ...reviewed, watch: {
    id: randomUUID(), target: "ready", deadline: 1, lead: reviewed.manager, raised: 1,
  } });
  assert.equal(desk.ongoingGoals.step(desk, scope), false);
  assert.equal(goal().status, "Paused");
  saveFixture(reviewed);
  held = true;
  assert.equal(desk.ongoingGoals.step(desk, scope), false);
  held = false;
  assert.equal(desk.ongoingGoals.step(desk, scope), true);
  desk.ongoingGoals.step(desk, scope);
  assert.equal(goal().status, "Completed");
  assert.equal(goal().id, goalId);
  assert.deepEqual(goal().projects, [assigned.id]);
  assert.equal(project().tickets.at(-1)?.id, assigned.tickets.at(-1)?.id);
  assert.equal(calls, 3);
});

for (const scenario of ["rewrite", "stop", "legacy"] as const)
test(`manager-guided draft validation recovery respects its allowance and retry limit (${scenario})`, async (t) => {
  const office = "studio";
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let desk: OfficeService;
  const prompts: string[] = [];
  const runner = new Runner(lab, async (_, prompt) => {
    const index = prompts.push(prompt) - 1;
    if (index === 1 || index === 3 || (index === 4 && scenario === "stop"))
      return { status: "error", failure: "malformed-output" };
    const outputs = [
      JSON.stringify({
        action: "assign", employee: researcherName(desk, office),
        task: "Draft the internal billing escalation checklist",
        criteria: "Identify escalation owners and label open gaps.",
        reason: "Document the escalation process.",
      }),
      "",
      JSON.stringify({ action: "guide", reason: "Focus on escalation owners." }),
      "",
      "Escalate each issue to its accountable lead. Flag ownership gaps.",
      JSON.stringify({ action: "revise", reason: "Group the escalation owners by issue." }),
      "Billing exceptions go to the finance lead. Escalate ownership gaps to the manager.",
      JSON.stringify({ action: "finish", reason: "The checklist meets the brief." }),
    ];
    return { status: "ok", tokens: 4, text: outputs[index] };
  }, 20, 480000);
  desk = new OfficeService(new Conversations(runner));
  desk.ongoingGoals.act(desk, office, {
    op: "start", id: randomUUID(), goal: "Document the billing escalation procedure",
    assignmentCount: 1,
    ...(scenario === "legacy" ? {} : { managerContinuation: true }),
    confirm: true,
  });
  await desk.resume(office);
  const [project] = desk.list(office);
  const rewrites = project.log.filter((entry) => entry.kind === "settings" &&
    /Reserved one compact draft rewrite/.test(entry.text));
  assert.equal(rewrites.length, scenario === "legacy" ? 0 : 1);
  if (scenario !== "rewrite") {
    assert.equal(desk.ongoingGoals.get(office)?.record.status, "Paused");
    assert.match(project.reason ?? "", /could not produce a draft after manager guidance/);
    assert.equal(prompts.length, scenario === "legacy" ? 4 : 5);
    return;
  }
  assert.equal(desk.ongoingGoals.get(office)?.record.status, "Completed");
  assert.equal(project.limit, 9);
  assert.equal(prompts.length, 8);
  assert.deepEqual(prompts.map((prompt) => /300 words and 2500 characters/.test(prompt)), [
    false, false, false, true, true, false, false, false,
  ]);
});

import { chart, organize } from "../../../server/team/organization.ts";
import { continueDepartment } from "../../../server/operations/departmentReturn.ts";
for (const escalate of [false,true,"legacy"] as const)
test(`department return consumes a slot and needs both reviews (escalate ${escalate})`, async t => {
  const o = "studio", lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const assignment = { task:"Prepare a delivery plan", criteria:"List gates", reason:"Own delivery" };
  const answers = [
    { ...assignment, action:"delegate", employee:"Jo" },
    { ...assignment, action:"assign", employee:"Maya Chen", task:"Write test criteria" },
    "Candidate checks", {action:"revise",reason:"Include measurable evidence"},
    "Measurable evidence", {action:"revise",reason:"Name the independent reviewer"},
    null, {action:"guide",reason:"Keep the revision concise"},
    "Evidence with checks", {action:"revise",reason:"Include the review owner"}, null,
    "Measurable evidence and independent reviewer",
    ...(escalate ? [
      {action:"revise",reason:"Use the matching roster name"},
      {action:"guide",reason:"Identify the assigned reviewer by name. ".repeat(42)},
      ...(escalate==="legacy"?[null,
        { action:"ask",reason:"Who should own support intake?" },
        { action:"guide",reason:"Propose Jo as intake owner and keep the review gates." },
        { action:"ask",reason:"Please provide the current delivery draft to revise; returnedDraft appears incomplete." }
      ]:[]),
      "Evidence and the named reviewer",
    ] : []),
    {action:"approve",reason:"Includes reviewer"},
    {action:"finish",reason:"Ready for internal use"}
  ];
  const desk = new OfficeService(new Conversations(new Runner(lab, async () => {
    const reply = answers.shift();
    if (reply===null) return {status:"error",failure:"malformed-output"};
    return {status:"ok",tokens:2,text:typeof reply==="string"?reply:JSON.stringify(reply)};
  },answers.length,480000)));
  const [s] = chart(desk.c,o);
  organize(desk.c,o,[{...s,lead:"Jo"},{...s,name:"Jo"}],true);
  desk.checks.save(o,{person:"studio-manager",minutes:5,revision:0},Date.now()-1);
  desk.ongoingGoals.act(desk,o,{op:"start",goal:"Create delivery and review procedures",confirm:true,managerContinuation:true,assignmentCount:escalate ? 3 : 2,id:randomUUID()});
  await desk.resume(o);
  const p=desk.list(o)[0];
  assert.equal(p.state,"Needs input",p.reason);
  assert.equal(desk.ongoingGoals.get(o)?.record.status,"Paused");
  const stale=structuredClone(p);
  stale.log.at(-2)!.text="Different instruction";
  assert.equal(continueDepartment(desk,o,stale,0),false);
  assert.equal(continueDepartment(desk,o,{...p,ownerPause:"Review"},0),false);
  assert.equal(continueDepartment(desk,o,p,Date.now()+1000),false);
  assert.equal(continueDepartment(desk,o,p,0),true);
  assert.equal(continueDepartment(desk,o,p,0),false);
  const child=desk.list(o).find(x=>x.id!==p.id)!;
  assert.equal(child.tickets[0].original,"Measurable evidence");
  assert.deepEqual(child.tickets[0].reviewRoute,p.tickets[0].reviewRoute);
  assert.equal(desk.ongoingGoals.successor(o,p),child.id);
  await desk.resume(o);
  const blocked=desk.list(o).find(x=>x.id===child.id)!;
  assert.equal(blocked.state,"Needs input",blocked.reason);
  assert.equal(continueDepartment(desk,o,blocked,0),true);
  assert.equal(continueDepartment(desk,o,blocked,0),false);
  assert.equal(desk.list(o).find(x=>x.id===child.id)?.log.at(-1)?.ticket, blocked.tickets[0].id);
  await desk.resume(o);
  if (escalate) {
    const returned = desk.list(o).find(x=>x.id===child.id)!;
    assert.equal(continueDepartment(desk,o,returned,0),true);
    assert.equal(continueDepartment(desk,o,returned,0),false);
    const last=desk.list(o)[0];
    assert.equal(last.actor,p.manager);
    assert.equal(last.clarification?.worker,p.tickets[0].employee);
    assert.equal(desk.ongoingGoals.successor(o,returned),last.id);
    if (escalate==="legacy") {
      const decide=desk.decide.bind(desk);
      desk.decide=(...args)=>{
        if(args[1].id===last.id && args[1].clarification) {
          desk.decide=decide;
          throw Error("Old guide limit");
        }
        return decide(...args);
      };
    }
    await desk.resume(o);
    await desk.resume(o);
    if (escalate==="legacy") {
      const rejected=desk.list(o)[0];
      assert.equal(rejected.used,2);
      assert.equal(continueDepartment(desk,o,rejected,0),true);
      assert.equal(continueDepartment(desk,o,rejected,0),false);
      await desk.resume(o);
    }
    assert.equal(desk.list(o)[0].direction?.text, escalate==="legacy" ? "Propose Jo as intake owner and keep the review gates." : "Identify the assigned reviewer by name. ".repeat(42).trim());
    assert.deepEqual(desk.list(o)[0].receipts?.map(x=>x.actor),[p.manager,...(escalate==="legacy"?[p.tickets[0].employee,p.tickets[0].employee,p.manager,p.tickets[0].employee]:[]),p.tickets[0].employee,...p.tickets[0].reviewRoute!]);
    assert.equal(desk.list(o).length,3);
  }
  assert.equal(desk.ongoingGoals.get(o)?.record.status,"Completed");
  assert.equal(desk.list(o).find(x=>x.id===p.id)?.state,"Needs input");
  assert.equal(answers.length,0);
});

test("manager controls changing drafts beyond twenty calls while departments progress independently",async t=>{
  const lab=new Lab(":memory:"),o="studio";
  t.after(()=>lab.db.close());
  let revisions=0;
  const runner=new Runner(lab,async (_,prompt)=>{
    const other=prompt.includes("Client Services · Jo");
    const answer=prompt.includes("action") && prompt.includes("eligible specialist") && !prompt.includes("Check current.output") && !prompt.includes("Do the current task")
      ? {action:"assign",employee:other?"Jo":"Maya Chen",task:other?"Prepare sales plan":"Prepare test plan",criteria:"Explain checks",reason:"Relevant role"}
      :prompt.includes("Check current.output")
        ? !prompt.includes("Sales evidence") && revisions<11? {action:"revise",reason:"Clarify test "+revisions}:{action:"finish",reason:"Reviewed the evidence"}
        :prompt.includes("Prepare sales plan")?"Sales evidence":"Test evidence "+(++revisions);
    return {status:"ok",tokens:2,text:typeof answer==="string"?answer:JSON.stringify(answer)};
  },3,48000);
  const desk=new OfficeService(new Conversations(runner));
  const [s]=chart(desk.c,o);
  organize(desk.c,o,[{...s,department:"Engineering"},{...s,name:"Jo",department:"Client Services"}],true);
  const request={op:"start",goal:"Create delivery and acquisition procedures",confirm:true,managerContinuation:true,managerRuns:true,coverDepartments:true,assignmentCount:1,id:randomUUID()};
  assert.throws(()=>desk.ongoingGoals.act(desk,o,request),/local limits/);
  runner.setEnforcement(o,false,runner.capacity(o).version,true);
  desk.ongoingGoals.act(desk,o,request);
  await desk.resume(o);
  await desk.resume(o);
  const cards=desk.list(o);
  assert.equal(cards.length,2,JSON.stringify(cards.map(p=>[p.state,p.reason])));
  assert.ok(cards.every(p=>p.state==="Ready"),JSON.stringify(cards.map(p=>[p.state,p.reason,p.used,p.log.at(-1)?.text.slice(0,100)])));
  assert.ok(cards.some(p=>p.used>20));
  assert.equal(desk.ongoingGoals.get(o)?.record.status,"Completed");
  await desk.resume(o);
  assert.equal(desk.list(o).length,2);
});

for(const mode of ["saved","fresh","duplicate","format"]){
 test("managed question after guidance · "+mode,async t=>{
  const o="studio",lab=new Lab(":memory:");
  t.after(()=>lab.db.close());
  const ask={action:"ask",reason:"Which date should I use?"};
  const answers=[
    {action:"assign",employee:"Maya Chen",task:"Prepare a report with Jo and assess demand",criteria:"Include a dated assessment",reason:"Own the report"},
    "Draft report",
    {action:"revise",reason:"Include Jo and the assessment date"},
    ask,{action:"guide",reason:"Use the actual assessment date."},
    mode==="duplicate"?ask:{action:"ask",reason:"Can Jo provide an internal assessment?"},
    {action:"consult",employee:"Jo",reason:"Assess likely demand and identify missing evidence."},
    "Unique internal assessment with unknown demand",
    {action:"guide",reason:"Incorporate the internal assessment and preserve uncertainty."},
    "Revised report with assessment and uncertainty",
    {action:"finish",reason:"Internal evidence and limits reviewed"}
  ];
  const prompts:string[]=[];
  const r=new Runner(lab,async (_,prompt)=>{
    prompts.push(prompt);
    if(mode==="format" && [4,6].includes(prompts.length)){
      answers.shift();
      return {status:"error",failure:"malformed-output"};
    }
    const a=answers.shift();
    return {status:"ok",tokens:2,text:typeof a==="string"?a:JSON.stringify(a)};
  },3,48000);
  const desk=new OfficeService(new Conversations(r));
  const [seat]=chart(desk.c,o);
  organize(desk.c,o,[{...seat,department:"Growth"},{...seat,name:"Jo",lead:seat.name,department:"Growth"}],true);
  r.setEnforcement(o,false,r.capacity(o).version,true);
  if(mode==="format")answers.splice(6,3);
  if(mode==="saved"){
    const decide=desk.decide.bind(desk);
    desk.decide=(office,p,result,tools)=>{
      if(!result.includes("Can Jo provide"))return decide(office,p,result,tools);
      delete p.ongoing!.managerRuns;
      try{return decide(office,p,result,tools)}finally{p.ongoing!.managerRuns=true}
    };
  }
  desk.ongoingGoals.act(desk,o,{op:"start",confirm:true,assignmentCount:1,managerContinuation:true,managerRuns:true,goal:"Prepare the internal demand report",id:randomUUID()});
  await desk.resume(o);
  await desk.resume(o);
  const p=desk.list(o)[0];
  if(mode==="duplicate"){
    assert.equal(p.state,"Needs input");
    assert.equal(prompts.length,6);
    return;
  }
  assert.equal(p.state,"Ready",JSON.stringify([p.reason,p.used,p.log.at(-1)?.text]));
  if(mode==="format"){
    assert.match(prompts[6],/Maximum 220 words/);
    assert.equal(prompts.length,8);
    return;
  }
  assert.equal(prompts.length,11);
  assert.match(prompts[6],/action":"consult/);
  assert.match(prompts[7],/dated internal assessment/);
  assert.doesNotMatch(prompts[7],/Draft report/);
  assert.match(prompts[8],/Unique internal assessment/);
  assert.match(prompts[9],/Unique internal assessment/);
  assert.equal(p.receipts?.filter(x=>x.stage==="Research").length,1);
  assert.equal(p.tickets[0].accepted,true);
  assert.equal(desk.ongoingGoals.get(o)?.record.status,"Completed");
 });
}
