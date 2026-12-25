import { test } from "node:test";
import { strict as assert } from "node:assert";
import { measure, optIn } from "../../benchmarks/contextMeter.ts";
test("no optimizer trial without explicit bound model, effort and count", async () => {
  assert.equal(optIn([]), null);
  for (const args of [
    ["--live"],
    ["--approve-eight-subscription-runs", "default", "high"],
    ["--approve-eight-subscription-runs", "model", "bad"],
  ])
    assert.throws(() => optIn(args));
  const approved = ["--approve-eight-subscription-runs", "test-model", "high"];
  assert.deepEqual(optIn(approved), { model: "test-model", effort: "high" });
  let calls = 0;
  await assert.rejects(
    measure(
      Array(8).fill({ arm: "baseline", prompt: "unexpected" }),
      approved,
      async () => {
        calls++;
        return { status: "error" };
      },
    ),
    /fixture/,
  );
  assert.equal(calls, 0);
});
