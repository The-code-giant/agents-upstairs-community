import { generateKeyPairSync } from "node:crypto";
import { scaffold, pack, inspect } from "../../../sdk/workflows/workflow.ts";
import { Director } from "../../../server/operations/director.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("approved workflow lesson has one canary and rolls back on verification failure", async () => {
  const r = new Runner(new Lab(":memory:"), async (_, p) => ({
    status: "ok",
    tokens: 20,
    text: JSON.stringify({
      deliverable: p.includes("Group by source")
        ? "This has missing labels"
        : "Evidence available. Options include batching.",
      nextStep: "Review evidence",
      uncertainty: "Time unknown",
      lesson: "Group by source",
    }),
  }));
  const d = new Director(r);
  const w = pack(
    scaffold("research"),
    generateKeyPairSync("ed25519").privateKey,
  );
  const grant = d.install("studio", w, inspect(w).publisherKey, [
    "studio-researcher",
  ]);
  const go = (s: string) => d.plan("studio", grant.generation, s, true);
  d.enqueue(go("Assess the available figures"));
  await d.drain("studio");
  const j = r.list("studio").jobs[0];
  assert.equal(go("Evaluate costs").lesson, undefined);
  r.review("studio", j.event, true, true);
  const trial = go("Evaluate costs");
  assert.equal(trial.lesson?.text, "Group by source");
  d.enqueue(trial);
  assert.throws(() => d.enqueue(go("Second trial requested")));
  await d.drain("studio");
  assert.equal(d.list("studio").missions[0].state, "Blocked by verifier");
  assert.equal(go("New evaluation").lesson, undefined);
  assert.equal(r.list("studio").used, 2);
});
