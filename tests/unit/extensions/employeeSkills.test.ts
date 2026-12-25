import { test } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { identity } from "../../../server/workspace/identity.ts";
import { saveSkills } from "../../../server/extensions/employeeSkills.ts";
test("employee skills are inert, scoped and revision checked", () => {
  const l = new Lab(":memory:"),
    r = new Runner(l),
    c = new Conversations(r);
  try {
    const person = c.people("studio")[1],
      snapshot = () => identity(r, "studio", person).skills;
    const input = { person: person.id, revision: 0, packs: ["Engineering"] };
    assert.throws(() => saveSkills(r, "apps", input));
    assert.throws(() =>
      saveSkills(r, "studio", { ...input, packs: ["script"] }),
    );
    saveSkills(r, "studio", input);
    assert(snapshot().includes("Trace defects"));
    assert.throws(() => saveSkills(r, "studio", input));
    saveSkills(r, "studio", { ...input, revision: 1, packs: [] });
    assert(!snapshot().includes("Trace defects"));
    assert.equal(r.list("studio").jobs.length, 0);
  } finally {
    l.db.close();
  }
});
