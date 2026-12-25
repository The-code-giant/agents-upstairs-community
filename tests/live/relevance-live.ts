import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { Lab } from "../../server/lab.ts";
import { Runner } from "../../server/runtime/runner.ts";
import { Registry, catalog } from "../../server/extensions/extensions.ts";
import { buildPlan } from "../../server/operations/objectives.ts";
if (!process.argv.includes("--use-subscription"))
  throw Error("Explicit subscription approval required");
const lab = new Lab(":memory:");
try {
  const r = new Runner(lab, undefined, 2, 120000);
  lab.db.exec(
    "CREATE TABLE IF NOT EXISTS profiles(office TEXT PRIMARY KEY,name TEXT,objective TEXT)",
  );
  const employee = "studio-researcher",
    reg = new Registry(lab.db, r.team);
  const marker = randomUUID();
  const options = {
    goal: "For this synthetic orchard test, quote the exact orchard sample identifier from supplied reference text in the deliverable. If missing, say identifier unavailable. Do not guess. Keep each field short.",
    employee,
    skills: true,
    recall: false,
    approved: false,
  };
  for (let i = 0; i < 10; i++)
    reg.apply("studio", {
      kind: "install",
      employee,
      spec: {
        ...catalog[0],
        id: "decoy-" + i,
        title: "Banana storage",
        skill: "Unrelated material " + i,
      },
    });
  for (const bound of [false, true]) {
    if (bound)
      reg.apply("studio", {
        kind: "install",
        employee,
        spec: {
          ...catalog[0],
          id: "orchard-records",
          title: "Orchard inventory",
          skill: "Orchard sample identifier = " + marker,
        },
      });
    const plan = buildPlan(r, "studio", options);
    assert(!plan.prompt.includes("Unrelated material"));
    assert.equal(plan.prompt.includes(marker), bound);
    const job = await r.run(
      "studio",
      { event: plan.event, employee, chain: ["codex"] },
      false,
      plan,
    );
    console.log({
      bound,
      state: job.state,
      tokens: job.attempts[0]?.tokens,
      usage: job.attempts[0]?.usage,
      promptChars: plan.prompt.length,
      matched: job.output?.includes(marker),
      pins: plan.checklistPins?.length,
    });
    assert.equal(job.state, "Awaiting review");
    assert.equal(job.output?.includes(marker), bound);
    if (!bound)
      assert.match(job.output!, /unavailable|not provided|not available/i);
  }
} finally {
  lab.db.close();
}
