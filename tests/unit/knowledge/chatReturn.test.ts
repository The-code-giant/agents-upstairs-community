import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { OfficeService } from "../../../server/operations/officeService";
const office = "studio",
  person = "studio-manager",
  employee = "studio-researcher";
function fixture() {
  const lab = new Lab(":memory:");
  const calls: string[] = [];
  const runner = new Runner(
    lab,
    async (_, p) => {
      calls.push(p);
      return {
        status: "ok",
        tokens: 5,
        text:
          calls.length === 1
            ? "Chat reply PRIVATE"
            : calls.length === 2
              ? "Draft INTERNAL"
              : JSON.stringify({ action: "finish", reason: "Done" }),
      };
    },
    9,
    180000,
  );
  const chat = new Conversations(runner),
    desk = new OfficeService(chat);
  const message = randomUUID(),
    origin = { person, message };
  const start = {
    goal: "Write a briefing",
    employee,
    id: randomUUID(),
    due: "",
    limit: 5,
    recall: false,
    origin,
  };
  return { lab, chat, desk, calls, start, origin };
}
test("manager reply links to a specialist without exposing conversation content or creating duplicate runs", async () => {
  const { lab, chat, desk, calls, start, origin } = fixture();
  try {
    await chat.ask(
      office,
      person,
      "Original conversation SENTINEL",
      origin.message,
    );
    desk.start(office, start);
    assert.throws(
      () => desk.start(office, { ...start, id: randomUUID() }),
      /Already linked/,
    );
    const [p] = desk.list(office);
    assert.deepEqual(p.origin, origin);
    await desk.advance(office, p);
    await desk.advance(office, p);
    assert.equal(p.state, "Ready");
    assert.equal(calls.length, 3);
    assert.doesNotMatch(calls.slice(1).join(" "), /PRIVATE|SENTINEL/);
    const digest = desk.currentReview(office, p);
    desk.change(office, {
      op: "accept",
      digest,
      id: p.id,
      revision: p.revision,
    });
    const reopened = new OfficeService(chat);
    const [done] = reopened.view(office).projects;
    assert.equal(done.approval?.scope, "internal");
    assert.equal(done.state, "Complete");
    assert.deepEqual(done.origin, origin);
    assert.equal(chat.history(office, person).length, 1);
    assert.doesNotMatch(
      JSON.stringify(chat.history(office, person)),
      /INTERNAL/,
    );
    assert.equal(calls.length, 3);
  } finally {
    lab.db.close();
  }
});
test("reject foreign, unfinished, mismatched, departed and bogus conversation links before creating work", async () => {
  const { lab, desk, calls, start, origin } = fixture();
  try {
    const insert = lab.db.prepare("INSERT INTO dialogue VALUES(?,?,?,?,?,?,?)");
    insert.run("cloud", origin.message, person, "q", "reply", "Answered", 0);
    assert.throws(() => desk.start(office, start));
    insert.run(office, origin.message, employee, "q", "reply", "Answered", 1);
    assert.throws(() => desk.start(office, start));
    lab.db.exec("UPDATE dialogue SET state='Thinking',person='studio-manager'");
    assert.throws(() => desk.start(office, start));
    assert.throws(() =>
      desk.start(office, { ...start, origin: { person: "studio-reviewer" } }),
    );
    assert.throws(() =>
      desk.start(office, { ...start, origin: { person: "ghost" } }),
    );
    desk.retire(office, employee, desk.departure(office, employee).digest);
    assert.throws(() =>
      desk.start(office, {
        ...start,
        employee: "",
        origin: { person: employee },
      }),
    );
    assert.equal(calls.length, 0);
    assert.equal(desk.list(office).length, 0);
  } finally {
    lab.db.close();
  }
});
test("long chats, revisions, cancellation and retirement preserve the original route without reassigning it", () => {
  const { lab, desk, chat, start, origin } = fixture();
  try {
    const insert = lab.db.prepare("INSERT INTO dialogue VALUES(?,?,?,?,?,?,?)");
    insert.run(office, origin.message, employee, "old", "r", "Answered", 0);
    for (let n = 0; n < 63; n++)
      insert.run(office, randomUUID(), employee, "new", "r", "Answered", n + 1);
    assert.equal(chat.history(office, employee).length, 60);
    const link = { person: employee, message: origin.message };
    desk.start(office, { ...start, origin: link });
    desk.change(office, {
      op: "revise",
      id: start.id,
      revision: 0,
      text: "Add risks",
    });
    const [rev] = desk.list(office);
    assert.deepEqual(rev.origin, link);
    desk.change(office, { op: "cancel", id: start.id, revision: rev.revision });
    desk.retire(office, employee, desk.departure(office, employee).digest);
    const current = desk.view(office);
    assert.equal(current.projects[0].state, "Canceled");
    assert.deepEqual(current.projects[0].origin, link);
    assert(!current.people.some((p) => p.id === employee));
  } finally {
    lab.db.close();
  }
});
test("a draft retry reports the duplicate project ID without claiming a question was linked", () => {
  const { lab, desk, start } = fixture();
  try {
    const draft = { ...start, origin: { person } };
    desk.start(office, draft);
    assert.throws(() => desk.start(office, draft), /Project ID already exists/);
    desk.start(office, { ...draft, id: randomUUID() });
    assert.equal(desk.list(office).length, 2);
  } finally {
    lab.db.close();
  }
});

test("inline confirmation rejects staffing questions, changed roster and extra scope, and binds criteria to review", async () => {
  const { lab, chat, desk, calls, start, origin } = fixture();
  try {
    await chat.ask(
      office,
      person,
      "Original conversation SENTINEL",
      origin.message,
    );
    const action = {
      ...start,
      kind: "start",
      inline: true,
      teamRevision: desk.view(office).teamRevision,
      success: "Compare two strategies",
    };
    for (const extra of [
      { goal: "Who should audit Q4 PDF?" },
      { goal: "Who can research a website?" },
      { goal: "hi" },
      { teamRevision: "stale" },
      { employee: "studio-manager" },
      { success: " " },
      { limit: 2 },
      { attachment: "private" },
      { recall: true },
      { skills: true },
      { origin: { person } },
    ]) {
      await assert.rejects(desk.act(office, { ...action, ...extra }));
    }
    assert.equal(calls.length, 1);
    assert.equal(desk.list(office).length, 0);
    await desk.act(office, action);
    await assert.rejects(
      desk.act(office, { ...action, id: randomUUID() }),
      /Already linked/,
    );
    for (let i = 0; i < 20 && desk.list(office)[0].state !== "Ready"; i++)
      await new Promise((r) => setTimeout(r, 5));
    const [p] = desk.list(office);
    assert.equal(p.state, "Ready");
    assert.equal(calls.length, 3);
    for (const prompt of calls.slice(1)) {
      assert.match(prompt, /Compare two strategies/);
      assert.doesNotMatch(prompt, /PRIVATE|SENTINEL/);
    }
    const digest = desk.currentReview(office, p);
    assert.ok(digest);
    p.success = "Replacement";
    assert.notEqual(desk.currentReview(office, p), digest);
  } finally {
    lab.db.close();
  }
});

test("project manager chat scopes replies, pins the current manager and cannot initiate work", async () => {
  const { lab, chat, desk, calls, start } = fixture();
  try {
    const { origin, ...input } = start;
    desk.start(office, { ...input, goal: "Alpha confidential" });
    desk.start(office, {
      ...input,
      goal: "Beta confidential",
      id: randomUUID(),
    });
    const [b, a] = desk.list(office);
    const base = { kind: "projectThread", person, project: a.id };
    const turn = {
      id: randomUUID(),
      text: "Explain the brief in detail",
      revision: a.revision,
    };
    await assert.rejects(desk.projectThread("cloud", base));
    await assert.rejects(
      desk.projectThread(office, { ...base, person: employee }),
    );
    await assert.rejects(
      desk.projectThread(office, {
        ...base,
        turn: { ...turn, revision: a.revision + 1 },
      }),
    );
    await assert.rejects(
      desk.projectThread(office, { ...base, turn, recall: true }),
    );
    await assert.rejects(
      desk.projectThread(office, { ...base, turn }, async () => false),
    );
    assert.equal(calls.length, 0);
    const response = await desk.projectThread(office, { ...base, turn });
    assert.equal(response.history[0].reply, "Chat reply PRIVATE");
    assert.match(calls[0], /Alpha confidential/);
    assert.doesNotMatch(calls[0], /Beta confidential/);
    assert.equal(chat.history(office, person).length, 0);
    assert.throws(() =>
      desk.start(office, {
        ...start,
        id: randomUUID(),
        origin: { person, message: turn.id },
      }),
    );
    await desk.projectThread(office, { ...base, turn });
    assert.equal(calls.length, 1);
    assert.equal(
      (await desk.projectThread(office, { ...base, project: b.id })).history
        .length,
      0,
    );
    await desk.projectThread(office, {
      ...base,
      project: b.id,
      turn: { ...turn, id: randomUUID(), revision: b.revision },
    });
    assert.doesNotMatch(calls[1], /Alpha confidential|Chat reply PRIVATE/);
    const status = await desk.projectThread(
      office,
      {
        ...base,
        turn: { ...turn, id: randomUUID(), text: "Project status" },
      },
      async () => {
        throw Error("Unexpected AI confirmation");
      },
    );
    assert.match(status.history.at(-1)!.reply!, /Alpha confidential/);
    assert.equal(calls.length, 2);
    assert.equal(desk.list(office).length, 2);
    chat.r.holds.change("*", true, 0);
    assert((await desk.projectThread(office, base)).held);
    await assert.rejects(desk.projectThread(office, { ...base, turn }));
  } finally {
    lab.db.close();
  }
});

test("late project advice is discarded and interruption recovery never invents a reply", async () => {
  const lab = new Lab(":memory:");
  try {
    let change = () => {};
    const chat = new Conversations(
      new Runner(
        lab,
        async () => {
          change();
          return { status: "ok", tokens: 5, text: "Not current" };
        },
        10,
        180000,
      ),
    );
    const desk = new OfficeService(chat);
    desk.start(office, {
      id: randomUUID(),
      goal: "Check a draft",
      employee,
      limit: 5,
      recall: false,
      due: "",
    });
    const [p] = desk.list(office);
    const turn = {
      id: randomUUID(),
      text: "What should we prioritize?",
      revision: p.revision,
    };
    const base = { kind: "projectThread", person: p.manager, project: p.id };
    change = () =>
      desk.change(office, { id: p.id, revision: p.revision, op: "cancel" });
    const view = await desk.projectThread(office, { ...base, turn });
    assert.equal(view.history[0].reply, null);
    assert.equal(view.history[0].state, "Canceled");
    lab.db
      .prepare("UPDATE dialogue SET state='Thinking' WHERE id=?")
      .run(turn.id);
    lab.db
      .prepare(
        "UPDATE work SET body=json_set(body,'$.state','Answered') WHERE event=?",
      )
      .run("talk-" + turn.id);
    desk.reconcile();
    const recovered = await desk.projectThread(office, base);
    assert.equal(recovered.history[0].state, "Interrupted");
    assert.equal(recovered.history[0].reply, null);
  } finally {
    lab.db.close();
  }
});
