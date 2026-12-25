import test from "node:test";
import assert from "node:assert/strict";
import catalog from "../../../sdk/catalog.json" with { type: "json" };
import { inspect } from "../../../sdk/workflows/workflow.ts";
test("offline catalog has unique signed manual workflows from one publisher", () => {
  const items = catalog.map(inspect);
  assert.equal(new Set(items.map((i) => i.slug)).size, items.length);
  assert.equal(new Set(items.map((i) => i.publisherKey)).size, 1);
  for (const b of catalog) {
    assert.equal(b.spec.trigger, "manual");
    assert.throws(() =>
      inspect({ ...b, spec: { ...b.spec, title: "Changed" } }),
    );
  }
});
