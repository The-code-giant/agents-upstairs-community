import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  agyCatalog,
  agyInferenceArgs,
  discoverAgyAgents,
  isAgyModel,
  parseAgyOutcome,
  resolveAgyTarget,
} from "../../../server/runtime/agyCli.ts";
import { invokeWith } from "../../../server/runtime/cli.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";

test("resolveAgyTarget and agyInferenceArgs map Helium models and local AGY agents safely", () => {
  assert.equal(isAgyModel("agy-gemini-helium"), true);
  assert.equal(isAgyModel("agy-agent-whale-deal-director"), true);
  assert.equal(isAgyModel("gpt-5.4-mini"), false);

  assert.deepEqual(
    resolveAgyTarget({ model: "agy-gemini-helium", effort: "medium" }),
    { modelId: "gemini-helium-medium" },
  );
  assert.deepEqual(
    resolveAgyTarget({
      model: "agy-agent-paid-ads-media-buyer",
      effort: "high",
    }),
    {
      modelId: "gemini-helium-high",
      agent: "paid-ads-media-buyer",
    },
  );

  const internalArgs = agyInferenceArgs(
    { model: "agy-agent-whale-deal-director", effort: "low" },
    false,
    "Draft a B2B offer",
    115,
  );
  assert.ok(internalArgs.includes("gemini-helium-low"));
  assert.ok(internalArgs.includes("--agent"));
  assert.ok(internalArgs.includes("whale-deal-director"));
  assert.ok(internalArgs.includes("--sandbox"));
  assert.ok(internalArgs.includes("--disable-slash-commands"));
  const settingsIdx = internalArgs.indexOf("--settings");
  assert.ok(settingsIdx >= 0);
  const internalSettings = JSON.parse(internalArgs[settingsIdx + 1]);
  assert.ok(internalSettings.permissions.deny.includes("command(*)"));
  assert.ok(internalSettings.permissions.deny.includes("read_url(*)"));

  const researchArgs = agyInferenceArgs(
    { model: "agy-gemini-helium", effort: "medium" },
    true,
    "Research B2B leads",
    115,
  );
  const researchSettings = JSON.parse(
    researchArgs[researchArgs.indexOf("--settings") + 1],
  );
  assert.ok(researchSettings.permissions.deny.includes("command(*)"));
  assert.ok(!researchSettings.permissions.deny.includes("read_url(*)"));
});

test("parseAgyOutcome parses JSON output with usage, strips spinner lines, and classifies auth/quota/length errors", () => {
  const ok = parseAgyOutcome(
    {
      code: 0,
      out:
        "Fetching session...\n" +
        JSON.stringify({
          conversation_id: "abc",
          status: "SUCCESS",
          response: "Verified output",
          usage: {
            input_tokens: 1200,
            output_tokens: 80,
            thinking_tokens: 10,
            cache_read_tokens: 400,
            total_tokens: 1280,
          },
        }),
      err: "",
    },
    false,
    false,
    "gemini-helium-low",
  );
  assert.equal(ok.status, "ok");
  assert.equal(ok.text, "Verified output");
  assert.equal(ok.tokens, 1280);
  assert.equal(ok.reportedModel, "gemini-helium-low");
  assert.deepEqual(ok.usage, {
    input: 1200,
    output: 80,
    cacheRead: 400,
    cacheCreation: 0,
  });

  const authErr = parseAgyOutcome({
    code: 1,
    out: "",
    err: "Error: Not logged in. Run agy login.",
  });
  assert.equal(authErr.status, "auth");

  const quotaErr = parseAgyOutcome({
    code: 1,
    out: "",
    err: "RESOURCE_EXHAUSTED: rate limit exceeded (429)",
  });
  assert.equal(quotaErr.status, "quota");

  const tooLong = parseAgyOutcome(
    {
      code: 0,
      out: JSON.stringify({
        status: "SUCCESS",
        response: "x".repeat(7000),
      }),
      err: "",
    },
    true,
  );
  assert.equal(tooLong.status, "error");
  assert.equal(tooLong.failure, "output-too-long");
});

test("discoverAgyAgents finds plugin and user agents and invokeWith routes agy-* models to agy CLI", async () => {
  const root = mkdtempSync(join(tmpdir(), "agy-agents-test-"));
  try {
    mkdirSync(join(root, ".gemini", "config", "plugins", "growth", "agents"), {
      recursive: true,
    });
    mkdirSync(join(root, ".gemini", "antigravity", "agents"), {
      recursive: true,
    });
    writeFileSync(
      join(
        root,
        ".gemini",
        "config",
        "plugins",
        "growth",
        "agents",
        "whale-deal-director.md",
      ),
      "# Whale Deal Director\n",
    );
    writeFileSync(
      join(root, ".gemini", "antigravity", "agents", "custom-strategist.md"),
      "# Custom Strategist\n",
    );

    const found = discoverAgyAgents(root);
    assert.deepEqual(found, ["custom-strategist", "whale-deal-director"]);
    const cat = agyCatalog(root);
    assert.ok(cat.some((c) => c.model === "agy-gemini-helium"));
    assert.ok(cat.some((c) => c.model === "agy-agent-whale-deal-director"));

    const calls: { cmd: string; args: string[] }[] = [];
    const invoke = invokeWith(async (cmd, args) => {
      calls.push({ cmd, args });
      if (args[0] === "--version") return { code: 0, out: "1.6.1\n", err: "" };
      return {
        code: 0,
        out: JSON.stringify({
          status: "SUCCESS",
          response: "Helium agent reply",
          usage: {
            input_tokens: 500,
            output_tokens: 25,
            cache_read_tokens: 0,
            total_tokens: 525,
          },
        }),
        err: "",
      };
    });

    const outcome = await invoke(
      "codex",
      "Prepare a short deal memo",
      new AbortController().signal,
      { model: "agy-agent-whale-deal-director", effort: "medium" },
    );
    assert.equal(outcome.status, "ok");
    assert.equal(outcome.text, "Helium agent reply");
    assert.equal(outcome.reportedModel, "gemini-helium-medium (whale-deal-director)");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].cmd, "agy");
    assert.equal(calls[1].cmd, "agy");
    assert.ok(calls[1].args.includes("whale-deal-director"));
    assert.ok(calls[1].args.includes("gemini-helium-medium"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

async function withFakeAgyOnPath<T>(fn: () => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "agy-bin-test-"));
  const bin = join(dir, "agy");
  writeFileSync(bin, '#!/bin/sh\necho "1.6.1"\n', "utf8");
  chmodSync(bin, 0o755);
  const prevPath = process.env.PATH;
  process.env.PATH = prevPath ? `${dir}${delimiter}${prevPath}` : dir;
  try {
    return await fn();
  } finally {
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
    rmSync(dir, { recursive: true, force: true });
  }
}

test("Codex cooldown hold does not block Antigravity (AGY) admission or execution", async () => {
  await withFakeAgyOnPath(async () => {
  const lab = new Lab(":memory:");
  const runner = new Runner(lab, async (_e, _p, _s, settings) => ({
    status: "ok",
    text: "Helium active (" + settings?.model + ")",
    tokens: 120,
  }));
  const o = "studio" as const;
  // Simulate an active Codex provider cooldown hold
  runner.db
    .prepare("INSERT OR REPLACE INTO holds(engine, until_ms) VALUES('codex', ?)")
    .run(Date.now() + 60 * 60 * 1000);

  assert.ok(runner.admission(o, "codex").reason.includes("Codex is temporarily"));
  assert.equal(runner.admission(o, "antigravity").reason, "");

  const researcher = runner.team
    .get(o)
    .employees.find((e) => e.role === "Researcher")!.id;
  const job = await runner.run(
    o,
    {
      employee: researcher,
      event: "talk-agy-cooldown-test",
      chain: ["codex"],
    },
    false,
    {
      event: "talk-agy-cooldown-test",
      employee: researcher,
      version: 1,
      sources: [],
      prompt: "Confirm active",
      digest: "chk-agy-1",
      goal: "Confirm active",
      options: { recall: false, skills: false, approved: false },
    },
    true,
    { model: "agy-gemini-helium", effort: "low", priority: "normal" },
  );
  assert.equal(job.state, "Answered");
  assert.equal(job.output, "Helium active (agy-gemini-helium)");
  assert.equal(job.attempts.at(-1)?.quotaPool, "antigravity");
  });
});

test("officeAdmission and admissionFor stay unblocked for AGY employees during Codex cooldown", async () => {
  await withFakeAgyOnPath(async () => {
  const { Conversations } = await import("../../../server/conversation/conversations.ts");
  const { OfficeService } = await import("../../../server/operations/officeService.ts");
  const lab = new Lab(":memory:");
  const runner = new Runner(lab, async (_e, _p, _s, settings) => ({
    status: "ok",
    text: JSON.stringify({
      action: "draft",
      summary: "Helium draft completed",
      deliverable: "Verified AGY Helium deliverable while Codex is cooling down.",
      evidence: ["AGY Helium run"],
      gaps: [],
      next: "Review deliverable",
    }),
    tokens: 180,
    reportedModel: settings?.model,
  }));
  const o = "studio" as const;
  const active = runner.team.get(o).employees.filter((e) => e.active);
  const manager = active.find((e) => e.role === "Manager")!;
  const specialist = active.find((e) => e.role === "Researcher")!;

  // Put Codex on cooldown
  runner.db
    .prepare("INSERT OR REPLACE INTO holds(engine, until_ms) VALUES('codex', ?)")
    .run(Date.now() + 60 * 60 * 1000);

  // Pure Codex office: officeAdmission reflects Codex cooldown
  assert.equal(runner.officePool(o), "codex");
  assert.ok(runner.officeAdmission(o).reason.includes("Codex is temporarily"));

  // Mixed office: switch only specialist to AGY Helium
  runner.settings.set(o, specialist.id, {
    model: "agy-gemini-helium",
    effort: "low",
    priority: "normal",
  });
  assert.equal(runner.poolFor(o, specialist.id), "antigravity");
  assert.equal(runner.poolFor(o, manager.id), "codex");
  assert.equal(runner.admissionFor(o, specialist.id).reason, "");
  assert.ok(runner.admissionFor(o, manager.id).reason.includes("Codex is temporarily"));
  // Mixed office keeps office-level budget open while Codex pool stays blocked
  assert.equal(runner.officeAdmission(o).reason, "");

  // All-AGY office: switch every active employee to AGY Helium
  for (const e of active) {
    runner.settings.set(o, e.id, {
      model: "agy-gemini-helium",
      effort: e.role === "Manager" ? "medium" : "low",
      priority: "normal",
    });
  }
  assert.equal(runner.officePool(o), "antigravity");
  assert.equal(runner.officeAdmission(o).reason, "");

  const conv = new Conversations(runner);
  const desk = new OfficeService(conv);
  const view = desk.view(o);
  assert.equal(view.budget.reason, "");
  assert.equal(view.agyBudget.reason, "");
  assert.ok(view.codexBudget.reason.includes("Codex is temporarily"));

  // If AGY itself enters cooldown, officeAdmission blocks with AGY message
  runner.db
    .prepare("INSERT OR REPLACE INTO holds(engine, until_ms) VALUES('antigravity', ?)")
    .run(Date.now() + 60 * 60 * 1000);
  assert.ok(runner.officeAdmission(o).reason.includes("Antigravity (AGY)"));
  });
});

test("long AGY planning task/criteria clamp cleanly instead of blocking with Could not confirm this step", async () => {
  await withFakeAgyOnPath(async () => {
  const { Conversations } = await import("../../../server/conversation/conversations.ts");
  const { OfficeService } = await import("../../../server/operations/officeService.ts");
  const lab = new Lab(":memory:");
  let calls = 0;
  let specialistName = "";
  const runner = new Runner(lab, async (_e, _p, _s, settings) => {
    calls += 1;
    if (calls === 1) {
      const longTask =
        "Produce one complete role-specific outreach audit and rewrite package. " +
        "Verify every sent email and pending draft for clarity, sales effectiveness, and CAN-SPAM compliance. ".repeat(
          18,
        );
      const longCriteria =
        "1. Line-by-line audit matrix covering clarity, sales effectiveness, sender details, and legal compliance. ".repeat(
          16,
        );
      assert.ok(longTask.length > 1600);
      assert.ok(longCriteria.length > 1600);
      return {
        status: "ok",
        text: JSON.stringify({
          action: "assign",
          employee: specialistName,
          task: longTask,
          criteria: longCriteria,
          reason: "Direct assignment to the best-fit specialist.",
        }),
        tokens: 240,
        reportedModel: settings?.model,
      };
    }
    return {
      status: "ok",
      text: "Draft ready for review with full audit checklist and compliant template.",
      tokens: 200,
      reportedModel: settings?.model,
    };
  });
  const o = "studio" as const;
  const active = runner.team.get(o).employees.filter((e) => e.active);
  const specialist = active.find((e) => e.role === "Researcher")!;
  specialistName = specialist.name;
  for (const e of active) {
    runner.settings.set(o, e.id, {
      model: "agy-gemini-helium",
      effort: "low",
      priority: "normal",
    });
  }
  const conv = new Conversations(runner);
  const desk = new OfficeService(conv);
  const id = "11111111-1111-4111-8111-111111111111";
  desk.start(o, {
    id,
    goal: "Audit all outreach drafts for sales clarity and CAN-SPAM compliance.",
    success: "Delivered compliant template and audit matrix.",
    employee: "",
    due: "",
    limit: 5,
    recall: false,
  });
  await desk.advance(o, desk.list(o).find((p) => p.id === id)!);
  const project = desk.list(o).find((p) => p.id === id)!;
  assert.notEqual(project.state, "Needs input");
  assert.equal(project.state, "Assigned");
  assert.equal(project.tickets.length, 1);
  assert.ok(project.tickets[0].task.length <= 1500);
  assert.ok(project.tickets[0].criteria.length <= 1500);
  assert.ok(project.tickets[0].task.endsWith("…"));
  });
});
