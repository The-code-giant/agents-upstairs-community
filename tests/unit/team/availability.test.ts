import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Host } from "../../../server/operations/workflows.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { upcoming } from "../../../server/operations/calendar.ts";

const o = "studio",
  worker = "studio-researcher",
  manager = "studio-manager";
const goal = () => ({
  goal: "Compare inventory evidence",
  employee: worker,
  id: randomUUID(),
  due: "",
  recall: false,
  limit: 5,
});
const hold = (
  desk: OfficeService,
  employee: string,
  held = true,
  revision = desk.c.r.holds.employee(o, employee).revision,
) =>
  desk.act(o, {
    kind: "employeeHold",
    employee,
    held,
    revision,
    confirm: true,
  });
test("employee pause rejects late chat and survives restart, stale actions and broader holds", async () => {
  const lab = new Lab(":memory:");
  let done!: () => void;
  let calls = 0;
  const runner = new Runner(lab, async () => {
    calls++;
    await new Promise<void>((resolve) => (done = resolve));
    return { status: "ok", text: "discard this answer", tokens: 5 };
  });
  const desk = new OfficeService(new Conversations(runner));
  try {
    const pending = desk.c.ask(
      o,
      worker,
      "Review this decision please",
      randomUUID(),
    );
    assert.equal(calls, 1);
    await hold(desk, worker);
    await assert.rejects(hold(desk, worker, false), /settle/);
    done();
    await pending;
    assert.equal(desk.c.history(o, worker)[0].reply, null);
    assert.equal(desk.c.history(o, worker)[0].state, "Canceled");
    assert(new Runner(lab).holds.employee(o, worker).held);
    assert(!runner.holds.employee("cloud", worker).held);
    await assert.rejects(hold(desk, "cloud-researcher"));
    await assert.rejects(hold(desk, worker, false, 0), /Refresh/);
    await assert.rejects(desk.c.ask(o, worker, "hi", randomUUID()), /paused/);
    assert.throws(() => desk.start(o, goal()), /paused/);
    runner.holds.change("*", true, 0);
    await assert.rejects(hold(desk, worker, false), /global/);
    assert.equal(calls, 1);
  } finally {
    lab.db.close();
  }
});
test("queued owner stays attached, manager pause holds only the review, resume consumes exactly one review", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(lab, async () => ({
    status: "ok",
    tokens: 3,
    text:
      ++calls === 1
        ? "Reviewed inventory"
        : JSON.stringify({ action: "finish", reason: "Verified" }),
  }));
  const desk = new OfficeService(new Conversations(r));
  try {
    desk.start(o, goal());
    await hold(desk, worker);
    await hold(desk, manager);
    await desk.resume(o);
    assert.equal(calls, 0);
    assert.equal(
      desk.view(o).projects[0].waitingFor,
      desk.person(o, worker).name,
    );
    await hold(desk, worker, false);
    await desk.resume(o);
    assert.equal(calls, 1);
    const p = desk.view(o).projects[0];
    assert.equal(p.state, "Review");
    assert.equal(p.tickets[0].employee, worker);
    assert.equal(p.waitingFor, desk.person(o, manager).name);
    await hold(desk, manager, false);
    await desk.resume(o);
    assert.equal(calls, 2);
    assert.equal(desk.list(o)[0].state, "Ready");
  } finally {
    lab.db.close();
  }
});
test("paused workflow keeps the original grant and no scheduled checks run until release", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(lab, async () => {
    calls++;
    return {
      status: "ok",
      tokens: 2,
      text: JSON.stringify({
        deliverable: "Evidence checked with remaining risks documented.",
        lesson: "Confirm source",
        nextStep: "Review this report",
        uncertainty: "Unconfirmed",
      }),
    };
  });
  const host = new Host(r, () => false),
    desk = new OfficeService(new Conversations(r));
  try {
    const mission = host.manager.plan(o, "manager", "Review inventory report");
    host.manager.enqueue(mission);
    const rule = {
      zone: "America/Vancouver",
      days: [1, 2, 3, 4, 5],
      time: "09:00",
    };
    const start = Date.parse("2026-12-14T16:00:00Z"),
      preview = upcoming(rule, start);
    desk.checks.save(o, { person: worker, minutes: 60, revision: 0 }, start);
    desk.routines.act(
      o,
      { kind: "routine", op: "draft", revision: 0, person: worker, rule },
      start,
    );
    desk.routines.act(
      o,
      { kind: "routine", op: "enable", revision: 1, person: worker, preview },
      start,
    );
    await hold(desk, worker);
    await host.resume(o);
    assert.equal(calls, 0);
    assert.equal(host.view(o).missions[0].state, "Queued");
    assert.equal(desk.checks.tick(preview[0]), 0);
    assert.equal(desk.routines.tick(preview[0]), 0);
    await hold(desk, worker, false);
    await host.resume(o);
    await desk.resume(o);
    assert.equal(desk.checks.tick(preview[0]), 1);
    assert.equal(desk.routines.tick(preview[0]), 1);
    assert.equal(calls, 2);
    assert.equal(host.view(o).missions[0].state, "Ready for owner");
  } finally {
    lab.db.close();
  }
});
test("pending readers hold their brief, paused employees are ineligible for new work", async () => {
  const lab = new Lab(":memory:");
  const r = new Runner(lab, async () => {
    throw Error("unexpected");
  });
  const desk = new OfficeService(new Conversations(r));
  try {
    const [a, b] = ["Ada", "Kim"].map((name) =>
      r.team
        .apply(o, { kind: "ownerHire", role: "Researcher", name })
        .employees.at(-1)!,
    );
    const input = {
      ...goal(),
      attachment: "Inventory list for review",
      reads: [
        { employee: a.id, question: "Check sources" },
        { employee: b.id, question: "Find risks" },
      ],
    };
    desk.start(o, input);
    await hold(desk, a.id);
    await desk.resume(o);
    assert.equal(desk.view(o).projects[0].waitingFor, a.name);
    assert.equal(desk.list(o)[0].used, 0);
    assert(!desk.eligible(o, manager).some((e) => e.id === a.id));
    assert.throws(
      () => desk.start(o, { ...input, id: randomUUID() }),
      /paused/,
    );
  } finally {
    lab.db.close();
  }
});
test("a late workflow result requires explicit reassignment and cannot be redirected to a held worker", async () => {
  const lab = new Lab(":memory:");
  let done!: () => void;
  const r = new Runner(lab, async () => {
    await new Promise<void>((resolve) => (done = resolve));
    return { status: "ok", tokens: 5, text: "late" };
  });
  const host = new Host(r, () => false),
    desk = new OfficeService(new Conversations(r));
  try {
    const mission = host.manager.plan(o, "manager", "Review first inventory");
    host.manager.enqueue(mission);
    const running = host.resume(o);
    await hold(desk, worker);
    done();
    await running;
    const m = host.view(o).missions[0];
    assert.equal(m.state, "Needs reassignment");
    assert.equal(m.artifacts.length, 0);
    assert.throws(() => host.manager.reassign(o, m.id, worker), /paused/);
    await hold(desk, worker, false);
    await desk.resume(o);
    assert.equal(host.view(o).missions[0].state, "Needs reassignment");
    host.manager.reassign(o, m.id, worker);
    assert.equal(host.view(o).missions[0].state, "Queued");
  } finally {
    lab.db.close();
  }
});
test("a paused reviewer cannot commit a late approval or consume another run on resume", async () => {
  const lab = new Lab(":memory:");
  let done!: () => void;
  let calls = 0;
  const r = new Runner(lab, async () => {
    if (++calls === 1) return { status: "ok", tokens: 2, text: "First draft" };
    await new Promise<void>((resolve) => (done = resolve));
    return {
      status: "ok",
      tokens: 3,
      text: JSON.stringify({ action: "finish", reason: "Approve" }),
    };
  });
  const desk = new OfficeService(new Conversations(r));
  try {
    desk.start(o, goal());
    const running = desk.resume(o);
    await new Promise((resolve) => setImmediate(resolve));
    await hold(desk, manager);
    done();
    await running;
    const p = desk.list(o)[0];
    assert.equal(p.state, "Needs input");
    assert.match(p.reason!, /paused during/);
    assert.equal(p.tickets[0].output, "First draft");
    assert(!p.tickets[0].accepted);
    await hold(desk, manager, false);
    await desk.resume(o);
    assert.equal(calls, 2);
  } finally {
    lab.db.close();
  }
});

test("resuming one specialist during another's workflow cannot change the approved assignment", async () => {
  const lab = new Lab(":memory:");
  let done!: () => void,
    calls = 0;
  const r = new Runner(lab, async () => {
    if (++calls === 1) await new Promise<void>((resolve) => (done = resolve));
    return {
      status: "ok",
      tokens: 2,
      text: JSON.stringify({
        deliverable: "Evidence checked with remaining risks documented.",
        lesson: "Confirm source",
        nextStep: "Review this report",
        uncertainty: "Unconfirmed",
      }),
    };
  });
  const host = new Host(r, () => false),
    desk = new OfficeService(new Conversations(r));
  try {
    const other = r.team
      .apply(o, { kind: "ownerHire", role: "Researcher", name: "Kim" })
      .employees.at(-1)!;
    await hold(desk, worker);
    const plan = host.manager.plan(o, "manager", "Review inventory details");
    assert.deepEqual(plan.grant.employees, [other.id, other.id]);
    host.manager.enqueue(plan);
    const work = host.resume(o);
    assert.equal(calls, 1);
    await hold(desk, worker, false);
    await desk.resume(o);
    done();
    await work;
    assert.equal(calls, 2);
    const m = host.view(o).missions[0];
    assert.equal(m.state, "Ready for owner");
    assert.deepEqual(
      m.artifacts.map((a) => a.employee),
      [other.id, other.id],
    );
  } finally {
    lab.db.close();
  }
});
