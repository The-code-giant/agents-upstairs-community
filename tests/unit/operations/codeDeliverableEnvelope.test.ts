import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  CODE_DELIVERABLE_MAX_CHARS,
  DELIVERABLE_MAX_CHARS,
  hasCodeFileBlocks,
  parse,
} from "../../../server/runtime/cli.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Setup } from "../../../server/workspace/setup.ts";
import { chart, organize } from "../../../server/team/organization.ts";
import type { Office } from "../../../src/contracts.ts";
import type { Invoke } from "../../../server/runtime/cli.ts";

function codexEnvelope(text: string) {
  return {
    code: 0,
    out:
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text },
      }) +
      "\n" +
      JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 100, output_tokens: 500 },
      }),
    err: "",
  };
}

test("multi-file fenced code deliverables allow up to CODE_DELIVERABLE_MAX_CHARS while prose stays at DELIVERABLE_MAX_CHARS", () => {
  assert.equal(DELIVERABLE_MAX_CHARS, 24000);
  assert.equal(CODE_DELIVERABLE_MAX_CHARS, 60000);

  const proseTooLong = "a".repeat(DELIVERABLE_MAX_CHARS + 1);
  assert.equal(hasCodeFileBlocks(proseTooLong), false);
  const proseRes = parse("codex", codexEnvelope(proseTooLong));
  assert.equal(proseRes.status, "error");
  assert.equal(proseRes.failure, "output-too-long");

  const codeBody =
    "Built complete interactive web app.\n\n```file:tracker/index.html\n<!doctype html><html><body>" +
    "x".repeat(32000) +
    "</body></html>\n```\n";
  assert.equal(hasCodeFileBlocks(codeBody), true);
  assert.ok(codeBody.length > DELIVERABLE_MAX_CHARS);
  assert.ok(codeBody.length < CODE_DELIVERABLE_MAX_CHARS);
  const codeOk = parse("codex", codexEnvelope(codeBody));
  assert.equal(codeOk.status, "ok");

  const codeTooLong =
    "```file:tracker/app.js\n" +
    "x".repeat(CODE_DELIVERABLE_MAX_CHARS + 10) +
    "\n```";
  const codeErr = parse("codex", codexEnvelope(codeTooLong));
  assert.equal(codeErr.status, "error");
  assert.equal(codeErr.failure, "output-too-long");
});

test("department lead revising again after CEO leadDirection hands review directly to CEO instead of blocking owner", async (t) => {
  const lab = new Lab(":memory:", false);
  t.after(() => lab.db.close());

  const replies: (string | object)[] = [
    // 1. Astrid assigns Leo
    {
      action: "assign",
      employee: "Leo",
      task: "Deliver verified workflow summary",
      criteria: "Include current active status",
      reason: "Assign to Leo",
    },
    // 2. Leo writes draft v1
    "Workflow draft v1 covering active local schedule.",
    // 3. Priya returns v1
    { action: "revise", reason: "Needs concrete active cycle count." },
    // 4. Leo writes draft v2
    "Workflow draft v2 covering active local schedule and 8 runs.",
    // 5. Priya returns v2 -> escalates to Astrid (leadConsultation)
    { action: "revise", reason: "Still requesting another revision round 2." },
    // 6. Astrid answers leadConsultation with guide
    { action: "guide", reason: "The workflow is already active; review and close." },
    // 7. Priya ignores guidance and tries to revise AGAIN -> hands directly to Astrid!
    { action: "revise", reason: "Still requesting another revision round 3." },
    // 8. Astrid receives direct executive review and finishes!
    { action: "finish", reason: "Executive approval after unresolved department loop." },
  ];
  const actors: string[] = [];

  const invoke: Invoke = async (_engine, prompt) => {
    const match = prompt.match(/"self":\{"name":"([^"]+)"/);
    actors.push(match?.[1] ?? "unknown");
    const next = replies.shift();
    assert.ok(next !== undefined, "Unexpected extra call for " + actors.at(-1));
    return {
      status: "ok",
      tokens: 30,
      text: typeof next === "string" ? next : JSON.stringify(next),
    };
  };

  const runner = new Runner(lab, invoke);
  const setup = new Setup(runner);
  await setup.act("owner", { name: "Owner", password: "testing-only-password" });
  const team = await setup.act("team", {
    company: "The Code Giant",
    manager: "Astrid",
    goal: "Operate autonomously",
    staff: [
      { name: "Priya", specialty: "Growth" },
      { name: "Leo", specialty: "Sales" },
    ],
    limit: 3,
    disableLimits: true,
    remember: false,
    hiring: false,
  });
  assert("id" in team && team.id);
  const office = team.id as Office;
  const desk = new OfficeService(new Conversations(runner));
  const people = desk.c.people(office);
  const manager = people.find((p) => p.role === "Manager")!;

  // Set Priya as Leo's direct lead
  const seats = chart(desk.c, office);
  organize(
    desk.c,
    office,
    seats.map((s) =>
      s.name === "Leo"
        ? { ...s, lead: "Priya", department: "Growth" }
        : s.name === "Priya"
          ? { ...s, department: "Growth" }
          : s,
    ),
    true,
  );

  const pid = randomUUID();
  desk.start(office, {
    id: pid,
    goal: "Verify active recurring workflow",
    success: "Confirmed",
    employee: "",
    due: "",
    limit: 20,
    recall: false,
    origin: { person: manager.id },
  });

  // Drive to completion
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    await desk.resume(office);
    const cur = desk.list(office).find((p) => p.id === pid)!;
    if (cur.state === "Ready" || cur.state === "Needs input") break;
    await new Promise((r) => setTimeout(r, 20));
  }

  const finalProject = desk.list(office).find((p) => p.id === pid)!;
  assert.equal(finalProject.state, "Ready", `Expected Ready via CEO executive decision, got ${finalProject.state}: ${finalProject.reason}`);
  assert.equal(actors.at(-1), "Astrid", `Expected Astrid to perform final executive review, saw: ${actors.join(" -> ")}`);
  assert.ok(
    finalProject.log.some((e) =>
      e.text.includes("Handed unresolved department review directly to Astrid"),
    ),
    "Expected log entry for direct executive handoff",
  );
});
