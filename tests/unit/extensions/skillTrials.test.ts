import { test } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { SkillWorkshop } from "../../../server/extensions/skillWorkshop";
import { Registry } from "../../../server/extensions/extensions";

const o = "studio",
  employee = "studio-researcher";
const base = {
  title: "Delivery review",
  purpose: "Classify delivery requests",
  steps: "Use old criteria",
  sample: "Sample order yesterday",
  required: "Sample answer",
  forbidden: "Tomorrow",
};
const fields = { ...base, steps: "Use revised criteria" };
const cases = [
  { example: "New order in May", expected: "Pending review" },
  { example: "New order in June", expected: "Date requested" },
];
async function fixture(mode = "win") {
  const lab = new Lab(":memory:"),
    prompts: string[] = [];
  const r: Runner = new Runner(
    lab,
    async (_, prompt) => {
      if (!prompt.includes("Internal fictional exercise"))
        return { status: "ok", tokens: 10, text: "Sample answer" };
      prompts.push(prompt);
      if (mode === "drift") r.settings.set(o, employee, { effort: "medium" });
      if (mode === "hold") r.holds.change(o, true, 0);
      if (mode === "quota") return { status: "quota" };
      const right =
        mode === "tie" || (prompt.includes(fields.steps) && mode !== "lose");
      return {
        status: "ok",
        tokens: mode === "cost" ? 100000 : 12,
        text: right
          ? " " + cases[prompt.includes("May") ? 0 : 1].expected + "\n"
          : "Wrong",
      };
    },
    30,
    800000,
  );
  const w = new SkillWorkshop(r, mode !== "unset");
  let p = await w.act(o, { op: "save", fields: base, employee });
  const cmd = (op: string, extra = {}) => ({
    op,
    id: p.id,
    revision: p.revision,
    employee,
    confirm: true,
    ...extra,
  });
  const act = async (op: string, extra = {}) =>
    (p = await w.act(o, cmd(op, extra)));
  await act("test");
  await act("approve");
  await act("save", { fields });
  await act("test");
  return { lab, r, w, cmd, act, prompts, reg: new Registry(lab.db, r.team) };
}
test("paired procedures use fresh cases, keep answers local and bind activation to the completed comparison", async (t) => {
  const { lab, r, w, cmd, act, prompts, reg } = await fixture();
  t.after(() => lab.db.close());
  for (const bad of [
    [cases[0], cases[0]],
    [cases[0], { ...cases[1], example: base.sample }],
  ])
    await assert.rejects(act("compare", { cases: bad }));
  await assert.rejects(w.act(o, cmd("compare", { cases }), async () => false));
  assert.equal(prompts.length, 0);
  const old = cmd("approve");
  const p = await act("compare", { cases });
  assert.equal(p.comparison?.status, "Improved");
  assert.deepEqual(
    p.comparison?.rows.map((x) => x.pass),
    [false, true, true, false],
  );
  assert.equal(prompts.length, 4);
  for (const prompt of prompts)
    for (const c of cases) assert(!prompt.includes(c.expected));
  assert.equal(reg.check(o, p.key, employee).skill, base.steps);
  await assert.rejects(w.act(o, old));
  await assert.rejects(act("compare", { cases }), /already/);
  const reopened = new SkillWorkshop(r, true);
  assert.deepEqual(
    reopened.list(o, employee).items[0].comparison,
    p.comparison,
  );
  const next = await reopened.act(o, cmd("approve"));
  assert.equal(reg.check(o, p.key, employee).skill, fields.steps);
  reg.apply(o, { kind: "rollback", id: p.key, hash: next.installed });
  assert.equal(reg.check(o, p.key, employee).skill, base.steps);
});
for (const [mode, expected, count] of [
  ["tie", "No gain", 4],
  ["lose", "No gain", 2],
  ["cost", "Stopped", 1],
  ["quota", "Stopped", 1],
  ["hold", "Stopped", 1],
  ["drift", "Stopped", 1],
] as const)
  test("comparison stops safely on " + mode, async (t) => {
    const { lab, r, act, prompts, reg } = await fixture(mode);
    t.after(() => lab.db.close());
    const p = await act("compare", { cases });
    assert.equal(p.comparison?.status, expected);
    assert.equal(prompts.length, count);
    await assert.rejects(act("approve"));
    assert.equal(reg.check(o, p.key, employee).skill, base.steps);
    assert.equal(
      lab.db.prepare("SELECT count(*) n FROM skill_cases").get()?.n,
      3, // One training example and both withheld cases.
    );
  });
test("an altered comparison cannot authorize activation", async (t) => {
  const { lab, act } = await fixture();
  t.after(() => lab.db.close());
  await act("compare", { cases });
  lab.db.exec("UPDATE skill_trials SET body='{}'");
  await assert.rejects(act("approve"), /winning/);
});
test("a prior sample cannot become a fresh case after editing, even on another tab", async (t) => {
  const { lab, act, prompts } = await fixture();
  t.after(() => lab.db.close());
  await act("save", { fields: { ...fields, sample: "New training record" } });
  await act("test");
  await assert.rejects(
    act("compare", {
      cases: [
        cases[0],
        { example: base.sample.toUpperCase() + "!", expected: "A" },
      ],
    }),
    /already/,
  );
  assert.equal(prompts.length, 0);
  const p = await act("compare", { cases });
  assert.equal(p.comparison?.status, "Improved");
  lab.db.exec("UPDATE skill_trials SET record='{}'");
  await assert.rejects(act("approve"), /winning/);
});
test("one of two competing comparison requests spends runs", async (t) => {
  const { lab, cmd, w, prompts } = await fixture();
  t.after(() => lab.db.close());
  const request = cmd("compare", { cases });
  const result = await Promise.allSettled([
    w.act(o, request),
    w.act(o, request),
  ]);
  assert.equal(result.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(prompts.length, 4);
});
test("non-fixture comparisons refuse a floating model before claiming any cases", async (t) => {
  const { lab, act, prompts } = await fixture("unset");
  t.after(() => lab.db.close());
  await assert.rejects(act("compare", { cases }), /specific Codex model/);
  assert.equal(prompts.length, 0);
  assert.equal(
    lab.db.prepare("SELECT count(*) n FROM skill_trials").get()?.n,
    0,
  );
});
test("multiline comparison and trimmed responses allow a later title-only update", async (t) => {
  const { lab, act } = await fixture();
  t.after(() => lab.db.close());
  const p = await act("compare", {
    cases: [{ ...cases[0], example: "New order\nin May" }, cases[1]],
  });
  assert.equal(p.comparison?.status, "Improved");
  await act("approve");
  const changed = await act("save", {
    fields: { ...fields, title: "Review shipments" },
  });
  assert(!changed.comparison);
  await act("test");
  assert((await act("approve")).installed);
});
test("withdrawn capacity while waiting for confirmation does not consume fresh cases", async (t) => {
  const { lab, w, cmd, prompts, r } = await fixture();
  t.after(() => lab.db.close());
  await assert.rejects(
    w.act(o, cmd("compare", { cases }), async () => {
      r.limits(o, 3, 0);
      return true;
    }),
    /Availability changed/,
  );
  assert.equal(prompts.length, 0);
  assert.equal(
    lab.db.prepare("SELECT count(*) n FROM skill_trials").get()?.n,
    0,
  );
  assert.equal(
    lab.db.prepare("SELECT count(*) n FROM skill_cases").get()?.n,
    1,
  );
});
