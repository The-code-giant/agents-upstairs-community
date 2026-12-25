import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { createCompany } from "../../../server/team/companies.ts";
import { serve } from "../../../server/http.ts";
import { progress } from "../../../server/projects/progress.ts";
test("arbitrary company starts with isolated staff, no credentials and no implicit grants", () => {
  const lab = new Lab(":memory:"),
    s = serve(lab);
  const r = new Runner(lab);
  const input = {
    name: "Orchid Nursery",
    type: "Horticulture",
    job: "Prepare ordering plan",
    employee: "Coordinator",
    role: "Planner",
    signal: "current stock count",
    contact: "confirmed supplier",
  };
  const o = createCompany(r, input);
  assert.throws(() => createCompany(r, input));
  assert.equal(r.list(o).team.allowHiring, false);
  assert.equal(r.team.authorized(o, "studio-researcher"), false);
  assert.equal(r.team.authorized(o, o + "-researcher"), true);
  assert.equal(
    progress(r).businesses.find((b) => b.id === o)?.name,
    input.name,
  );
  assert.equal(r.list(o).jobs.length, 0);
  assert.equal(lab.get(o).history[0].note.includes(input.contact), true);
  assert.throws(() => new Lab(":memory:").get(o));
  s.close();
});
