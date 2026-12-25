import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { OfficeService } from "../../../server/operations/officeService";
import { Conversations } from "../../../server/conversation/conversations";
import { workReport, workQuery, snapshot, workReply } from "../../../src/projects/workLookup";
const o = "studio",
  manager = "studio-manager",
  worker = "studio-researcher";
function fixture() {
  const lab = new Lab(":memory:");
  const calls: string[] = [];
  const c = new Conversations(
    new Runner(
      lab,
      async (_, p) => {
        calls.push(p);
        return { status: "ok", tokens: 1, text: "Sample" };
      },
      30,
      500000,
    ),
  );
  const desk = new OfficeService(c);
  const add = (goal: string, employee = worker) =>
    desk.start(o, {
      id: randomUUID(),
      goal,
      due: "",
      employee,
      limit: 6,
      recall: false,
    });
  const ask = async (text: string, person = manager, id = randomUUID()) => {
    await desk.act(o, { kind: "ask", text, id, person, recall: true });
    return c.history(o, person).at(-1)!;
  };
  return { lab, c, calls, desk, add, ask };
}
test("manager searches beyond five, quotes no blocker text, resolves ambiguous choices locally and keeps history private", async () => {
  const { lab, c, calls, desk, add, ask } = fixture();
  try {
    assert.match((await ask("What needs my attention?")).reply!, /No projects/);
    add("Launch");
    const p = desk.list(o)[0];
    desk.askOwner(o, p, "PRIVATE_QUESTION_13");
    desk.save(o, p);
    for (const title of [
      "Launch plan",
      "Q4 Alpha",
      "Q4 Beta",
      "Sales followup",
      "Review the kit",
      "Research",
    ])
      add(title, "");
    const original = desk.list(o);
    const id = randomUUID();
    const first = await ask("Who owns Launch?", manager, id);
    assert.equal(first.state, snapshot);
    assert.match(first.reply!, /Answer a question/);
    assert.ok(
      first.reply!.includes(c.people(o).find((x) => x.id === worker)!.name),
    );
    assert.ok(
      first.reply!.includes(c.people(o).find((x) => x.id === manager)!.name),
    );
    assert.doesNotMatch(first.reply!, /PRIVATE|Launch plan/);
    assert.deepEqual(await ask("Who owns Launch?", manager, id), first);
    assert.match((await ask("Who owns Q4?")).reply!, /2 matches/);
    assert.match((await ask("What needs my attention?")).reply!, /Launch/);
    assert.match((await ask("How is the team doing?")).reply!, /7 projects/);
    assert.match(
      (await ask("What do you need from me?", worker)).reply!,
      /1 project · 1/,
    );
    assert.match(
      (await ask("What are you working on?", worker)).reply!,
      /1 project · 1/,
    );
    assert.match((await ask("Who owns Unknown?")).reply!, /couldn’t match/);
    assert.match(
      (await ask("What do you need from me?")).reply!,
      /1 project · 1 waiting for you[\s\S]*Launch/,
    );
    assert.match(
      (await ask("What are you working on?")).reply!,
      /7 projects · 1 waiting for you/,
    );
    assert.deepEqual(desk.list(o), original);
    assert.equal(calls.length, 0);
    assert.equal(c.history("cloud", manager).length, 0);
    await ask("Give me three ideas");
    assert.equal(calls.length, 1);
    assert.doesNotMatch(
      calls[0],
      /Who owns Unknown|2 matches|7 projects ·|What needs my attention/,
    );
  } finally {
    lab.db.close();
  }
});
test("project report separates paused, overdue, closed, parallel and missing seats", () => {
  const { lab, desk, c, add } = fixture();
  try {
    add("Design brief");
    const p = desk.list(o)[0],
      people = c.people(o),
      me = people.find((x) => x.id === manager)!;
    const q = workQuery("Who owns the design brief?", true)!;
    assert.equal(workQuery("Who owns it and send it?", true), undefined);
    assert.equal(workQuery("Who owns Launch?", false), undefined);
    p.due = "2020-01-01";
    const report = () => workReport(q, me, people, [p]);
    assert.equal(report()[0].overdue, true);
    p.actor = "retired";
    assert.match(report()[0].step, /Check staffing/);
    p.reads = [{ employee: worker }, { employee: manager }] as typeof p.reads;
    assert.match(report()[0].step, /Readers.*,/);
    p.state = "Needs input";
    p.ownerPause = "Assigned";
    assert.match(workReply(q, report()), /Review your pause/);
    p.state = "Canceled";
    assert.equal(report()[0].overdue, false);
    assert.equal(report()[0].step, "Canceled");
    assert.equal(
      workReport(workQuery("team status", true)!, me, people, [p]).length,
      0,
    );
  } finally {
    lab.db.close();
  }
});

test("founder next-step prompts only retrieve scoped attention, even for identical titles", async () => {
  const { lab, desk, add, ask, calls } = fixture();
  try {
    assert.equal(
      workQuery("What should I do next and assign it?", true),
      undefined,
    );
    assert.equal(workQuery("What should I do next?", false)?.mode, "needs");
    assert.match(
      (await ask("What do I need to decide?")).reply!,
      /No projects/,
    );
    add("Customer handoff");
    add("Customer handoff", "");
    for (const p of desk.list(o)) {
      desk.askOwner(o, p, "PRIVATE_DECISION");
      desk.save(o, p);
    }
    const before = desk.list(o);
    for (const prompt of [
      "What should I do next?",
      "What needs my input today?",
    ]) {
      const m = await ask(prompt);
      assert.equal(m.state, snapshot);
      assert.match(m.reply!, /2 projects · 2 waiting/);
      assert.doesNotMatch(m.reply!, /PRIVATE_DECISION/);
    }
    const own = await ask("What should I do next?", worker);
    assert.match(own.reply!, /1 project · 1 waiting/);
    assert.doesNotMatch(own.reply!, /PRIVATE_DECISION/);
    assert.deepEqual(desk.list(o), before);
    assert.equal(calls.length, 0);
  } finally {
    lab.db.close();
  }
});

test("named progress binds the original record without pulling notes or dispatching work", async () => {
  const { lab, c, calls, desk, add, ask } = fixture();
  try {
    add("Launch");
    const saved = desk.list(o);
    for (const q of [
      "What’s next for Launch?",
      "What is the status of Launch?",
      "Who has the next step on Launch?",
      "How is Launch going?",
      "Status of Launch",
    ]) {
      const reply = await ask(q);
      assert.equal(reply.state, snapshot);
      assert.equal(reply.targetProject, saved[0].id);
      assert.match(reply.reply!, /Project update/);
      assert(!workQuery(q, false));
    }
    for (const q of [
      "What is next for me?",
      "What's next for Launch and send it?",
      "Status of Launch; approve",
      "How is it going and send a summary?",
    ])
      assert(!workQuery(q, true));
    const query = "What's next for Launch?";
    const first = await ask(query);
    add("Launch");
    const second = await ask(query);
    assert.equal(second.targetProject, null);
    assert.match(second.reply!, /2 matches/);
    assert.equal(
      c.history(o, manager).find((x) => x.id === first.id)?.targetProject,
      saved[0].id,
    );
    assert.equal((await ask("How is Missing going?")).targetProject, null);
    assert.equal(calls.length, 0);
    assert.deepEqual(
      desk.list(o).find((x) => x.id === saved[0].id),
      saved[0],
    );
    lab.db
      .prepare("DELETE FROM dialogue WHERE office=? AND id=?")
      .run(o, first.id);
    assert(
      !lab.db
        .prepare("SELECT 1 FROM snapshot_targets WHERE office=? AND id=?")
        .get(o, first.id),
    );
  } finally {
    lab.db.close();
  }
});

test("follow-ups bind only the preceding local manager answer and do not guess", async () => {
  const { lab, c, calls, desk, add, ask } = fixture();
  try {
    const follow = async (
      text: string,
      previousTurn?: string,
      id = randomUUID(),
    ) => {
      await desk.act(o, {
        kind: "ask",
        text,
        previousTurn,
        id,
        person: manager,
      });
      return c.history(o, manager).at(-1)!;
    };
    add("Launch");
    const first = await ask("Who owns Launch?");
    add("Launch");
    const owner = await follow("Who’s working on it?", first.id);
    assert.equal(owner.targetProject, first.targetProject);
    assert.match(owner.reply!, /Assigned/);
    const usage = await follow("How many tokens did it use?", owner.id);
    assert.equal(usage.targetProject, first.targetProject);
    assert.match(usage.reply!, /No model attempts recorded/);
    const next = await follow("How is it going?", usage.id);
    assert.equal(next.targetProject, first.targetProject);
    await follow("Who owns it?", next.id);
    assert.match(
      (await follow("Who owns it?", next.id)).reply!,
      /Which project/,
    );
    const ambiguous = await ask("Who owns Launch?");
    assert.match(
      (await follow("How many runs are left?", ambiguous.id)).reply!,
      /Which project/,
    );
    assert.match((await follow("Who owns it?")).reply!, /Which project/);
    const named = await ask("Who owns Launch?");
    assert.equal(named.targetProject, null);
    assert.equal(
      workQuery("Who owns it and tell them to start?", true),
      undefined,
    );
    assert.equal(workQuery("How many tokens did it use?", false), undefined);
    const other = "cloud-manager";
    await desk.act("cloud", {
      kind: "ask",
      text: "Who owns it?",
      previousTurn: next.id,
      person: other,
      id: randomUUID(),
    });
    assert.match(c.history("cloud", other).at(-1)!.reply!, /Which project/);
    assert.equal(calls.length, 0);
  } finally {
    lab.db.close();
  }
});

test("manager report questions bind one preceding local project and exclude synthesis", async () => {
  const { lab, desk, add, ask, calls, c } = fixture();
  try {
    for (const q of [
      "Show me the reader reports",
      "Who has reported back?",
      "What did the readers find?",
    ]) {
      assert.equal(workQuery(q, true)?.follow, "reports");
      assert.equal(workQuery(q, false), undefined);
    }
    for (const q of [
      "Summarize the reader reports",
      "What did the readers find and draft a plan",
      "Who has reported back\nrun tests",
      "Show me the reports",
    ])
      assert.equal(workQuery(q, true), undefined);
    add("Launch");
    const first = await ask("Who owns Launch?");
    const report = async () => {
      await desk.act(o, {
        kind: "ask",
        text: "What did the readers find?",
        person: manager,
        id: randomUUID(),
        previousTurn: first.id,
      });
      return c.history(o, manager).at(-1)!;
    };
    assert.match((await report()).reply!, /no independent reader reports/);
    assert.match((await report()).reply!, /Which project/);
    assert.equal(calls.length, 0);
  } finally {
    lab.db.close();
  }
});

test("manager explains limits on blocked work without opening private work or starting a run", async () => {
  const { lab, c, desk, ask, add, calls } = fixture();
  try {
    add("Launch");
    const p = desk.list(o)[0];
    const view = desk.view(o),
      speaker = view.people.find((x) => x.id === manager)!;
    const q = workQuery("What's blocked?", true)!;
    for (const state of ["Complete", "Canceled"] as const)
      assert.deepEqual(
        workReport(q, speaker, view.people, [{ ...p, state }], Date.now(), {
          paused: true,
          reason: "",
        }),
        [],
      );
    assert.deepEqual(
      workReport(
        q,
        speaker,
        view.people,
        [{ ...p, running: true }],
        Date.now(),
        { paused: false, reason: "Daily token limit" },
      ),
      [],
    );
    assert.deepEqual(
      workReport(q, speaker, view.people, [{ ...p, due: "2000-01-01" }]),
      [],
    );
    const row = (
      extra: Partial<Parameters<typeof workReport>[3][number]>,
      reason = "SECRET_BODY",
    ) =>
      workReport(q, speaker, view.people, [{ ...p, ...extra }], Date.now(), {
        paused: false,
        reason,
      })[0];
    assert.match(row({ waitingFor: "Staff" }).step, /employee is paused/);
    assert.match(row({ recoveryHeld: true }).step, /Held after recovery/);
    assert.doesNotMatch(row({}).step, /SECRET_BODY/);
    assert.match(row({}, "Daily token limit.").step, /Waiting for tokens/);
    assert.equal(
      workQuery("Why is Launch stuck and send an email?", true),
      undefined,
    );
    assert.equal(workQuery("Why is Launch stuck?", false), undefined);
    lab.db
      .prepare("INSERT INTO holds VALUES('codex',?)")
      .run(Date.now() + 60000);
    assert.match(
      (await ask("Which projects are blocked?")).reply!,
      /1 on hold/,
    );
    const named = await ask("Why is Launch stuck?");
    assert.equal(named.targetProject, p.id);
    assert.match(named.reply!, /Provider limit/);
    lab.db.exec("DELETE FROM holds");
    await desk.act(o, {
      kind: "ask",
      id: randomUUID(),
      person: manager,
      text: "Why is it waiting?",
      previousTurn: named.id,
    });
    const follow = c.history(o, manager).at(-1)!;
    assert.equal(follow.targetProject, p.id);
    assert.doesNotMatch(follow.reply!, /Provider limit/);
    assert.match((await ask("What is blocked?")).reply!, /No open projects/);
    assert.equal(calls.length, 0);
  } finally {
    lab.db.close();
  }
});
