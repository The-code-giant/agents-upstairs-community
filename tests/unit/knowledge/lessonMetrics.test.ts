import test from "node:test";
import assert from "node:assert/strict";
import { lessonOutcomes } from "../../../src/knowledge/lessonMetrics.ts";
const lesson = { id: "version2", employee: "writer", project: "original" };
function assignment() {
  const receipt = {
    actor: "writer",
    event: "run1",
    stage: "Assigned",
    at: 1,
    tokens: 13,
    memory: [lesson.id],
  };
  return {
    id: "new",
    goal: "Prepare draft",
    lessonIds: [lesson.id],
    state: "Complete",
    acceptedInternally: true,
    receipts: [
      receipt,
      { ...receipt },
      { ...receipt, event: "run2", at: 2, tokens: undefined },
    ],
    memory: { stale: false },
    log: [
      { kind: "draft", person: "writer", event: "run1" },
      { kind: "review", returned: true },
      { kind: "draft", person: "writer", event: "run2" },
      { kind: "review" },
    ],
    comparisons: [
      {
        valid: true,
        chainCurrent: true,
        issues: {},
        versions: [
          { entry: 0, findings: [1] },
          { entry: 2, findings: [3] },
        ],
      },
    ],
  } as unknown as Parameters<typeof lessonOutcomes>[1][number];
}
test("lesson version links only actual writer runs, preserving unknown usage separately", () => {
  const p = assignment();
  const [r] = lessonOutcomes(lesson, [p]);
  assert.deepEqual(
    [r.drafts, r.approved, r.returned, r.tokens, r.unknown],
    [2, 1, 1, 13, 1],
  );
  assert.equal(r.state, "Accepted internally");
  for (const other of [
    { ...lesson, id: "version1" },
    { ...lesson, employee: "reviewer" },
    { ...lesson, project: p.id },
  ])
    assert.deepEqual(lessonOutcomes(other, [p]), []);
  p.receipts!.forEach((r) => (r.memory = ["version1"]));
  assert.deepEqual(lessonOutcomes(lesson, [p]), []);
});
test("stale, canceled, orphan and invalid review records cannot count as verified successes", () => {
  const p = assignment();
  p.memory.stale = true;
  const [old] = lessonOutcomes(lesson, [p]);
  assert.equal(old.state, "Source changed");
  assert.equal(old.approved + old.returned, 0);
  p.memory.stale = false;
  p.state = "Canceled";
  assert.equal(lessonOutcomes(lesson, [p])[0].approved, 0);
  p.state = "Complete";
  p.comparisons[0].issues[1] = "Draft changed";
  p.log[2].event = "other";
  const [invalid] = lessonOutcomes(lesson, [p]);
  assert.equal(invalid.unverified, 2);
  assert.equal(invalid.returned + invalid.approved, 0);
  assert.equal(invalid.state, "Check evidence");
});
