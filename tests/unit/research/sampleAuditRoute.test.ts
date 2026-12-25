import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sampleAuditRoute } from "../../../src/projects/workLinks";

test("sample audit restores just its step and leaves existing project links intact", () => {
  assert.deepEqual(sampleAuditRoute("?sample=audit"), {underlying:"", step:3});
  const base = "?project=" + randomUUID() + "&ticket=" + randomUUID();
  for (let step=1; step<=7; step++)
    assert.deepEqual(sampleAuditRoute(base+"&sample=audit&step="+step), {underlying:base,step});
});

test("sample audit rejects stale or ambiguous steps, decisions and unrelated parameters", () => {
  for (const extra of ["step=8","step=0","step=-1","step=1&step=1","sample=audit","accept=true","step=1.5","ticket=bad","project=bad","step="])
    assert.equal(sampleAuditRoute("?sample=audit&"+extra),undefined);
});
