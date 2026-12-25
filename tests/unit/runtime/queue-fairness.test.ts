import { Director } from "../../../server/operations/director.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import assert from "node:assert/strict";
import test from "node:test";
test("disabled pipeline cannot starve an unrelated goal or revoke a good lesson", async () => {
  const r = new Runner(new Lab(":memory:"), async () => ({
    status: "ok",
    tokens: 1,
    text: JSON.stringify({
      deliverable: "Evidence · confirmed. Risks · open.",
      nextStep: "Review quantities",
      uncertainty: "Unknown",
      lesson: "Use recent stock",
    }),
  }));
  const d = new Director(r);
  r.db.exec("CREATE TABLE IF NOT EXISTS duty(office TEXT, enabled INTEGER)");
  for (let i = 0; i < 12; i++) {
    const m = d.plan("studio", "manager", "Check stock number " + i);
    m.grant.spec.trigger = "pipeline.changed";
    d.enqueue(m);
  }
  const goal = d.plan("studio", "manager", "Review inventory stock");
  d.enqueue(goal);
  await d.drain("studio");
  const result = d.list("studio").missions[0];
  assert.equal(result.state, "Ready for owner");
  const event = result.artifacts[1].event;
  r.review("studio", event, true, true);
  const trial = d.plan(
    "studio",
    "manager",
    "Prepare inventory assessment",
    true,
  );
  assert.equal(trial.lesson?.event, event);
  d.enqueue(trial);
  r.team.apply("studio", { kind: "retire", employee: "studio-researcher" });
  await d.drain("studio");
  assert.equal(d.list("studio").missions[0].state, "Needs reassignment");
  assert.equal(d.lesson("studio", "manager", goal.grant.slug)?.event, event);
});
