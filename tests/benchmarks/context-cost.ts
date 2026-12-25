import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { invoke } from "../../server/runtime/cli.ts";
import { measure, optIn } from "./contextMeter.ts";
const argv = process.argv.slice(2);
optIn(argv);
if (!process.env.TE_CORE)
  throw Error(
    "Set TE_CORE to a clean pinned TokenEconomizer core before launching the experiment.",
  );
const python =
  process.env.COMPANYOS_LAB_PYTHON || ".data/harness-env/bin/python";
const report = JSON.parse(
  execFileSync(python, ["-IB", "tests/benchmarks/contextCost.py"], {
    encoding: "utf8",
    timeout: 135000,
    maxBuffer: 200000,
  }),
);
if (!argv.length) {
  // Verify the opt-in accounting path without launching an inference process.

  const flags = ["--approve-eight-subscription-runs", "fixture", "high"];
  const answer = JSON.stringify(report.rows[0].expected);
  const ok = {
    status: "ok" as const,
    text: answer,
    tokens: 25,
    usage: {
      input: 20,
      output: 5,
      cacheRead: 0,
      cacheCreation: 0,
      cachedInput: 7,
    },
  };
  const success = await measure(report.rows, flags, async () => ok);
  assert(
    success?.comparable &&
      success.records.every((r) => r.uncachedInput === 13) &&
      success.cost.every((r) => r.tokensPerAcceptedBatch === 25),
  );
  for (const failed of [
    { status: "quota" as const },
    { ...ok, tokens: 26 },
    { ...ok, usage: { ...ok.usage, cachedInput: undefined } },
  ]) {
    const stopped = await measure(report.rows, flags, async () => failed);
    assert(stopped && !stopped.comparable && stopped.records.length === 1);
  }
  const wrong = await measure(report.rows, flags, async () => ({
    ...ok,
    text: "[]",
  }));
  assert(wrong && !wrong.comparable && !wrong.accepted);
}
const metered = await measure(report.rows, argv, invoke);
for (const row of report.rows) {
  delete row.prompt;
  delete row.expected;
}
console.log(JSON.stringify({ ...report, metered }, null, 2));
if (metered && !metered.comparable) process.exitCode = 1;
