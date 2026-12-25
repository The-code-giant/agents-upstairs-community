import { test } from "node:test";
import assert from "node:assert/strict";
import { invokeWith, inferenceArgs, type child } from "../../../server/runtime/cli.ts";

const required = [
  "shell_tool",
  "apps",
  "hooks",
  "plugins",
  "multi_agent",
  "skill_search",
  "skill_mcp_dependency_install",
];
const off = required.map((f) => f + " stable false").join("\n");
const supported = off;
const raw = (out: string, code = 0) => ({ code, out, err: "" });
function fixture(features: string, exit = 0, output = "bad json") {
  const calls: string[][] = [];
  const run: typeof child = async (_, args) => {
    calls.push(args);
    if (args[0] === "login") return raw("Logged in using ChatGPT");
    if (args[0] === "--version") return raw("codex-cli 0.169.0");
    if (args[0] === "features") return raw(features, exit);
    return raw(output);
  };
  return { run, calls };
}
test("unsupported, ambiguous or ineffective context flags block dispatch", async () => {
  for (const [text, exit] of [
    [off.split("\n").slice(1).join("\n"), 0],
    [supported, 1],
    [supported + "\nhooks stable false", 0],

    [supported.replace("plugins stable false", "plugins stable true"), 0],
    [supported.replace("stable", "removed"), 0],
  ] as const) {
    const f = fixture(text, exit);
    const res = await invokeWith(f.run)(
      "codex",
      "sample",
      new AbortController().signal,
    );
    assert.equal(res.status, "incompatible");
    assert.equal(res.tokens, 0);
    assert.deepEqual(
      f.calls.map((x) => x[0]),
      ["login", "--version", "features"],
    );
  }
});
test("Codex retains model, effort and tool locks with no retry on malformed output", async () => {
  const f = fixture(supported);
  const settings = { model: "sample-model", effort: "medium" } as const;
  const res = await invokeWith(f.run)(
    "codex",
    "sample",
    new AbortController().signal,
    settings,
  );
  assert.equal(res.status, "error");
  assert.equal(res.tokens, undefined);
  assert.deepEqual(
    f.calls.map((x) => x[0]),
    ["login", "--version", "features", "exec"],
  );
  const args = inferenceArgs(settings);
  assert.deepEqual(f.calls[3], args);
  for (const name of required) {
    for (const a of f.calls.slice(2))
      assert.equal(a[a.indexOf(name) - 1], "--disable");
  }
  for (const value of [
    "--strict-config",
    "skills.include_instructions=false",
    "skills.max_context_tokens=1",
    "skills.bundled.enabled=false",
    "--ignore-user-config",
    "--ephemeral",
    "read-only",
    "sample-model",
    'model_reasoning_effort="medium"',
    'web_search="disabled"',
  ])
    assert(args.includes(value));
});
test("cancellation between checks cannot launch a model", async () => {
  const f = fixture(supported);
  const controller = new AbortController();
  const result = await invokeWith(async (...args) => {
    const raw = await f.run(...args);
    if (args[1][0] === "features") controller.abort();
    return raw;
  })("codex", "sample", controller.signal);
  assert.equal(result.status, "canceled");
  assert.equal(f.calls.length, 3);
});

test("unconfirmed CLI versions stop before execution", async () => {
  for (const version of [
    "codex-cli 0.168.1",
    "codex-cli 0.169.0-beta",
    "unknown",
  ]) {
    const f = fixture(supported);
    const res = await invokeWith(async (...args) =>
      args[1][0] === "--version" ? raw(version) : f.run(...args),
    )("codex", "sample", new AbortController().signal);
    assert.equal(res.status, "incompatible");
    assert.equal(f.calls.length, 1);
  }
});
test("approval withdrawn during login checks prevents inference", async () => {
  const f = fixture(supported);
  const outcome = await invokeWith(f.run)(
    "codex",
    "private",
    new AbortController().signal,
    undefined,
    () => false,
  );
  assert.equal(outcome.status, "canceled");
  assert.equal(outcome.tokens, 0);
  assert.deepEqual(
    f.calls.map((a) => a[0]),
    ["login", "--version", "features"],
  );
});

test("public research is opt-in and does not widen execution permissions", () => {
  const args = inferenceArgs(undefined, true);
  assert.ok(args.includes('web_search="live"'));
  assert.ok(args.includes("read-only"));
  assert.ok(inferenceArgs().includes('web_search="disabled"'));
});
