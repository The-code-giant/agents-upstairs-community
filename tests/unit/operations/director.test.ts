import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Director } from "../../../server/operations/director.ts";
import { scaffold, pack, inspect } from "../../../sdk/workflows/workflow.ts";
import { generateKeyPairSync } from "node:crypto";
const spec = scaffold("research");
spec.steps.push({ ...spec.steps[0], title: "Verify costs" });
const signed = pack(spec, generateKeyPairSync("ed25519").privateKey),
  pin = inspect(signed).publisherKey;
test("delegation passes evidence across employees, survives a quota hold and emits a single reviewed artifact per step", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(lab, async (e, p) => {
    calls++;
    if (calls === 2) return { status: "quota", tokens: 4 };
    return {
      status: "ok",
      tokens: 30,
      text: JSON.stringify({
        deliverable: "Evidence · observed figures. Options · reduce overhead.",
        nextStep: "Check totals",
        uncertainty: "Unknown",
        lesson: "Check twice",
      }),
    };
  });
  const d = new Director(r);
  r.team.apply("studio", { kind: "policy", allowHiring: true });
  const hire = r.team
    .apply("studio", { kind: "hire", role: "Researcher", name: "Analyst" })
    .employees.at(-1)!.id;
  const g = d.install("studio", signed, pin, ["studio-researcher", hire]);
  assert.throws(() => d.plan("cloud", g.generation, "Find demand"));
  const m = d.plan("studio", g.generation, "Find demand");
  d.enqueue(m);
  d.enqueue(m);
  await d.drain("studio");
  assert.equal(d.list("studio").missions[0].state, "Waiting for quota");
  lab.db.exec("UPDATE holds SET until_ms=0");
  await new Director(r).drain("studio");
  const done = d.list("studio").missions[0];
  assert.equal(done.state, "Ready for owner");
  assert.equal(done.artifacts[1].employee, hire);
  await d.drain("studio");
  assert.equal(calls, 3);
});
test("revoked workflows and missing headings stop the next step", async () => {
  let calls = 0;
  const d = new Director(
    new Runner(new Lab(":memory:"), async () => {
      calls++;
      return {
        status: "ok",
        tokens: 35,
        text: JSON.stringify({
          deliverable: "No required material provided.",
          nextStep: "Check scope",
          lesson: "Retry",
          uncertainty: "Unknown",
        }),
      };
    }),
  );
  const g = d.install("studio", signed, pin, [
    "studio-researcher",
    "studio-researcher",
  ]);
  d.enqueue(d.plan("studio", g.generation, "Prepare an analysis"));
  await d.drain("studio");
  assert.equal(d.list("studio").missions[0].state, "Blocked by verifier");
  d.enqueue(d.plan("studio", g.generation, "Second analysis"));
  d.remove("studio", g.generation);
  await d.drain("studio");
  assert.equal(calls, 1);
});
