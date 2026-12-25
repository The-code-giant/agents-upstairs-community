import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { Supervisor } from "../../../server/team/supervisor.ts";
import { parse } from "../../../server/runtime/cli.ts";

const brief = () => ({
  id: randomUUID(),
  goal: "Research a public question",
  limit: 16,
  employee: "",
  recall: false,
  due: "",
  publicResearch: true,
});
function setup(script: unknown[] = []) {
  const searches: boolean[] = [];
  const runner = new Runner(
    new Lab(":memory:"),
    async (_e, _prompt, _signal, _settings, _authorized, search) => {
      searches.push(!!search);
      const step = script.shift();
      if (step === null)
        return { status: "error", failure: "malformed-output", tokens: 5 };
      return {
        status: "ok",
        tokens: 5,
        text: typeof step === "string" ? step : JSON.stringify(step),
        webSearchCount: search ? 1 : undefined,
      };
    },
    20,
    500000,
  );
  runner.team.apply("studio", {
    kind: "ownerHire",
    name: "Ada",
    role: "Researcher",
  });
  const c = new Conversations(runner);
  const board = new Supervisor(c);
  const employee = c
    .people("studio")
    .find((e) => e.id === "studio-researcher")!.name;
  const plan = {
    action: "assign",
    employee,
    task: "Find public evidence",
    criteria: "Identify sources",
    reason: "Research fit",
  };
  return { board, plan, searches };
}
test("only public search events are permitted with opt-in", () => {
  const output = (type: string) => ({
    code: 0,
    err: "",
    out: [
      { type: "item.completed", item: { type } },
      {
        type: "item.completed",
        item: { type: "agent_message", text: "Report" },
      },
      { type: "turn.completed" },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n"),
  });
  assert.equal(parse("codex", output("web_search")).status, "unsafe");
  assert.equal(parse("codex", output("web_search"), true).webSearchCount, 1);
  assert.equal(
    parse("codex", output("command_execution"), true).status,
    "unsafe",
  );
});
test("public research excludes private context and direct writer overrides", () => {
  const { board } = setup();
  for (const extra of [
    { attachment: "secret" },
    { recall: true },
    { employee: "studio-researcher" },
    { skills: true },
    { planFirst: true },
    { limit: 2 },
  ]) {
    assert.throws(() => board.start("studio", { ...brief(), ...extra }));
  }
});
test("invalid draft goes to manager, replacement completes several review cycles independently", async () => {
  const script: unknown[] = [];
  const { board, plan, searches } = setup(script);
  const revise = { action: "revise", reason: "Check sources" };
  script.push(
    plan,
    null,
    {
      action: "reassign",
      employee: "Ada",
      reason: "Investigate independently",
    },
    "draft 1",
    revise,
    "draft 2",
    revise,
    "draft 3",
    { action: "finish", reason: "Supported" },
  );
  board.start("studio", brief());
  const current = () => board.list("studio")[0];
  for (let i = 0; i < 9; i++) await board.advance("studio", current());
  const p = current();
  assert.equal(p.state, "Ready", p.reason);
  assert.equal(p.used, 9);
  assert.deepEqual(searches, [
    false,
    true,
    false,
    true,
    true,
    true,
    true,
    true,
    true,
  ]);
  assert.equal(p.tickets[0].firstWriter, "studio-researcher");
  assert.equal(board.person("studio", p.tickets[0].employee).name, "Ada");
  assert.deepEqual(p.tickets[0].reviewers, [p.manager]);
  assert.equal(p.receipts?.at(-1)?.webSearchCount, 1);
});
test("review handoff starts a fresh draft and preserves the old evidence", () => {
  const { board, plan } = setup();
  board.start("studio", brief());
  const [p] = board.list("studio");
  board.decide("studio", p, JSON.stringify(plan));
  board.decide("studio", p, "First draft");
  const handoff = JSON.stringify({
    action: "reassign",
    employee: "Ada",
    reason: "Check independently",
  });
  p.used = p.limit - 1;
  assert.throws(() => board.decide("studio", p, handoff));
  p.used = 3;
  board.decide("studio", p, handoff);
  assert.equal(p.state, "Assigned");
  assert.equal(p.tickets[0].output, undefined);
  assert.ok(p.log.some((e) => e.kind === "draft" && e.text === "First draft"));
  assert.doesNotMatch(
    JSON.stringify(board.context("studio", p)),
    /First draft/,
  );
  board.decide("studio", p, "Another draft");
  p.log.at(-1)!.event="replacement";
  p.receipts=[
    {actor:"studio-researcher",event:"old",stage:"Assigned",at:1,result:"Sent for review",webSearchCount:1},
    {actor:p.actor,event:"review",stage:"Review",at:2,result:"Review",webSearchCount:1},
    {actor:p.tickets[0].employee,event:"replacement",stage:"Assigned",at:3,result:"Sent for review",webSearchCount:0},
  ];
  board.decide(
    "studio",
    p,
    JSON.stringify({ action: "finish", reason: "Done" }),
  );
  assert.equal(p.state, "Assigned");
  assert.match(p.tickets[0].feedback!, /No completed web search/);
});
