import { Host } from "../../../server/operations/workflows.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("review decisions follow the evidence and stay within the topic", async () => {
  const h = new Host(
    new Runner(new Lab(":memory:"), async () => ({
      status: "ok",
      tokens: 1,
      text: JSON.stringify({
        deliverable: "Evidence reviewed. Risks are unverified.",
        lesson: "Check stock",
        nextStep: "Review stock",
        uncertainty: "Unknown",
      }),
    })),
    () => false,
  );
  const m = h.manager.plan("studio", "manager", "Review inventory and stock");
  h.manager.enqueue(m);
  await h.resume();
  const a = h.view("studio").missions[0].artifacts.at(-1)!;
  const choice = {
    kind: "review",
    id: m.id,
    event: a.event,
    accept: true,
    learn: true,
  };
  await assert.rejects(h.handle("cloud", choice));
  await h.handle("studio", choice);
  await assert.rejects(h.handle("studio", choice));
  assert.equal(
    h.manager.plan("studio", "manager", "Review current inventory", true).lesson
      ?.text,
    "Check stock",
  );
  assert.equal(
    h.manager.plan(
      "studio",
      "manager",
      "Review software release readiness",
      true,
    ).lesson,
    undefined,
  );
});
