import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, propose } from "../../../server/research/evaluate.ts";
import { Lab } from "../../../server/lab.ts";
test("bounded proposal search improves exhaustive policy score, blocks regression and stops at optimum", () => {
  assert.equal(propose("contact"), "require-recency");
  const first = evaluate("contact");
  assert.equal(first.candidate, 16);
  assert.equal(first.baseline, 15);
  assert.ok(first.eligible);
  assert.equal(evaluate("contact", "exclude-all").eligible, false);
  assert.equal(propose("evidence"), "noop");
  assert.equal(evaluate("evidence").eligible, false);
});
test("stale evaluation evidence may not authorize an updated policy", () => {
  const lab = new Lab(":memory:");
  const s = lab.apply("studio", { kind: "run", event: "f", mode: "normal" });
  s.runs[0].evaluation!.digest = "stale";
  lab.db
    .prepare("UPDATE offices SET body=? WHERE id=?")
    .run(JSON.stringify(s), "studio");
  assert.throws(
    () => lab.apply("studio", { kind: "adopt", event: "f" }),
    /fresh/,
  );
  assert.equal(lab.get("studio").history.length, 1);
});
test("holdout report is reproducible and rejects invalid proposals before adoption", () => {
  const x = evaluate("contact");
  assert.equal(x.report.control.falsePositives, 1);
  assert.equal(x.report.trial.falsePositives, 0);
  assert.equal(x.report.trial.passed, 7);
  assert.equal(x.report.spec.modelCalls, 0);
  assert.equal(x.digest, evaluate("contact").digest);
  assert.match(x.report.rejected[0], /exclude-all/);
  const bad = evaluate("contact", {
    evaluator: "trust-all",
    maxTrials: 999,
  } as never);
  assert.equal(bad.safety, false);
  assert.equal(bad.eligible, false);
  assert.equal(bad.report.stop, "Policy violation");
  assert.equal(bad.report.spec.maxTrials, 2);
  assert.equal(bad.digest === x.digest, false);
  assert.equal(evaluate("evidence").report.stop, "No qualifying improvement");
});
