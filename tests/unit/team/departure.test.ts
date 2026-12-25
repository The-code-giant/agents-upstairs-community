import { formerChat } from "../../../server/conversation/formerChat.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { Projects } from "../../../server/projects/projects.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";

const [STUDIO, ROOT, TARGET] = [
  "studio",
  "studio-manager",
  "studio-researcher",
] as const;
const OTHER = "cloud" as Parameters<OfficeService["departure"]>[0];
const goal = (employee: string, text = "Draft a plan") => ({
  goal: text,
  id: randomUUID(),
  employee,
  limit: 7,
  due: "",
  recall: false,
});
const setup = () => {
  const c = new Conversations(new Runner(new Lab(":memory:")));
  return { c, board: new Projects(c), service: new OfficeService(c) };
};

test("retire pauses open work Needs input, blocks inherited grants, and delegates on current revision", () => {
  const { c, board, service } = setup();
  const peer = c.r.team
    .apply(STUDIO, { kind: "ownerHire", name: "Sam", role: "Researcher" })
    .employees.at(-1)!.id;
  const open = goal(TARGET, "Audit pricing");
  board.start(STUDIO, open);
  service.change(STUDIO, {
    id: open.id,
    revision: 0,
    op: "comment",
    text: "Previous instruction",
  });
  const before = board.list(STUDIO)[0];
  assert.match(
    JSON.stringify(service.context(STUDIO, before).messages),
    /Previous instruction/,
  );
  before.grants = [TARGET + ":nonce"];
  board.save(STUDIO, before);
  const preview = service.departure(STUDIO, TARGET);
  assert.ok(preview.digest.length > 0 && Array.isArray(preview.reports));
  assert.deepEqual(
    preview.projects.map(({ id, goal }) => ({ id, goal })),
    [{ id: open.id, goal: open.goal }],
  );
  service.retire(STUDIO, TARGET, preview.digest);
  const [paused] = new Projects(c).list(STUDIO);
  const archived = () =>
    formerChat(service, STUDIO, { kind: "formerChat", person: TARGET });
  assert.equal(archived().projects[0].id, open.id);
  assert.ok(
    paused.state === "Needs input" && paused.revision > before.revision,
  );
  assert.equal(paused.actor, ROOT);
  assert.deepEqual(paused.grants, []);
  assert.equal(service.departure(STUDIO, peer).projects.length, 0);
  assert.throws(() =>
    service.change(STUDIO, {
      id: paused.id,
      revision: before.revision,
      op: "delegate",
      employee: peer,
      text: "Review pricing",
    }),
  );
  assert.throws(() =>
    service.change(STUDIO, {
      id: paused.id,
      revision: paused.revision,
      op: "continue",
      text: "Go ahead",
    }),
  );
  assert.throws(() =>
    service.change(STUDIO, {
      id: paused.id,
      revision: paused.revision,
      op: "delegate",
      employee: TARGET,
      text: "Try again",
    }),
  );
  service.change(STUDIO, {
    id: paused.id,
    revision: paused.revision,
    op: "delegate",
    employee: peer,
    text: "Review pricing",
  });
  const [delegated] = new Projects(c).list(STUDIO);
  assert.ok(!delegated.handoffRequired);
  assert.deepEqual(delegated.log.at(-1)?.handover, { from: TARGET, to: peer });
  assert.match(JSON.stringify(delegated.log), /Previous instruction/);
  service.change(STUDIO, {
    id: open.id,
    revision: delegated.revision,
    op: "comment",
    text: "New instruction",
  });
  const updated = new Projects(c).list(STUDIO)[0];
  const next = service.context(STUDIO, updated);
  assert.doesNotMatch(JSON.stringify(next), /Previous instruction/);
  assert.match(JSON.stringify(next.messages), /New instruction/);
  assert.equal(next.current?.feedback, "Review pricing");
  const review = service.context(STUDIO, {
    ...updated,
    actor: ROOT,
    state: "Review",
    tickets: updated.tickets.map((t) => ({ ...t, feedback: undefined })),
  });
  assert.equal(review.ownerHandover, "Review pricing");
  assert.doesNotMatch(JSON.stringify(review), /Previous instruction/);
  assert.deepEqual(archived().projects, []);
  assert.ok(delegated.actor === peer && delegated.state !== "Needs input");
  assert.deepEqual(
    service
      .departure(STUDIO, peer)
      .projects.map(({ id, goal }) => ({ id, goal })),
    [{ id: open.id, goal: open.goal }],
  );
});

test("stale preview and replayed digest fail without pausing projects", () => {
  const { board, service } = setup();
  board.start(STUDIO, goal(TARGET, "First brief"));
  const stale = service.departure(STUDIO, TARGET);
  board.start(STUDIO, goal(TARGET, "Second brief"));
  assert.throws(() => service.retire(STUDIO, TARGET, stale.digest));
  assert.ok(board.list(STUDIO).every((p) => p.state !== "Needs input"));
  const fresh = service.departure(STUDIO, TARGET);
  assert.ok(fresh.digest !== stale.digest && fresh.projects.length === 2);
  service.retire(STUDIO, TARGET, fresh.digest);
  assert.throws(() => service.retire(STUDIO, TARGET, fresh.digest));
});

test("retirement preserves closed project history and paused open work across reload", () => {
  const { c, board, service } = setup();
  const [closed, open] = [
    goal(TARGET, "Closed work"),
    goal(TARGET, "Active work"),
  ];
  board.start(STUDIO, closed);
  board.start(STUDIO, open);
  const cProj = board.list(STUDIO).find((p) => p.id === closed.id)!;
  service.change(STUDIO, {
    id: cProj.id,
    revision: cProj.revision,
    op: "cancel",
  });
  const preview = service.departure(STUDIO, TARGET);
  assert.deepEqual(
    preview.projects.map(({ id, goal }) => ({ id, goal })),
    [{ id: open.id, goal: open.goal }],
  );
  service.retire(STUDIO, TARGET, preview.digest);
  const states = Object.fromEntries(
    new Projects(c).list(STUDIO).map((p) => [p.id, p.state]),
  );
  assert.deepEqual(states, {
    [closed.id]: "Canceled",
    [open.id]: "Needs input",
  });
});

test("retirement enforces office isolation and protects root", () => {
  const fresh = new OfficeService(
    new Conversations(new Runner(new Lab(":memory:"))),
  );
  assert.throws(() => fresh.departure(STUDIO, ROOT));
  assert.throws(() => fresh.retire(STUDIO, ROOT, "forged"));
  const { board, service } = setup();
  board.start(STUDIO, goal(TARGET, "Studio work"));
  board.start(OTHER, goal("cloud-researcher", "Ops work"));
  const [opsBefore] = board.list(OTHER);
  const preview = service.departure(STUDIO, TARGET);
  assert.throws(() => service.departure(OTHER, TARGET));
  assert.throws(() => service.retire(OTHER, TARGET, preview.digest));
  service.retire(STUDIO, TARGET, preview.digest);
  assert.deepEqual(
    [board.list(OTHER)[0].state, board.list(OTHER)[0].revision],
    [opsBefore.state, opsBefore.revision],
  );
});

import { Director } from "../../../server/operations/director.ts";
test("retiring during a provider call holds the project, accounts for the run and discards late results", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let started!: () => void;
  const dispatched = new Promise<void>((resolve) => (started = resolve));
  const r = new Runner(new Lab(":memory:"), async () => {
    started();
    await gate;
    return { status: "ok", text: "Late draft that cannot appear", tokens: 5 };
  });
  const s = new OfficeService(new Conversations(r));
  s.start(STUDIO, goal(TARGET));
  const run = s.advance(STUDIO, s.list(STUDIO)[0]);
  await dispatched;
  s.retire(STUDIO, TARGET, s.departure(STUDIO, TARGET).digest);
  release();
  await assert.rejects(run, /Work changed/);
  const after = new OfficeService(new Conversations(r)).list(STUDIO)[0];
  assert.equal(after.used, 1);
  assert.equal(after.state, "Needs input");
  assert.equal(after.tickets[0].output, undefined);
  assert.equal(after.handoffRequired, true);
  assert.doesNotMatch(JSON.stringify(after), /Late draft/);
  assert.equal(r.active.size, 0);
});
test("queued missions stop on departure and a replacement needs separate owner action", () => {
  const { c, service } = setup();
  const d = new Director(c.r);
  const m = d.plan(
    STUDIO,
    "manager",
    "Review inventory stock and reorder demand",
  );
  d.enqueue(m);
  const preview = service.departure(STUDIO, TARGET);
  assert.equal(preview.missions[0].id, m.id);
  service.retire(STUDIO, TARGET, preview.digest);
  assert.equal(d.list(STUDIO).missions[0].state, "Needs reassignment");
  const archived = () =>
    formerChat(service, STUDIO, { kind: "formerChat", person: TARGET });
  assert.equal(archived().missions.length, 1);
  const peer = c.r.team
    .apply(STUDIO, { kind: "ownerHire", name: "Sam", role: "Researcher" })
    .employees.at(-1)!.id;
  d.reassign(STUDIO, m.id, peer);
  assert.deepEqual(archived().missions, []);
  assert.equal(d.list(STUDIO).missions[0].state, "Queued");
  assert.equal(c.r.active.size, 0);
});

test("retiring the NEXT worker stops current mission dispatch before output can commit", async () => {
  let release!: () => void, start!: () => void, signal: AbortSignal | undefined;
  const started = new Promise<void>((resolve) => (start = resolve)),
    gate = new Promise<void>((resolve) => (release = resolve));
  const r = new Runner(new Lab(":memory:"), async (_e, _p, sig) => {
    signal = sig;
    start();
    await gate;
    return {
      status: "ok",
      text: sig.aborted
        ? "Late mission response"
        : JSON.stringify({
            deliverable: "Evidence: inventory ledger. Risks: low stock.",
            nextStep: "Review reorder threshold",
            uncertainty: "Counts unconfirmed",
            lesson: "Check stock",
          }),
      tokens: 8,
    };
  });
  const s = new OfficeService(new Conversations(r));
  const next = r.team
    .apply(STUDIO, {
      kind: "ownerHire",
      name: "Restock recommendation",
      role: "Researcher",
    })
    .employees.at(-1)!.id;
  const d = new Director(r);
  const mission = d.plan(
    STUDIO,
    "manager",
    "Review inventory stock and reorder demand",
  );
  assert.deepEqual(mission.grant.employees, [TARGET, next]);
  d.enqueue(mission);
  const run = d.drain(STUDIO);
  await started;
  const original = d.list(STUDIO).missions[0].dispatch;
  await new Director(r).drain(STUDIO);
  assert.deepEqual(d.list(STUDIO).missions[0].dispatch, original);
  s.retire(STUDIO, next, s.departure(STUDIO, next).digest);
  assert.equal(signal?.aborted, true);
  release();
  await run;
  const m = d.list(STUDIO).missions[0];
  assert.equal(m.state, "Needs reassignment");
  assert.equal(m.artifacts.length, 0);
  assert.equal(
    r.db.prepare("SELECT json_extract(body,'$.state') state FROM work").get()
      ?.state,
    "Canceled",
  );
  d.reassign(STUDIO, mission.id, TARGET);
  await d.drain(STUDIO);
  const resumed = d.list(STUDIO).missions[0];
  assert.equal(resumed.state, "Ready for owner");
  assert.equal(resumed.artifacts.length, 2);
  assert.ok(resumed.artifacts.every((a) => a.employee === TARGET));
  assert.doesNotMatch(JSON.stringify(resumed), /Late mission/);
});

test("dependent revisions wait for the owner's choice after a departure", () => {
  const { c, service } = setup();
  const peer = c.r.team
    .apply(STUDIO, { kind: "ownerHire", name: "Sam", role: "Researcher" })
    .employees.at(-1)!.id;
  service.start(STUDIO, goal(peer));
  const p = service.list(STUDIO)[0];
  p.queuedRevisions = [{ ...p.tickets[0], id: randomUUID(), employee: TARGET }];
  service.save(STUDIO, p);
  service.retire(STUDIO, TARGET, service.departure(STUDIO, TARGET).digest);
  const paused = service.list(STUDIO)[0];
  service.change(STUDIO, {
    op: "revise",
    employee: peer,
    id: p.id,
    revision: paused.revision,
    text: "Update this",
  });
  const revised = service.list(STUDIO)[0];
  service.decide(STUDIO, revised, "New draft");
  service.decide(
    STUDIO,
    revised,
    JSON.stringify({ action: "finish", reason: "Approved" }),
  );
  assert.equal(revised.state, "Needs input");
  assert.equal(revised.actor, ROOT);
  assert.equal(revised.handoffRequired, true);
  assert.equal(revised.tickets.at(-1)?.needsReplacement, true);
  service.save(STUDIO, revised);
  assert.throws(() => service.person(STUDIO, TARGET), /current employee/);
  assert.throws(
    () =>
      service.change(STUDIO, {
        op: "revise",
        id: p.id,
        revision: revised.revision,
        text: "Try again",
      }),
    /next specialist/,
  );
});

test("retired direct archive binds office, employee and cursor and excludes project messages", async () => {
  const { c, service } = setup();
  const db = c.r.db;
  const req = { kind: "formerChat", person: TARGET };
  assert.throws(() => formerChat(service, STUDIO, req));
  const insert = db.prepare("INSERT INTO dialogue VALUES(?,?,?,?,?,?,?)");
  const secret = randomUUID();
  insert.run(
    STUDIO,
    secret,
    TARGET,
    "secret project",
    "private project output",
    "Answered",
    0,
  );
  db.prepare("INSERT INTO dialogue_scope VALUES(?,?,?)").run(
    STUDIO,
    secret,
    randomUUID(),
  );
  const other = randomUUID();
  insert.run(STUDIO, other, ROOT, "other", "other", "Answered", 0);
  insert.run(OTHER, randomUUID(), TARGET, "wrong", "wrong", "Answered", 0);
  for (let i = 0; i < 65; i++)
    insert.run(
      STUDIO,
      randomUUID(),
      TARGET,
      "Question " + i,
      "Reply " + i,
      "Answered",
      i,
    );
  service.retire(STUDIO, TARGET, service.departure(STUDIO, TARGET).digest);
  const replacement = c.r.team
    .apply(STUDIO, { kind: "ownerHire", role: "Researcher", name: "Maya Chen" })
    .employees.at(-1)!;
  const restarted = new OfficeService(new Conversations(new Runner(c.r.lab)));
  const first = formerChat(restarted, STUDIO, req);
  const second = formerChat(restarted, STUDIO, {
    ...req,
    before: first.before,
  });
  const last = formerChat(restarted, STUDIO, { ...req, before: second.before });
  assert.equal(last.before, undefined);
  assert.deepEqual(
    [...last.messages, ...second.messages, ...first.messages].map(
      (m) => m.question,
    ),
    Array.from({ length: 65 }, (_, i) => "Question " + i),
  );
  for (const before of [other, secret, randomUUID()])
    assert.throws(() => formerChat(restarted, STUDIO, { ...req, before }));
  assert.throws(() => formerChat(restarted, OTHER, req));
  assert.throws(() =>
    formerChat(restarted, STUDIO, { ...req, person: replacement.id }),
  );
  assert.throws(() => formerChat(restarted, STUDIO, { ...req, text: "Send" }));
  assert.equal(c.history(STUDIO, replacement.id).length, 0);
  await assert.rejects(
    service.act(STUDIO, {
      kind: "ask",
      person: TARGET,
      text: "hi",
      id: randomUUID(),
    }),
  );
  assert.equal(c.r.active.size, 0);
  c.r.lab.db.close();
});

import { join } from "node:path";
import { tmpdir } from "node:os";
import { unlinkSync } from "node:fs";
test("former inbox reopens on disk and derives legacy handoffs from each still-unassigned ticket", () => {
  const path = join(tmpdir(), randomUUID() + ".sqlite");
  let lab = new Lab(path);
  try {
    const first = new OfficeService(new Conversations(new Runner(lab)));
    const other = first.c.r.team
      .apply(STUDIO, { kind: "ownerHire", name: "Dee", role: "Researcher" })
      .employees.at(-1)!.id;
    first.start(STUDIO, goal(TARGET));
    const [p] = first.list(STUDIO);
    p.tickets.push({ ...p.tickets[0], id: randomUUID(), employee: other });
    first.save(STUDIO, p);
    lab.db
      .prepare("INSERT INTO dialogue VALUES(?,?,?,?,?,?,?)")
      .run(STUDIO, randomUUID(), TARGET, "Remember", "Saved", "Answered", 1);
    for (const id of [TARGET, other])
      first.retire(STUDIO, id, first.departure(STUDIO, id).digest);
    lab.db.close();
    lab = new Lab(path);
    const board = new OfficeService(new Conversations(new Runner(lab)));
    const lookup = (person: string) =>
      formerChat(board, STUDIO, { kind: "formerChat", person });
    assert.equal(lookup(TARGET).messages[0].reply, "Saved");
    assert.equal(lookup(TARGET).projects.length, 1);
    assert.equal(lookup(other).projects.length, 1);
    const [paused] = board.list(STUDIO);
    assert.equal(paused.indirectDepartures, undefined);
    const next = board.c.r.team
      .apply(STUDIO, { kind: "ownerHire", name: "Jess", role: "Researcher" })
      .employees.at(-1)!.id;
    paused.tickets[0].employee = next;
    delete paused.tickets[0].needsReplacement;
    board.save(STUDIO, paused);
    assert.equal(board.list(STUDIO)[0].state, "Needs input");
    assert.deepEqual(lookup(TARGET).projects, []);
    assert.equal(lookup(other).projects.length, 1);
  } finally {
    if (lab.db.isOpen) lab.db.close();
    unlinkSync(path);
  }
});

test("an owner handover binds the exact recipient, content and term to retirement", (t) => {
  const {c,service} = setup();
  t.after(()=>c.r.lab.db.close());
  const note = {recipient:ROOT, text:"Review the editorial calendar.", days:7};
  const plain = service.departure(STUDIO,TARGET);
  const review = service.departure(STUDIO,TARGET,note);
  assert.notEqual(plain.digest,review.digest);
  assert.throws(()=>service.departure(STUDIO,TARGET,{...note,recipient:TARGET}));
  assert.throws(()=>service.departure(STUDIO,TARGET,{...note,recipient:"cloud-manager"}));
  assert.throws(()=>service.departure(STUDIO,TARGET,{...note,text:"password=example"}));
  for(const altered of [{...note,text:"Different instruction"}, {...note,days:90}, undefined])
    assert.throws(()=>service.retire(STUDIO,TARGET,review.digest,undefined,altered));
  assert.equal(service.notes.all(STUDIO).length,0);
  c.r.db.exec("CREATE TRIGGER reject_brief BEFORE INSERT ON note_scope BEGIN SELECT RAISE(ABORT,'Write failed'); END");
  assert.throws(()=>service.retire(STUDIO,TARGET,review.digest,undefined,note),/Write failed/);
  assert.equal(service.departure(STUDIO,TARGET,note).digest,review.digest);
  c.r.db.exec("DROP TRIGGER reject_brief");
  service.retire(STUDIO,TARGET,review.digest,undefined,note);
  const [saved]=service.notes.visible(STUDIO,ROOT);
  assert.equal(saved.source,"Owner handover");
  assert.equal(saved.note,note.text);
  assert.equal(service.notes.visible(STUDIO,TARGET).length,0);
  assert.equal(service.notes.all(OTHER).length,0);
  assert.throws(()=>service.retire(STUDIO,TARGET,review.digest,undefined,note));
  assert.equal(service.notes.all(STUDIO).length,1);
});
