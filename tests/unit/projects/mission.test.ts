import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Director } from "../../../server/operations/director.ts";
import { Vault } from "../../../server/workspace/vault.ts";
import assert from "node:assert/strict";
import test from "node:test";
test("one goal delegates with memory, checkpoints and resumes after staff replacement", async () => {
  const lab = new Lab(":memory:");
  const prompts: string[] = [];
  const r = new Runner(lab, async (_, prompt) => {
    prompts.push(prompt);
    if (prompts.length === 2) return { status: "quota", tokens: 1 };
    return {
      status: "ok",
      tokens: 1,
      text: JSON.stringify({
        deliverable: "Evidence: sample123. Risks: unknown.",
        nextStep: "Check stock against requested quantities",
        lesson: "Verify quantities",
        uncertainty: "Unknown",
      }),
    };
  });
  const d = new Director(r);
  new Vault(lab).handle("studio", {
    kind: "save",
    draft: { source: "Inventory", text: "Stock policy 1234" },
  });
  r.team.apply("studio", { kind: "policy", allowHiring: true });
  const hire = r.team
    .apply("studio", {
      kind: "hire",
      role: "Researcher",
      name: "Restock recommendation",
    })
    .employees.at(-1)!;
  const plan = d.plan(
    "studio",
    "manager",
    "Review inventory stock and reorder demand",
    true,
  );
  assert.equal(plan.grant.spec.id, "inventory");
  assert.equal(plan.grant.employees[1], hire.id);
  d.enqueue(plan);
  await d.drain("studio");
  assert.match(prompts[0], /Stock policy 1234/);
  assert.match(prompts[1], /Check stock against/);
  r.team.apply("studio", { kind: "retire", employee: hire.id });
  lab.db.exec("UPDATE holds SET until_ms=0");
  await new Director(r).drain("studio");
  assert.equal(d.list("studio").missions[0].state, "Needs reassignment");
  assert.throws(() => d.reassign("cloud", plan.id, "studio-researcher"));
  d.reassign("studio", plan.id, "studio-researcher");
  await new Director(r).drain("studio");
  const done = d.list("studio").missions[0];
  assert.equal(done.state, "Ready for owner");
  assert.equal(done.artifacts.length, 2);
  assert.equal(prompts.length, 3);
  const another = d.plan("studio", "manager", "Prepare a new analysis");
  d.enqueue(another);
  d.cancel("studio", another.id);
  await d.drain("studio");
  assert.equal(prompts.length, 3);
  assert.equal(d.list("studio").missions[0].state, "Canceled");
  assert.throws(() => d.reassign("studio", plan.id, "studio-researcher"));
});
