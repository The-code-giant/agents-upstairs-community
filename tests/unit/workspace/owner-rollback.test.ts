import { Runner } from "../../../server/runtime/runner.ts";
import { Lab } from "../../../server/lab.ts";
import { Director } from "../../../server/operations/director.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("owner rejection overrides a structurally passing lesson trial", async () => {
  const r = new Runner(
    new Lab(":memory:"),
    async () => ({
      status: "ok",
      tokens: 10,
      text: JSON.stringify({
        deliverable: "Evidence is present. Risks remain.",
        nextStep: "Verify counts",
        uncertainty: "Unknown",
        lesson: "Check totals twice",
      }),
    }),
    6,
    100000,
  );
  const d = new Director(r);
  const plan = (s: string) => d.plan("studio", "manager", s, true);
  d.enqueue(plan("Assess stock inventory"));
  await d.drain("studio");
  r.review(
    "studio",
    d.list("studio").missions[0].artifacts[1].event,
    true,
    true,
  );
  const trial = plan("Review stock inventory");
  assert(trial.lesson);
  d.enqueue(trial);
  await d.drain("studio");
  const completed = d.list("studio").missions[0];
  assert.equal(completed.state, "Ready for owner");
  r.review("studio", completed.artifacts[1].event, false);
  assert.equal(plan("Review inventory again").lesson, undefined);
  assert.equal(
    r.db.prepare("select state from canaries").get()?.state,
    "Rolled back",
  );
});
