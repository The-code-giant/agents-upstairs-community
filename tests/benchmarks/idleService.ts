// Standalone observation. No owner database, provider, launch agent or business schedule.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { Lab } from "../../server/lab.ts";
import { serve } from "../../server/http.ts";
import { classifyCoverage } from "./idleCoverage.ts";

const smoke = process.argv[2] === "--smoke";
assert(smoke || process.argv[2] === "--72h");
const interval = smoke ? 1000 : 60_000;
const duration = smoke ? 2000 : 72 * 3600_000;
const lab = new Lab(":memory:", false);
const key = randomBytes(32).toString("hex");
let calls = 0;
const service = serve(
  lab,
  key,
  "dist",
  undefined,
  undefined,
  undefined,
  async () => {
    calls++;
    throw Error("Unexpected inference");
  },
  undefined,
  true,
);
service.listen(0, "127.0.0.1");
await once(service, "listening");
try {
  const address = service.address();
  assert(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port + "/api/portfolio";
  const check = async (login: boolean) => {
    const r = await fetch(url, {
      headers: login ? { Authorization: "Bearer " + key } : {},
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
    await r.arrayBuffer();
    assert(
      login ? r.status === 200 : [401, 403].includes(r.status),
      "Unexpected authentication result " + r.status,
    );
  };
  const start = Date.now(),
    monotonic = performance.now();
  let previous = start,
    gap = 0;
  console.log(
    JSON.stringify({
      mode: smoke ? "smoke" : "72h",
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      start,
    }),
  );
  for (;;) {
    await check(true);
    await check(false);
    const now = Date.now();
    assert(now >= previous);
    gap = Math.max(gap, now - previous);
    previous = now;
    const elapsed = Math.floor(
      Math.min(now - start, performance.now() - monotonic),
    );
    const coverage = classifyCoverage(elapsed, interval, gap, duration);
    const { rss, heapUsed } = process.memoryUsage();
    const counts = lab.db
      .prepare(
        "SELECT (SELECT count(*) FROM worker_claims) claims,(SELECT count(*) FROM work) jobs",
      )
      .get()!;
    console.log(
      JSON.stringify({
        at: now,
        elapsed,
        gap,
        rss,
        heapUsed,
        calls,
        ...counts,
        coverage,
      }),
    );
    assert.equal(calls, 0);
    assert.equal(counts.jobs, 0);
    assert.equal(counts.claims, 0);
    if (coverage === "complete") break;
    assert.equal(coverage, "partial");
    await delay(interval);
  }
} finally {
  await service.drain();
  lab.db.close();
}
