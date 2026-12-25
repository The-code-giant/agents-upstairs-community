import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { workReport } from "../../../src/projects/workLookup.ts";
const o = "studio",
  worker = o + "-researcher";
const goal = () => ({
  id: randomUUID(),
  goal: "Review inventory",
  employee: worker,
  recall: false,
  limit: 3,
  due: "",
  watch: { target: "draft", deadline: Date.now() + 60000 },
});
const finish = JSON.stringify({ action: "finish", reason: "Checked" });
test("one durable decision despite repeated comments, restart and clock rollback, owner release respects broader hold", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(lab, async () => ({
    status: "ok",
    text: ++calls === 1 ? "Draft" : finish,
    tokens: 3,
  }));
  const desk = new OfficeService(new Conversations(r));
  try {
    const input = goal();
    assert.throws(
      () =>
        desk.start(o, {
          ...input,
          watch: { ...input.watch, deadline: Date.now() - 1 },
        }),
      /future/,
    );
    desk.start(o, input);
    const original = desk.list(o)[0];
    desk.flagMissed(JSON.stringify(["cloud"]), input.watch.deadline);
    assert(!desk.list(o)[0].watch?.raised);
    desk.flagMissed(null, input.watch.deadline);
    for (let i = 0; i < 4; i++) {
      desk.change(o, {
        id: input.id,
        op: "comment",
        text: "Status " + i,
        revision: i,
      });
      await desk.resume(o);
    }
    const restart = new OfficeService(new Conversations(r));
    restart.flagMissed(null, input.watch.deadline + 40000);
    await restart.resume(o);
    const [p] = restart.view(o).projects;
    assert.equal(calls, 0);
    assert(p.checkpointWaiting);
    assert.equal(p.watch!.raised, input.watch.deadline);
    assert.equal(p.watch!.id, original.watch!.id);
    const people = desk.c.people(o);
    const rows = workReport(
      { mode: "attention" },
      people[0],
      people,
      desk.list(o),
    );
    assert.equal(rows.length, 1);
    assert.match(rows[0].step, /missed checkpoint.*Office manager/);
    const action = {
      kind: "monitor",
      id: p.id,
      revision: p.revision,
      prior: p.watch!.id,
      confirm: true,
    };
    await assert.rejects(desk.act("cloud", action));
    await assert.rejects(desk.act(o, { ...action, confirm: false }));
    await assert.rejects(desk.act(o, { ...action, prior: null }));
    r.holds.change(o, true, 0);
    await desk.act(o, action);
    await desk.resume(o);
    assert.equal(calls, 0);
    await assert.rejects(desk.act(o, action));
    r.holds.change(o, false, 1);
    await desk.resume(o);
    const [end] = desk.list(o);
    assert.equal(end.state, "Ready");
    assert.equal(calls, 2);
    assert.equal(
      end.log.filter((e) => e.text.startsWith("Missed First")).length,
      1,
    );
  } finally {
    lab.db.close();
  }
});
test("a late draft may settle but cannot trigger review until the founder releases the checkpoint", async () => {
  const lab = new Lab(":memory:");
  let calls = 0,
    release!: () => void;
  const r = new Runner(lab, async () => {
    if (++calls === 1)
      await new Promise<void>((resolve) => (release = resolve));
    return { status: "ok", text: calls === 1 ? "Delivery" : finish, tokens: 3 };
  });
  const desk = new OfficeService(new Conversations(r));
  try {
    const g = goal();
    desk.start(o, g);
    const pending = desk.resume(o);
    const [p] = desk.list(o);
    const action = {
      kind: "monitor",
      id: p.id,
      prior: p.watch!.id,
      revision: p.revision,
      confirm: true,
    };
    await assert.rejects(desk.act(o, action), /finish/);
    desk.flagMissed(null, g.watch.deadline);
    release();
    await pending;
    const [late] = desk.view(o).projects;
    assert.equal(late.state, "Review");
    assert(late.watch!.delivered);
    assert(late.checkpointWaiting);
    assert.equal(late.tickets[0].output, "Delivery");
    assert.equal(calls, 1);
    await desk.act(o, { ...action, revision: late.revision });
    await desk.resume(o);
    assert.equal(calls, 2);
    assert.equal(desk.list(o)[0].state, "Ready");
  } finally {
    lab.db.close();
  }
});
test("an extension replaces only the missed obligation and delivery satisfies it once", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const desk = new OfficeService(
    new Conversations(
      new Runner(lab, async () => ({
        status: "ok",
        text: ++calls === 1 ? "Draft" : finish,
        tokens: 1,
      })),
    ),
  );
  try {
    const g = goal();
    desk.start(o, g);
    desk.flagMissed(null, g.watch.deadline);
    const [p] = desk.list(o);
    const next = {
      kind: "monitor",
      id: p.id,
      revision: p.revision,
      prior: p.watch!.id,
      confirm: true,
      watch: { target: "ready", deadline: Date.now() + 120000 },
    };
    await desk.act(o, next);
    await desk.resume(o);
    desk.flagMissed(null, next.watch.deadline + 1);
    const [end] = desk.view(o).projects;
    assert.notEqual(p.watch!.id, end.watch!.id);
    assert(end.watch!.delivered);
    assert(!end.checkpointWaiting);
    assert.equal(end.used, 2);
    assert.equal(end.limit, 3);
    assert.equal(end.state, "Ready");
    await assert.rejects(desk.act(o, next));
  } finally {
    lab.db.close();
  }
});

import { organize, chart } from "../../../server/team/organization.ts";
import { Host } from "../../../server/operations/workflows.ts";
test("a department's lead sees a single local follow-up with no extra authority or model cost", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(lab, async () => {
    calls++;
    throw Error("no model");
  });
  const desk = new OfficeService(new Conversations(r));
  try {
    const [s] = chart(desk.c, o);
    organize(
      desk.c,
      o,
      [
        { ...s, lead: "Taylor" },
        { ...s, name: "Taylor", department: "Operations" },
      ],
      true,
    );
    const lead = desk.c.people(o).find((x) => x.name === "Taylor")!;
    const g = goal();
    desk.start(o, g);
    desk.flagMissed(null, g.watch.deadline);
    const [p] = desk.view(o).projects;
    assert.equal(p.watch?.lead, lead.id);
    assert.equal(p.actor, worker);
    assert.equal(
      new Host(r, () => false).view(o).projects[0].checkpointWaiting,
      true,
    );
    await desk.c.ask(
      o,
      lead.id,
      "What do you need from me?",
      randomUUID(),
      false,
      [],
      desk.list(o),
    );
    assert.match(
      desk.c.history(o, lead.id)[0].reply!,
      /missed checkpoint.*Taylor/,
    );
    assert.equal(calls, 0);
    desk.change(o, { id: p.id, revision: p.revision, op: "cancel" });
    assert(!desk.view(o).projects[0].checkpointWaiting);
  } finally {
    lab.db.close();
  }
});

test("owner revision of a late reviewed result releases only its completed checkpoint", async () => {
  const lab = new Lab(":memory:");
  let calls = 0,
    release!: () => void;
  const r = new Runner(
    lab,
    async () => {
      const n = ++calls;
      if (n === 2) await new Promise<void>((resolve) => (release = resolve));
      return { status: "ok", tokens: 1, text: n % 2 ? "Draft " + n : finish };
    },
    10,
    300000,
  );
  const desk = new OfficeService(new Conversations(r));
  try {
    const g = goal();
    g.watch.target = "ready";
    g.limit = 4;
    desk.start(o, g);
    const running = desk.resume(o);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 2);
    desk.flagMissed(null, g.watch.deadline);
    release();
    await running;
    const [late] = desk.view(o).projects;
    assert.equal(late.state, "Ready");
    assert(late.checkpointWaiting);
    desk.change(o, {
      op: "comment",
      text: "Checking",
      id: g.id,
      revision: late.revision,
    });
    const [still] = desk.view(o).projects;
    assert(still.checkpointWaiting);
    await desk.act(o, {
      kind: "change",
      op: "revise",
      id: g.id,
      revision: still.revision,
      text: "Include the source",
    });
    await desk.resume(o);
    const [end] = desk.view(o).projects;
    assert.equal(end.state, "Ready");
    assert(!end.checkpointWaiting);
    assert(end.watch?.released);
    assert.equal(end.limit, 4);
    assert.equal(end.used, 4);
    assert.equal(end.tickets[0].output, "Draft 3");
  } finally {
    lab.db.close();
  }
});
