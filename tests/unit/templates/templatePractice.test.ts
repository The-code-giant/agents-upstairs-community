import test from "node:test";
import assert from "node:assert/strict";
import {
  initial,
  practiceStep as step,
  totals,
} from "../../../plugins/templates/templatePractice.ts";
test("inventory requires exception resolution and current count evidence", () => {
  const ready = step(initial, { kind: "resolve" });
  const verified = step(ready, { kind: "count" });
  assert.equal(step(initial, { kind: "count" }), initial);
  assert.equal(step(ready, { kind: "apply" }), ready);
  const changed = step(verified, { kind: "role", role: "Stock controller" });
  assert.equal(step(changed, { kind: "apply" }).stock, 8);
  const done = step(verified, { kind: "apply" });
  assert.equal(done.stock, 12);
  assert.equal(step(done, { kind: "apply" }), done);
});
test("channel grants never replace exact content review", () => {
  assert.equal(step(initial, { kind: "queue" }), initial);
  const allowed = step(initial, { kind: "grant" });
  assert.equal(step(allowed, { kind: "publish" }), allowed);
  const q = step(allowed, { kind: "queue" });
  for (const invalid of [
    step(q, { kind: "grant" }),
    step(q, { kind: "role", role: "Writer" }),
    step(q, { kind: "edit", copy: q.copy, channel: "Website" }),
    step(q, { kind: "edit", channel: q.channel, copy: "Changed" }),
  ]) {
    assert.equal(step(invalid, { kind: "publish" }).published, undefined);
  }
  const done = step(q, { kind: "publish" });
  assert.deepEqual(done.published, {
    channel: initial.channel,
    copy: initial.copy,
  });
  assert.equal(step(done, { kind: "publish" }), done);
});
test("all template roles removable and totals hidden until opted in", () => {
  let empty = initial;
  for (const role of initial.roles) empty = step(empty, { kind: "role", role });
  assert.deepEqual(empty.roles, []);
  assert.equal(totals(empty), undefined);
  const shared = step(empty, { kind: "share" });
  assert.deepEqual(
    totals(shared)?.map((r) => r.count),
    [0, 0, 0],
  );
  assert.equal(totals(step(shared, { kind: "share" })), undefined);
  assert.equal(step(shared, { kind: "reset" }), initial);
});
