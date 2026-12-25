import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Lab } from "../../server/lab.ts";
import { Runner } from "../../server/runtime/runner.ts";
import { Conversations } from "../../server/conversation/conversations.ts";
import { OfficeService } from "../../server/operations/officeService.ts";
import { classifyCoverage } from "./idleCoverage.ts";

const simulated = process.argv[2] === "--simulate";
assert(simulated || process.argv[2] === "--24h");
const lab = new Lab(":memory:");
let calls = 0;
const runner = new Runner(lab, async () => {
  calls++;
  throw Error("Test duty cannot start AI");
});
const h = new OfficeService(new Conversations(runner)).checks;
const start = Date.now(),
  clock = performance.now(),
  hour = 3600000,
  interval = 60000;
const person = "studio-researcher";
try {
  h.save("studio", { person, minutes: 60, revision: 0 }, start);
  let last = start,
    largestGap = 0,
    checks = 0;
  for (let i = 0; ; i++) {
    const now = simulated ? start + i * interval : Date.now();
    assert(now >= last);
    largestGap = Math.max(largestGap, now - last);
    last = now;
    const elapsed = simulated
      ? now - start
      : Math.floor(Math.min(now - start, performance.now() - clock));
    const coverage = classifyCoverage(elapsed, interval, largestGap, 24 * hour);
    if (coverage === "invalid" || coverage === "interrupted") {
      console.log(
        JSON.stringify({ coverage, elapsed, largestGap, checks, calls }),
      );
      assert.fail("Incomplete observation");
    }
    const expected = Math.floor((now - start) / hour);
    const previousCheck = h.list("studio")[person].checked;
    assert.equal(h.tick(now), expected - checks);
    assert.equal(h.tick(now), 0);
    const receipt = h.list("studio")[person];
    assert.equal(receipt.checked, expected !== checks ? now : previousCheck);
    if (expected !== checks) {
      assert(receipt.checked > previousCheck);
      assert.equal(h.list("studio")[person].report, "No open assignments");
      checks = expected;
    }
    assert.equal(calls, 0);
    assert.equal(lab.db.prepare("SELECT count(*) n FROM work").get()?.n, 0);
    if (i % 15 === 0 || coverage !== "partial")
      console.log(
        JSON.stringify({
          simulated,
          start,
          elapsed,
          largestGap,
          checks,
          calls,
          coverage,
        }),
      );
    if (coverage === "complete") {
      assert.equal(checks, 24);
      break;
    }
    assert.equal(coverage, "partial");
    if (!simulated) {
      const next = start + (i + 1) * interval;
      while (Date.now() < next) await delay(Math.max(1, next - Date.now()));
    }
  }
} finally {
  lab.db.close();
}
