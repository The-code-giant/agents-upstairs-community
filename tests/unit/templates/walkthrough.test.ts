import { walkthrough } from "../../../server/templates/walkthrough.ts";
import assert from "node:assert/strict";
import test from "node:test";
test("offline walkthrough runs in isolation with reproducible evidence", async () => {
  const a = await walkthrough();
  assert.equal(a.steps.length, 2);
  assert.match(a.steps[1].output, /12 units/);
  assert.deepEqual(await walkthrough(), a);
});
