import test from "node:test";
import assert from "node:assert/strict";
import { handoff, type WorkProject } from "../../../src/projects/taskHandoff.ts";

function fixture() {
  const audit = {
    valid: true,
    current: true,
    bound: true,
    chainCurrent: true,
    versions: [{}, {}],
  };
  return {
    tickets: [{ accepted: true }, { accepted: false }],
    comparisons: [audit, { ...audit, valid: false }],
    memory: { stale: false },
    state: "Review",
    actor: "manager",
  } as unknown as WorkProject;
}
const name = (id: string) => (id === "manager" ? "Ari" : "Maya");
test("handoff keeps accepted history separate from current reviewer and paused work", () => {
  const p = fixture();
  assert.deepEqual(handoff(p, 0, name, "Office paused"), {
    next: "Passed to task 2",
    evidence: "Draft 2 · Reviewed",
  });
  assert.equal(handoff(p, 1, name, "").next, "Ari · Review the draft");
  assert.equal(handoff(p, 1, name, "Office paused").next, "Office paused");
  p.ownerPause = "Review";
  assert.match(handoff(p, 1, name, "").next, /Resume/);
  p.state = "Canceled";
  assert.equal(handoff(p, 1, name, "").next, "Canceled");
});
test("stale evidence and earlier revisions never inherit acceptance", () => {
  const p = fixture();
  p.comparisons[0].chainCurrent = false;
  assert.match(handoff(p, 0, name, "").evidence, /outdated/);
  assert.match(handoff(p, 0, name, "").next, /changed evidence/);
  p.comparisons[1].current = false;
  assert.match(handoff(p, 1, name, "").evidence, /Historical/);
  p.memory.stale = true;
  assert.match(handoff(p, 1, name, "").next, /saved notes/);
});
