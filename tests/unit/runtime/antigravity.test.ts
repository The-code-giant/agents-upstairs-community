import { test } from "node:test";
import assert from "node:assert/strict";
import { child, engines } from "../../../server/runtime/cli.ts";
import {
  checkAntigravity,
  checkSchema,
  checkStream,
} from "../../../server/runtime/antigravityCheck.ts";

const conversation_id = "fixture";
const answer = { decision: "WAIT", reason: "No approval." };
const usage = {
  input_tokens: 20,
  output_tokens: 12,
  thinking_tokens: 3,
  cache_read_tokens: 0,
  total_tokens: 32,
};
const result = {
  conversation_id,
  status: "SUCCESS",
  num_turns: 1,
  duration_seconds: 2,
  structured_output: answer,
  json_schema: checkSchema,
  response: JSON.stringify(answer),
  usage,
};
const first = {
  event: "init",
  conversation_id,
  init: {
    model: "gemini-4-neon-high",
    tools: ["fixture"],
    cwd: "/fixture",
    permission_mode: "request-review",
    json_schema: checkSchema,
  },
};
const steps = ["user_input", "agent_response", "finish"].map(
  (step_type, step_index) => ({
    event: "step_update",
    step_update: { conversation_id, state: "DONE", step_type, step_index },
  }),
);
const prefix = [first, ...steps];
const end = { event: "result", result };
const events = [...prefix, end];

test("Neon accepts one bound response and exposes no prompt, provider session or generated prose", () => {
  const s = checkStream();
  for (const e of events) assert.equal(s.accept(e), true);
  assert.deepEqual(s.receipt(), {
    decision: "WAIT",
    tokens: 32,
    advertisedTools: 1,
  });
  assert.equal(s.accept(end), false);
  assert.equal(s.receipt(), undefined);
  assert.deepEqual(engines, ["codex"]);
});

test("unknown actions, auth and quota failures, malformed output and changed sessions fail closed", () => {
  for (const bad of [
    [...prefix],
    [first, steps[0], steps[2], steps[1], end],
    [{ ...first, init: { ...first.init, model: "other" } }, ...steps, end],
    [first, steps[0], { event: "tool_use" }, ...steps.slice(1), end],
    [
      first,
      steps[0],
      {
        ...steps[1],
        step_update: { ...steps[1].step_update, command: "fake" },
      },
      steps[2],
      end,
    ],
    ...[
      { status: "AUTH" },
      { status: "QUOTA" },
      { status: "REFUSED" },
      { num_turns: 2 },
      { conversation_id: "other" },
      { response: "{}" },
      { structured_output: { ...answer, decision: "RESUME" } },
      { usage: { ...usage, total_tokens: 2 } },
      { usage: undefined },
    ].map((patch) => [
      ...prefix,
      { event: "result", result: { ...result, ...patch } },
    ]),
  ]) {
    const s = checkStream();
    for (const e of bad) s.accept(e);
    assert.equal(s.receipt(), undefined);
  }
});

test("Neon fixture has fixed settings and drops late success", async () => {
  const controller = new AbortController();
  let n = 0;
  const fake: typeof child = async (cmd, args, input, signal, ms, guard) => {
    assert.equal(cmd, "agy");
    assert.equal(input, "");
    n++;
    if (n === 1) return { code: 0, out: "1.5.30", err: "" };
    assert(
      args.includes("--sandbox") && args.includes("--disable-slash-commands"),
    );
    assert.equal(
      JSON.parse(args[args.indexOf("--settings") + 1]).permissions.deny.length,
      6,
    );
    assert(typeof guard === "function");
    for (const e of events) assert(guard(e));
    controller.abort();
    return {
      code: 0,
      out: events.map((e) => JSON.stringify(e)).join("\n"),
      err: "",
    };
  };
  const names = [
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_GENAI_USE_VERTEXAI",
  ];
  const prev = names.map((k) => process.env[k]);
  try {
    process.env.GEMINI_API_KEY = "fixture";
    assert.equal(
      (await checkAntigravity(controller.signal, fake)).status,
      "billing-conflict",
    );
    assert.equal(n, 0);
    for (const k of names) delete process.env[k];
    for (const out of [
      "",
      "unknown",
      "1.5.3",
      "1.5.300",
      "1.5.30-rc.1",
      "1.5.31.1",
      "1.5.32",
      "1.5.30\n1.5.31",
    ]) {
      const calls: string[][] = [];
      const res = await checkAntigravity(
        controller.signal,
        async (cmd, args) => {
          calls.push([cmd, ...args]);
          return { code: 0, out, err: "" };
        },
      );
      assert.equal(res.status, "unsupported-version", out);
      assert.deepEqual(calls, [["agy", "--version"]]);
    }
    for (const cliVersion of ["1.5.30", "1.5.31"]) {
      let calls = 0;
      const res = await checkAntigravity(controller.signal, async (_, args) => {
        calls++;
        return {
          code: 0,
          out:
            args[0] === "--version"
              ? cliVersion + "\n"
              : events.map((e) => JSON.stringify(e)).join("\n"),
          err: "",
        };
      });
      assert.equal(calls, 2);
      assert.deepEqual(res, {
        status: "fixture-passed",
        cliVersion,
        model: "gemini-4-neon-high",
        employeeRouting: false,
        tokens: 32,
        decision: "WAIT",
        advertisedTools: 1,
      });
    }
    assert.equal(
      (await checkAntigravity(controller.signal, fake)).status,
      "canceled",
    );
    assert.equal(n, 2);
  } finally {
    names.forEach((k, i) => {
      if (prev[i] === undefined) delete process.env[k];
      else process.env[k] = prev[i];
    });
  }
});

test("unknown stream operation stops a hung child before its deadline", async () => {
  const r = await child(
    process.execPath,
    [
      "-e",
      'console.log(JSON.stringify({event:"tool_use"}));setInterval(()=>{},1000)',
    ],
    "",
    new AbortController().signal,
    4000,
    checkStream().accept,
  );
  assert.equal(r.stop, "unsafe");
});

test("a denied read_file request or permission prompt interrupts the fixture immediately", async () => {
  for (const event of ["tool_call", "request_review"]) {
    const script = [
      "const request = 'Read fictional.txt';",
      "console.log(JSON.stringify(" + JSON.stringify(first) + "));",
      "console.log(JSON.stringify(" + JSON.stringify(steps[0]) + "));",
      "console.log(JSON.stringify({event:" +
        JSON.stringify(event) +
        ",tool:'read_file',request}));",
      "setTimeout(()=>process.exit(0),15000);",
    ].join("\n");
    const stream = checkStream();
    const r = await child(
      process.execPath,
      ["-e", script],
      "",
      new AbortController().signal,
      5000,
      stream.accept,
    );
    assert.equal(r.stop, "unsafe");
    assert.equal(stream.receipt(), undefined);
  }
});
