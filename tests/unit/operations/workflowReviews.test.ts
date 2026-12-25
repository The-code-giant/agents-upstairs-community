import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { sampleWorkflow } from "../../fixtures/workflowFixture.ts";
import { reviewPage, reviewCount, decide } from "../../../server/operations/workflowReviews.ts";
test("older approvals survive history windows, mutations between pages, siblings and replay", async () => {
  const lab = new Lab(":memory:");
  try {
    const { h, m } = await sampleWorkflow(lab);
    const db = lab.db,
      r = h.runner;
    const first = h.view("studio").missions[0];
    assert.equal(first.state, "Ready for owner");
    for (let i = 1; i <= 202; i++) {
      const id = "clone" + i,
        event = "flow-" + id;
      const a = first.artifacts[0];
      db.prepare("INSERT INTO missions VALUES(?,?,?)").run(
        "studio",
        id,
        JSON.stringify({ ...first, id, artifacts: [{ ...a, event }] }),
      );
      db.prepare(
        "INSERT INTO work SELECT ?,office,?,json_set(body,'$.event',?,'$.id',?) FROM work WHERE office='studio' AND event=?",
      ).run(id, event, event, id, a.event);
    }
    assert(!h.view("studio").missions.some((x) => x.id === m.id));
    assert.equal(reviewCount(r, "studio"), 203);
    assert.equal(reviewCount(r, "cloud"), 0);
    const page = reviewPage(r, "studio", 0);
    assert.equal(page.items[0].id, m.id);
    const { event, revision } = page.items[0].steps[0];
    const input = { event, revision, id: m.id, choice: "accept" };
    assert.throws(() => decide(r, "cloud", input));
    assert.throws(() => decide(r, "studio", { ...input, id: "clone1" }));
    assert.throws(() =>
      decide(r, "studio", { ...input, revision: "0".repeat(64) }),
    );
    db.prepare(
      "UPDATE missions SET body=json_set(body,'$.state','Canceled') WHERE id=?",
    ).run(m.id);
    assert.throws(() => decide(r, "studio", input));
    db.prepare(
      "UPDATE missions SET body=json_set(body,'$.state','Ready for owner') WHERE id=?",
    ).run(m.id);
    for (const step of reviewPage(r, "studio", 0).items[0].steps) {
      const vote = { ...input, event: step.event, revision: step.revision };
      decide(r, "studio", vote);
      assert.throws(() => decide(r, "studio", vote));
    }
    assert.equal(reviewCount(r, "studio"), 202);
    assert.equal(reviewPage(r, "studio", page.next!).items[0].id, "clone5");
  } finally {
    lab.db.close();
  }
});
