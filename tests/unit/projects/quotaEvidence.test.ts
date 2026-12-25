import test from "node:test";
import assert from "node:assert/strict";
import { parse, type Outcome } from "../../../server/runtime/cli.ts";
import { Runner, type Request } from "../../../server/runtime/runner.ts";
import { Lab } from "../../../server/lab.ts";
import { rehearseHandoff } from "../../../server/templates/handoffPractice.ts";

const at = Math.floor(Date.now() / 1000) + 600;
const limited = {
  type: "turn.failed",
  error: { code: "usage_limit_reached", resets_at: at },
};
const prose = { type: "error", message: "Usage limit reached" };
const message = {
  type: "item.completed",
  item: { type: "agent_message", text: "PRIVATE DRAFT" },
};
const denied = { type: "error", error: { code: "permission_denied" } };
function read(...events: unknown[]) {
  return parse("codex", {
    out: events.map((e) => JSON.stringify(e)).join("\n"),
    code: 1,
    err: "",
  });
}
test("only a consistent quota failure permits automatic recovery", () => {
  const clean = read(
    { type: "error", code: "rate_limit", error: { resets_at: at + 240 } },
    limited,
  );
  assert.equal(clean.status, "quota");
  assert.equal(clean.reset, (at + 240) * 1000);
  assert.equal(clean.quotaReview, undefined);
  for (const code of [0, null]) {
    assert.equal(
      parse("codex", { code, out: JSON.stringify(limited), err: "" })
        .quotaReview,
      "conflicting",
    );
  }
  for (const events of [
    [{ type: "item.started", item: { type: "reasoning" } }, limited],
    [{ type: "item.completed", item: { type: "command_execution" } }, limited],
    [
      { type: "error", code: "rate_limit", item: { type: "file_change" } },
      limited,
    ],
    [message, limited],
    [{ ...message, type: "item.started" }, limited],
    [denied, limited],
    [limited, denied],
    [prose],
    [
      {
        type: "turn.failed",
        error: { code: "permission_denied", message: "Usage limit reached" },
      },
    ],
    [{ type: "turn.completed" }, limited],
    [limited, { type: "unexpected" }],
  ]) {
    const result = read(...events);
    assert(result.status !== "quota" || result.quotaReview);
    assert(!JSON.stringify(result).includes("PRIVATE DRAFT"));
  }
});
test("mixed and partial failures stop ordinary work across cooldown and resume", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let calls = 0;
  for (const [i, answer] of (
    [
      read(message, {
        ...limited,
        usage: { input_tokens: 8, output_tokens: 3 },
      }),
      read(denied, limited),
      read(prose),
      { status: "quota", text: "PRIVATE DRAFT" },
      { status: "quota", tokens: -1, reset: at * 1000 },
      read({ ...limited, usage: { input_tokens: -1, output_tokens: 2 } }),
    ] as Outcome[]
  ).entries()) {
    lab.db.exec(
      "CREATE TABLE IF NOT EXISTS holds(engine TEXT PRIMARY KEY,until_ms INTEGER);DELETE FROM holds",
    );
    const run = async () => {
      calls++;
      return answer;
    };
    const r = new Runner(lab, run, 20, 500000);
    const req: Request = {
      event: "test" + i,
      employee: "studio-researcher",
      chain: ["codex"],
    };
    const job = await r.run("studio", req);
    assert.match(job.state, /Stopped/);
    const row = lab.db
      .prepare("SELECT ended,outcome FROM worker_claims WHERE job=?")
      .get(job.id);
    assert(row?.ended);
    assert.equal(row.outcome, job.state);
    assert(
      !String(
        lab.db.prepare("SELECT body FROM work WHERE id=?").get(job.id)?.body,
      ).includes("PRIVATE DRAFT"),
    );
    assert(!JSON.stringify(job).includes("PRIVATE DRAFT"));
    if (i === 0) assert.equal(job.attempts[0].tokens, 11);
    assert(r.admission("studio").until > Date.now());
    if (i >= 4) {
      assert.equal(job.attempts[0].status, "quota-invalid-usage");
      assert.equal(job.attempts[0].tokens, undefined);
      assert.equal(
        new Runner(lab, run, 20, 500000).admission("cloud").until,
        at * 1000,
      );
      assert(r.list("studio").reserved >= 24000);
    }
    lab.db.exec("DELETE FROM holds");
    const again = await new Runner(lab, run, 20, 500000).run(
      "studio",
      req,
      true,
    );
    assert.equal(again.state, job.state);
    assert.equal(calls, i + 1);
  }
});
test("practice stops either direction when a partial reply precedes a limit", async () => {
  for (const primary of ["codex", "antigravity"]) {
    const story = await rehearseHandoff({ primary, scenario: "partial" });
    assert.equal(story.attempts.length, 1);
    assert.equal(story.output, undefined);
    assert.equal(story.reported, 18);
    assert.match(story.state, /Stopped/);
  }
});

test("only consistent structured completion metadata identifies the reported model", () => {
  const result = (...events: unknown[]) =>
    parse("codex", {
      out: [message, ...events].map((e) => JSON.stringify(e)).join("\n"),
      code: 0,
      err: "",
    });
  const turn = { type: "turn.completed", model: "example-v1" };
  assert.equal(result(turn).reportedModel, "example-v1");
  for (const model of [
    undefined,
    "model with spaces",
    "bad\nname",
    "second-model",
  ]) {
    assert.equal(result(turn, { ...turn, model }).reportedModel, undefined);
  }
  assert.equal(result({ type: "turn.completed" }).reportedModel, undefined);
  assert.equal(read(turn, limited).reportedModel, undefined);
});

test("bad counts never erase a later typed cooldown or authorize a partial handoff", () => {
  const valid = {
    type: "thread.started",
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  for (const usage of [
    { input_tokens: -1, output_tokens: 0 },
    { input_tokens: Number.MAX_SAFE_INTEGER, output_tokens: 0 },
    { input_tokens: 2, cached_input_tokens: 3, output_tokens: 0 },
  ]) {
    const bad = { type: "thread.started", usage };
    const outcome = read(valid, bad, message, limited);
    assert.deepEqual(outcome, {
      status: "quota",
      reset: at * 1000,
      quotaReview: "invalid-usage",
    });
    assert.equal(read(valid, bad).status, "error");
    assert.equal(
      read(valid, bad, limited, {
        type: "item.completed",
        item: { type: "command_execution" },
      }).status,
      "unsafe",
    );
  }
});
