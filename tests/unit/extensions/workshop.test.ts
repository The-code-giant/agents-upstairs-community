import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { SkillWorkshop } from "../../../server/extensions/skillWorkshop";
import { Registry } from "../../../server/extensions/extensions";

const employee = "studio-researcher",
  office = "studio";
const fields = {
  title: "Review a quote",
  purpose: "Review quotes for missing due dates",
  steps: "Flag a missing due date.",
  sample: "Quote Q5 has no deadline.",
  required: "Missing deadline",
  forbidden: "January",
};
const create = { op: "save", employee, fields };
test("a specialist can propose, test and improve, but only a current founder approval can grant or replace", async () => {
  const lab = new Lab(":memory:");
  const prompts: string[] = [];
  const r = new Runner(
    lab,
    async (_, prompt) => {
      prompts.push(prompt);
      return {
        status: "ok",
        tokens: 15,
        text: prompt.includes("AUTHOR")
          ? "Check the deadline and price."
          : "Missing deadline for quote Q5.",
      };
    },
    10,
    300000,
  );
  const reg = new Registry(lab.db, r.team);
  const act = (action: object) =>
    new SkillWorkshop(r, true).act(office, { employee, ...action });
  try {
    let item = await act(create);
    const use = (op: string, extra = {}) => ({
      op,
      id: item.id,
      revision: item.revision,
      confirm: true,
      ...extra,
    });
    await assert.rejects(act(use("approve")));
    await assert.rejects(act(use("test", { confirm: false })));
    item = await act(use("suggest"));
    assert.equal(item.fields.steps, "Check the deadline and price.");
    assert.equal(item.author?.engine, "fixture");
    item = await act(use("test"));
    assert(!prompts[1].includes(fields.required));
    assert(!prompts[1].includes(fields.forbidden));
    assert(item.proof?.passed);
    assert.equal(reg.list(office).installed.length, 0);
    const stale = use("approve");
    item = await act(
      use("save", { fields: { ...fields, steps: "Review the price." } }),
    );
    assert(!item.proof);
    await assert.rejects(act(stale), /changed/);
    await assert.rejects(act(use("approve")));
    assert.equal(reg.list(office).installed.length, 0);
    item = await act(use("test"));
    await assert.rejects(act(use("approve", { confirm: false })));
    item = await act(use("approve"));
    assert.equal(
      reg.check(office, item.key, employee).skill,
      "Review the price.",
    );
    assert.equal(reg.list("cloud").installed.length, 0);
    const v1 = reg.list(office).installed[0];
    item = await act(use("save", { fields }));
    assert.equal(reg.list(office).installed[0].hash, v1.hash);
    item = await act(use("test"));
    item = await act(use("approve"));
    const v2 = reg.list(office).installed[0];
    assert.notEqual(v2.hash, v1.hash);
    reg.apply(office, { kind: "rollback", id: item.key, hash: v2.hash });
    assert.equal(reg.check(office, item.key, employee).skill, v1.spec.skill);
    assert.equal(prompts.length, 4);
  } finally {
    lab.db.close();
  }
});
test("failed assertions, settings changes, cross-office replay, and concurrent edits block activation", async () => {
  const lab = new Lab(":memory:");
  let answer = "Missing deadline in January";
  const r = new Runner(
    lab,
    async () => ({ status: "ok", tokens: 10, text: answer }),
    8,
    240000,
  );
  const w = new SkillWorkshop(r, true);
  let item = await w.act(office, create);
  const use = (op: string) => ({
    op,
    employee,
    id: item.id,
    revision: item.revision,
    confirm: true,
  });
  try {
    item = await w.act(office, use("test"));
    assert.equal(item.proof?.passed, false);
    await assert.rejects(w.act(office, use("approve")));
    answer = "Missing deadline";
    item = await w.act(office, use("test"));
    await assert.rejects(
      w.act("cloud", { ...use("approve"), employee: "cloud-researcher" }),
    );
    r.settings.set(office, employee, { effort: "high" });
    await assert.rejects(w.act(office, use("approve")), /changed|test/i);
    assert(!new Registry(lab.db, r.team).list(office).installed.length);
    await w.act(office, use("discard"));
    assert.equal(w.list(office, employee).items.length, 0);
  } finally {
    lab.db.close();
  }
});

test("editing during a provider call discards the late proposal and denials use no calls", async () => {
  let release!: () => void, started!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve)),
    began = new Promise<void>((resolve) => (started = resolve));
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(lab, async () => {
    calls++;
    started();
    await held;
    return { status: "ok", text: "Late proposal", tokens: 10 };
  });
  const w = new SkillWorkshop(r, true);
  try {
    const first = await w.act(office, create);
    const action = {
      op: "suggest",
      employee,
      id: first.id,
      revision: first.revision,
      confirm: true,
    };
    await assert.rejects(
      w.act(office, action, async () => false),
      /No subscription/,
    );
    assert.equal(calls, 0);
    const pending = w.act(office, action);
    await began;
    const next = await w.act(office, {
      ...create,
      id: first.id,
      revision: first.revision,
      fields: { ...fields, steps: "Updated while waiting." },
    });
    release();
    await assert.rejects(pending, /changed/);
    assert.deepEqual(
      w.list(office, employee).items[0],
      JSON.parse(JSON.stringify(next)),
    );
    assert.equal(calls, 1);
  } finally {
    release();
    lab.db.close();
  }
});

test("receipts, grants and draft revisions roll back together when audit storage fails", async () => {
  const lab = new Lab(":memory:");
  const r = new Runner(lab, async () => ({
    status: "ok",
    text: "Missing deadline",
    tokens: 7,
  }));
  const w = new SkillWorkshop(r, true),
    reg = new Registry(lab.db, r.team);
  try {
    let item = await w.act(office, create);
    const use = (op: string) => ({
      op,
      employee,
      id: item.id,
      revision: item.revision,
      confirm: true,
    });
    item = await w.act(office, use("test"));
    await assert.rejects(
      new SkillWorkshop(r, false).act(office, use("approve")),
    );
    lab.db.exec(
      "CREATE TRIGGER reject_receipt BEFORE INSERT ON skill_approvals BEGIN SELECT RAISE(ABORT,'fixture refusal'); END",
    );
    await assert.rejects(w.act(office, use("approve")), /fixture refusal/);
    assert.equal(reg.list(office).installed.length, 0);
    assert.equal(w.list(office, employee).items[0].revision, item.revision);
    lab.db.exec("DROP TRIGGER reject_receipt");
    item = await w.act(office, use("approve"));
    assert.equal(reg.list(office).installed.length, 1);
    assert.equal(
      lab.db.prepare("SELECT count(*) n FROM skill_approvals").get()?.n,
      1,
    );
  } finally {
    lab.db.close();
  }
});

test("accepted work is scoped to its author and no model runs until requested", async () => {
  const lab = new Lab(":memory:");
  const r = new Runner(lab, async () => {
    throw Error("No calls");
  });
  const w = new SkillWorkshop(r, true);
  try {
    const insert = lab.db.prepare("INSERT INTO work VALUES(?,?,?,?)");
    for (const [id, worker, state] of [
      ["one", employee, "Accepted"],
      ["two", "studio-manager", "Accepted"],
      ["three", employee, "Rejected"],
    ]) {
      insert.run(
        id,
        office,
        id,
        JSON.stringify({
          event: id,
          employee: worker,
          lessonApproved: true,
          answer: { lesson: "Check a reviewed result" },
          goal: "Review a quote",
          state,
        }),
      );
    }
    assert.deepEqual(
      w.list(office, employee).sources.map((s) => s.id),
      ["one"],
    );
    await assert.rejects(w.act(office, { ...create, source: "two" }));
    const item = await w.act(office, { ...create, source: "one" });
    assert.equal(item.source, "one");
    for (let n = 0; n < 16; n++)
      insert.run(
        "recent" + n,
        office,
        "recent" + n,
        JSON.stringify({
          event: "recent" + n,
          employee,
          lessonApproved: true,
          answer: { lesson: "Approved" },
          state: "Accepted",
        }),
      );
    assert(w.list(office, employee).sources.some((x) => x.id === "one"));
    lab.db.exec(
      "UPDATE work SET body=json_set(body,'$.lessonApproved',0) WHERE event='one'",
    );
    const view = w.list(office, employee);
    assert(!view.sources.some((x) => x.id === "one"));
    assert.deepEqual(view.unavailable, [item.id]);
    assert.equal(view.items[0].fields.steps, "");
    for (const op of ["suggest", "test", "approve", "save"])
      await assert.rejects(
        w.act(office, {
          ...create,
          op,
          id: item.id,
          revision: item.revision,
          confirm: true,
        }),
        /changed/,
      );
    await w.act(office, {
      employee,
      op: "discard",
      id: item.id,
      revision: item.revision,
      confirm: true,
    });
    assert.equal(r.list(office).used, 0);
  } finally {
    lab.db.close();
  }
});

test("a pause or exhausted quota keeps edits local and blocks provider work", async () => {
  for (const paused of [true, false]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const r = new Runner(
      lab,
      async () => {
        calls++;
        return { status: "ok", tokens: 1, text: "Missing deadline" };
      },
      paused ? 3 : 0,
    );
    const w = new SkillWorkshop(r, true);
    try {
      if (paused) r.holds.change(office, true, 0);
      const item = await w.act(office, create);
      assert(w.list(office, employee).reason);
      await assert.rejects(
        w.act(office, {
          employee,
          op: "test",
          id: item.id,
          revision: item.revision,
          confirm: true,
        }),
      );
      assert.equal(calls, 0);
      assert.equal(w.list(office, employee).items[0].proof, undefined);
    } finally {
      lab.db.close();
    }
  }
});
