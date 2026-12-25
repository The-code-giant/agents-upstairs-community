import test from "node:test";
import assert from "node:assert/strict";
import { classifyCoverage as coverage } from "../../benchmarks/idleCoverage.ts";
test("a skipped night or missing samples cannot count as a clean idle run", () => {
  const end = 72 * 3600000;
  assert.equal(coverage(end, 60000, 61000), "complete");
  assert.equal(coverage(end - 1, 60000, 61000), "partial");
  assert.equal(coverage(end, 60000, 3600000), "interrupted");
  assert.equal(coverage(end, 60000, 0), "invalid");
  assert.equal(coverage(NaN, 60000, 1), "invalid");
});
