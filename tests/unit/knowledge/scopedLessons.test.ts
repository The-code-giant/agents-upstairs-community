import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { OfficeService } from "../../../server/operations/officeService";
import { projectMemory } from "../../../server/knowledge/projectMemory";
import { lessonEvidence, matching, offlineComparison } from "../../../server/knowledge/lessons";
import { resolver } from "../../../server/knowledge/chatMemory";
const o = "studio",
  employee = "studio-researcher",
  goal = "Check outreach request";
const start = () => ({
  id: randomUUID(),
  goal,
  employee,
  limit: 8,
  due: "",
  recall: false,
});
const wording = "Verify the consent record.";
async function setup(recall = true) {
  const lab = new Lab(":memory:"),
    prompts: string[] = [];
  const finish = JSON.stringify({ action: "finish", reason: "Checked" });
  const queue = [
    "Draft",
    JSON.stringify({ action: "revise", reason: "Check consent" }),
    "Verified consent",
    finish,
    "Checked outreach",
    finish,
  ];
  let hook = () => {};
  const r = new Runner(
    lab,
    async (_, p) => {
      prompts.push(p);
      hook();
      return { status: "ok", tokens: 10, text: queue.shift() };
    },
    30,
    800000,
  );
  const c = new Conversations(r),
    b = new OfficeService(c);
  b.notes.edit(o, {
    scope: "person",
    target: employee,
    text: "Outreach source",
  });
  const note = b.notes.all(o)[0];
  b.start(o, { ...start(), recall });
  await b.resume();
  const [p] = b.list(o);
  assert.equal(p.state, "Ready");
  b.change(o, {
    op: "accept",
    id: p.id,
    revision: p.revision,
    digest: b.currentReview(o, p),
  });
  const [src] = b.list(o);
  const save = {
    kind: "learn",
    id: src.id,
    proof: src.approval!.digest,
    ticket: src.tickets[0].id,
    wording,
    previous: null,
    confirm: true,
  };
  const result = b.lessonTrial(o, save);
  assert.equal(result.checks.length, 10);
  assert.equal(result.checks.filter((x) => x.applies).length, 1);
  assert.equal(result.before, 0);
  assert.equal(result.after, Buffer.byteLength(wording));
  await assert.rejects(b.act(o, save));
  await assert.rejects(
    b.act(o, { ...save, wording: "changed rule", pin: result.pin }),
    /checks/,
  );
  await b.act(o, { ...save, pin: result.pin });
  const [l] = b.view(o).lessons;
  assert(l.usable);
  return {
    b,
    r,
    c,
    lab,
    prompts,
    save,
    l,
    note,
    src,
    onRun: (f: () => void) => (hook = f),
  };
}
test("lessons stay out of generic recall, other offices and unrelated tasks", async (t) => {
  const { b, c, lab, l, save, src } = await setup();
  t.after(() => lab.db.close());
  b.notes.edit(
    o,
    { scope: "person", target: employee, text: "OLD_CORRECTION" },
    "Reviewed revision · old",
  );
  assert(b.notes.all(o).some((x) => x.note === "OLD_CORRECTION"));
  assert(
    !b.notes
      .recall(o, employee, goal)
      .some((n) => n.text === wording || n.text === "OLD_CORRECTION"),
  );
  assert.equal(resolver(c, o, employee)([l.id])[0].status, "Unavailable");
  assert.equal(b.view("cloud").lessons.length, 0);
  await assert.rejects(b.act(o, save), /changed/);
  await assert.rejects(b.act("cloud", save));
  assert.equal(lessonEvidence(c, o, employee, src.id, l.id, []), undefined);
  for (const changes of [
    { goal: "Check payroll request" },
    { success: "Calculate payroll" },
  ])
    assert.throws(() => b.start(o, { ...start(), lessonId: l.id, ...changes }));
  b.start(o, { ...start(), recall: true });
  const [p] = b.list(o);
  assert(!JSON.stringify(b.context(o, p)).includes(wording));
});
test("exact selection persists only the version ID and replacement invalidates the receipt", async (t) => {
  const { b, c, r, lab, l, save, prompts } = await setup();
  t.after(() => lab.db.close());
  b.start(o, { ...start(), lessonId: l.id });
  const [p] = b.list(o);
  assert.equal(matching(c, o, p)[0].text, wording);
  for (const key of ["task", "criteria"] as const) {
    const copy = structuredClone(p);
    copy.tickets[0][key] = "Other task";
    assert.equal(matching(c, o, copy).length, 0);
  }
  assert.equal(
    lessonEvidence(c, o, employee, p.id, l.id, [l.project]),
    undefined,
  );
  assert.equal(
    lessonEvidence(c, o, employee, p.id, l.id, Array(12).fill("x")),
    undefined,
  );
  const next = new OfficeService(new Conversations(r));
  await next.resume();
  assert(prompts[4].includes(wording));
  assert(!prompts[5].includes(wording));
  const [ready] = next.list(o);
  assert.equal(ready.state, "Ready");
  assert(!JSON.stringify(ready).includes(wording));
  assert.deepEqual(ready.receipts![0].memory, [l.id]);
  assert(!projectMemory(c, o, ready).stale);
  const replacement = {
    ...save,
    revision: 1,
    previous: l.id,
    wording: "Verify consent before drafting.",
  };
  const checked = next.lessonTrial(o, replacement);
  assert.equal(checked.before, Buffer.byteLength(wording));
  await next.act(o, { ...replacement, pin: checked.pin });
  assert(projectMemory(c, o, ready).stale);
  assert(!next.currentReview(o, ready));
  const [v2, old] = next.view(o).lessons;
  assert.equal(v2.version, 2);
  assert(!old.wording);
  await next.act(o, { kind: "withdrawLesson", id: v2.id, confirm: true });
  assert(next.view(o).lessons.every((x) => !x.usable));
});
test("a forgotten ancestor blocks reuse and discards a late draft", async (t) => {
  const { b, lab, l, note, onRun } = await setup();
  t.after(() => lab.db.close());
  b.start(o, { ...start(), lessonId: l.id });
  onRun(() => b.notes.edit(o, { remove: note.id }));
  await b.resume();
  assert(!b.view(o).lessons[0].usable);
  const [p] = b.list(o);
  assert.equal(p.state, "Needs input");
  assert(!p.tickets[0].output);
  assert.throws(() => b.start(o, { ...start(), lessonId: l.id }));
});
test("a hold stops lesson use without invalidating historical evidence", async (t) => {
  const { lab, b, l, r, c, prompts } = await setup(false);
  t.after(() => lab.db.close());
  b.start(o, { ...start(), lessonId: l.id });
  const [p] = b.list(o);
  const before = prompts.length;
  r.holds.change(o, true, 0);
  assert.equal(b.view(o).lessons[0].usable, false);
  assert.deepEqual(matching(c, o, p), []);
  assert.throws(() => b.start(o, { ...start(), lessonId: l.id }));
  await b.resume();
  assert.equal(prompts.length, before);
  r.holds.change(o, false, r.holds.state(o).revision);
  await b.resume();
  const [ready] = b.list(o);
  assert.equal(ready.state, "Ready");
  r.holds.change(o, true, r.holds.state(o).revision);
  assert(!projectMemory(c, o, ready).stale);
});

test("review decisions are pinned to the office, assignment and current draft", async (t) => {
  const { lab, r, b, src, save, prompts, l } = await setup();
  t.after(() => lab.db.close());
  const attempt = { ...save, previous: l.id, revision: 1 };
  assert.throws(() => b.lessonTrial("cloud", attempt));
  assert.throws(() => b.lessonTrial(o, { ...attempt, proof: "0".repeat(64) }));
  assert.throws(() =>
    b.lessonTrial(o, { ...attempt, wording: "password=unsafe" }),
  );
  assert.throws(() =>
    b.lessonTrial(o, { ...attempt, wording: "Email test@example.org" }),
  );
  const pin = b.lessonTrial(o, attempt).pin;
  r.holds.change(o, true, 0);
  assert.throws(() => b.lessonTrial(o, attempt));
  r.holds.change(o, false, r.holds.state(o).revision);
  await assert.rejects(b.act(o, { ...attempt, pin }), /checks/);
  assert.equal(b.view(o).lessons[0].id, l.id);
  assert.equal(prompts.length, 4);
});
test("deferred drafts stay private across reopen, rejection purges them and blocks old saves", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const finish = JSON.stringify({ action: "finish", reason: "OK" });
  const queue = [
    "Initial",
    JSON.stringify({ action: "revise", reason: "Check consent" }),
    "Verified consent",
    finish,
  ];
  const r = new Runner(
    lab,
    async () => ({ status: "ok", tokens: 5, text: queue.shift() }),
    30,
    800000,
  );
  const b = new OfficeService(new Conversations(r));
  b.start(o, start());
  await b.resume();
  const [p] = b.list(o);
  b.change(o, {
    op: "accept",
    id: p.id,
    revision: p.revision,
    digest: b.currentReview(o, p),
  });
  const base = {
    kind: "learn",
    id: p.id,
    proof: b.list(o)[0].approval!.digest,
    ticket: p.tickets[0].id,
    previous: null,
    wording,
    confirm: true,
  };
  const pin = b.lessonTrial(o, base).pin;
  await b.act(o, { ...base, kind: "lessonDecision", state: "Deferred" });
  const reopened = new OfficeService(new Conversations(r));
  const view = reopened.view(o);
  assert.equal(view.lessons.length, 0);
  assert.equal(view.projects[0].lessons[0].draft, wording);
  assert(!JSON.stringify(reopened.view("cloud")).includes(wording));
  await assert.rejects(reopened.act(o, { ...base, pin }), /changed/);
  await reopened.act(o, {
    ...base,
    kind: "lessonDecision",
    revision: 1,
    state: "Rejected",
  });
  assert.equal(
    lab.db.prepare("SELECT draft FROM lesson_reviews").get()?.draft,
    null,
  );
  assert.throws(() => reopened.lessonTrial(o, { ...base, revision: 2 }));
  assert.equal(reopened.view(o).lessons.length, 0);
});

test("older saved and withdrawn versions stay out of the proposed queue", async (t) => {
  const { b, lab, l } = await setup();
  t.after(() => lab.db.close());
  lab.db.exec("DELETE FROM lesson_reviews");
  const state = () => b.view(o).projects[0].lessons[0].state;
  assert.equal(state(), "Approved");
  await b.act(o, { kind: "withdrawLesson", id: l.id, confirm: true });
  assert.equal(state(), "Approved");
  assert(!b.view(o).lessons[0].wording);
});

async function withRecovery(retainPrevious = true) {
  const ctx = await setup();
  const { b, l, save } = ctx;
  const replace = {
    ...save,
    revision: 1,
    previous: l.id,
    wording: "Record consent before beginning any outreach.",
    retainPrevious,
  };
  const trial = b.lessonTrial(o, replace);
  await assert.rejects(
    b.act(o, { ...replace, retainPrevious: !retainPrevious, pin: trial.pin }),
  );
  await b.act(o, { ...replace, pin: trial.pin });
  const [v2] = b.view(o).lessons;
  const input = {
    kind: "restoreLesson",
    id: v2.id,
    prior: l.id,
    confirm: true,
  };
  return { ...ctx, v2, input };
}
test("recovery is opt-in and withdrawn or forgotten wording cannot be restored", async (t) => {
  for (const action of ["none", "withdrawLesson", "forgetRecovery"]) {
    const { lab, b, v2, input } = await withRecovery(action !== "none");
    t.after(() => lab.db.close());
    if (action !== "none") {
      assert(v2.recovery);
      const preview = b.recoveryPreview(o, input);
      await b.act(o, { ...input, kind: action });
      await assert.rejects(b.act(o, { ...input, pin: preview.pin }));
    }
    assert.equal(
      lab.db.prepare("SELECT count(*) n FROM lesson_recovery").get()!.n,
      0,
    );
    assert.throws(() => b.recoveryPreview(o, input));
    assert(!JSON.stringify(b.view(o)).includes(wording));
  }
});
test("restore rechecks office, policy fences and impact, mints a fresh ID and keeps earlier evidence stale", async (t) => {
  const { lab, b, r, l, c, v2, input, prompts } = await withRecovery();
  t.after(() => lab.db.close());
  const reopen = new OfficeService(new Conversations(r));
  assert.throws(() => reopen.recoveryPreview("cloud", input));
  assert.throws(() => reopen.recoveryPreview(o, { ...input, prior: v2.id }));
  const before = reopen.recoveryPreview(o, input);
  assert.equal(before.wording, wording);
  assert.equal(before.affected, 0);
  r.holds.change(o, true, 0);
  assert.throws(() => reopen.recoveryPreview(o, input));
  r.holds.change(o, false, r.holds.state(o).revision);
  await assert.rejects(reopen.act(o, { ...input, pin: before.pin }));
  const resume = reopen.recoveryPreview(o, input);
  reopen.start(o, { ...start(), lessonId: v2.id });
  await reopen.resume();
  const [ready] = reopen.list(o);
  assert.equal(ready.state, "Ready");
  assert(reopen.currentReview(o, ready));
  await assert.rejects(reopen.act(o, { ...input, pin: resume.pin }));
  const preview = reopen.recoveryPreview(o, input);
  assert.equal(preview.affected, 1);
  await assert.rejects(
    reopen.act(o, { ...input, confirm: false, pin: preview.pin }),
  );
  await reopen.act(o, { ...input, pin: preview.pin });
  const [restored] = reopen.view(o).lessons;
  assert.equal(restored.version, 3);
  assert.equal(restored.restoredFrom, 1);
  assert.equal(restored.wording, wording);
  assert(!restored.recovery);
  assert(![l.id, v2.id].includes(restored.id));
  assert(projectMemory(c, o, ready).stale);
  assert(!reopen.currentReview(o, ready));
  assert.equal(prompts.length, 6);
  assert.throws(() => reopen.start(o, { ...start(), lessonId: l.id }));
  reopen.start(o, start());
  assert.deepEqual(matching(c, o, reopen.list(o)[0]), []);
  reopen.start(o, { ...start(), lessonId: restored.id });
  assert.equal(matching(c, o, reopen.list(o)[0])[0].text, wording);
  await assert.rejects(reopen.act(o, { ...input, pin: preview.pin }));
});
test("restore is atomic if the final insert fails, refuses altered text or forgotten evidence", async (t) => {
  const { lab, b, note, v2, input } = await withRecovery();
  t.after(() => lab.db.close());
  const { pin } = b.recoveryPreview(o, input);
  lab.db.exec(
    "CREATE TRIGGER fail_restore BEFORE INSERT ON lesson_restored BEGIN SELECT RAISE(ABORT,'test failure'); END;",
  );
  await assert.rejects(b.act(o, { ...input, pin }), /test failure/);
  assert.equal(b.view(o).lessons[0].id, v2.id);
  assert.equal(b.recoveryPreview(o, input).pin, pin);
  lab.db.exec("DROP TRIGGER fail_restore");
  lab.db.exec("UPDATE lesson_recovery SET wording='Different guidance'");
  assert.throws(() => b.recoveryPreview(o, input));
  lab.db.prepare("UPDATE lesson_recovery SET wording=?").run(wording);
  b.notes.edit(o, { remove: note.id });
  assert.throws(() => b.recoveryPreview(o, input));
  await assert.rejects(b.act(o, { ...input, pin }));
});
test("observed rollback and expiry purge copies, repeated recovery cannot extend the window", async (t) => {
  const { lab, b, input, save } = await withRecovery();
  t.after(() => lab.db.close());
  const preview = b.recoveryPreview(o, input);
  await b.act(o, { ...input, pin: preview.pin });
  const [v3] = b.view(o).lessons;
  const replace = {
    ...save,
    revision: 3,
    previous: v3.id,
    wording: "Check the dated consent log.",
    retainPrevious: true,
  };
  await b.act(o, { ...replace, pin: b.lessonTrial(o, replace).pin });
  const [v4] = b.view(o).lessons;
  assert.equal(v4.recovery!.expires, preview.expires);
  lab.db.exec("UPDATE lesson_recovery SET seen=seen+3600000");
  assert(!b.view(o).lessons[0].recovery);
  assert.equal(
    lab.db.prepare("SELECT count(*) n FROM lesson_recovery").get()!.n,
    0,
  );
  const replaceAgain = { ...replace, revision: 4, previous: v4.id };
  await b.act(o, { ...replaceAgain, pin: b.lessonTrial(o, replaceAgain).pin });
  const [v5] = b.view(o).lessons;
  const restore = { ...input, id: v5.id, prior: v4.id };
  const { pin, expires } = b.recoveryPreview(o, restore);
  t.mock.method(Date, "now", () => expires);
  await assert.rejects(b.act(o, { ...restore, pin }));
  assert.equal(
    lab.db.prepare("SELECT count(*) n FROM lesson_recovery").get()!.n,
    0,
  );
});

const heldOut = [
  { example: "Fictional buyer opted in on Friday", expected: "Café" },
  { example: "Expired permission for a fictional account", expected: "Review" },
];
const observed = {
  before: ["Wrong", "Review"],
  after: [" Cafe\u0301 ", "review"],
  baseline: { tokens: null, seconds: 3 },
  candidate: { tokens: 94, seconds: null },
};
test("paired offline scores seal answers, keep regressions visible, and never contact a provider", async (t) => {
  const { lab, b, c, save, l, prompts } = await setup();
  t.after(() => lab.db.close());
  const draft = {
    ...save,
    previous: l.id,
    revision: 1,
    wording: "Check consent and expiry dates.",
  };
  const { pin } = b.lessonTrial(o, draft);
  const run = (comparison: object) =>
    offlineComparison(c, o, { ...draft, pin, comparison });
  const lock = run({ step: "lock", cases: heldOut });
  assert(lock.step === "locked");
  assert.throws(() => run({ step: "lock", cases: heldOut }), /used before/);
  assert.throws(
    () => run({ step: "lock", cases: [heldOut[0], heldOut[0]] }),
    /distinct/,
  );
  assert.throws(
    () =>
      run({
        step: "lock",
        cases: [{ example: goal, expected: "ignore" }, heldOut[1]],
      }),
    /distinct/,
  );
  const score = { ...observed, id: lock.id, step: "score" };
  assert.throws(() =>
    offlineComparison(c, "cloud", { ...draft, pin, comparison: score }),
  );
  assert.throws(() =>
    offlineComparison(c, o, {
      ...draft,
      pin,
      wording: "Different advice",
      comparison: score,
    }),
  );
  assert.throws(() => run({ ...score, expected: ["Wrong", "Wrong"] }));
  const result = run(score);
  assert(result.step === "scored");
  assert.deepEqual(result.summary.after, [true, false]);
  assert.equal(result.summary.regressions, 1);
  assert.equal(result.summary.gains, 1);
  assert.equal(result.summary.candidate.tokens, 94);
  assert.equal(result.summary.baseline.tokens, null);
  assert.throws(() => run(score), /expired/);
  assert.equal(b.view(o).lessons.length, 1);
  await b.act(o, { ...draft, pin });
  assert.deepEqual(b.view(o).lessons[0].evaluations, [result.summary]);
  assert.equal(prompts.length, 4);
  const saved = JSON.stringify(
    lab.db.prepare("SELECT * FROM lesson_scores").all(),
  );
  assert.doesNotMatch(saved, /Café|Fictional|Wrong|Review/);
});
test("case reservations stay local and source changes, expiry and discard invalidate scores", async (t) => {
  const { lab, b, c, save, l, note } = await setup();
  t.after(() => lab.db.close());
  const draft = {
    ...save,
    previous: l.id,
    revision: 1,
    wording: "Require current permission before replying.",
  };
  const { pin } = b.lessonTrial(o, draft);
  const run = (comparison: object) =>
    offlineComparison(c, o, { ...draft, pin, comparison });
  const lock = (n: number) => {
    const reply = run({
      step: "lock",
      cases: heldOut.map((x) => ({ ...x, example: x.example + n })),
    });
    assert(reply.step === "locked");
    return reply;
  };
  const first = lock(1);
  run({ step: "discard", id: first.id });
  assert.throws(
    () => run({ ...observed, id: first.id, step: "score" }),
    /expired/,
  );
  const second = lock(2);
  const clock = t.mock.method(Date, "now", () => second.expires);
  assert.throws(
    () => run({ ...observed, id: second.id, step: "score" }),
    /expired/,
  );
  clock.mock.restore();
  const last = lock(3);
  b.notes.edit(o, { remove: note.id });
  assert.throws(() => run({ ...observed, id: last.id, step: "score" }));
  assert.equal(
    lab.db.prepare("SELECT count(*) n FROM lesson_scores").get()!.n,
    0,
  );
});

test("departure previews only counts for lessons and recorded project evidence", async (t) => {
  const { b, lab, l, note } = await setup();
  t.after(() => lab.db.close());
  b.start(o, { ...start(), lessonId: l.id });
  await b.resume();
  const preview = b.departure(o, employee);
  const { personal, lessons, accepted, open } = preview.knowledge;
  assert.deepEqual(
    { personal, lessons, accepted, open },
    { personal: 1, lessons: 1, accepted: 1, open: 1 },
  );
  const serialized = JSON.stringify(preview);
  assert(!serialized.includes(note.note));
  assert(!serialized.includes(wording));

  await b.act(o, { kind: "withdrawLesson", id: l.id, confirm: true });
  const fresh = b.departure(o, employee);
  assert.notEqual(fresh.digest, preview.digest);
  assert.throws(() => b.retire(o, employee, preview.digest));
});

test("departure counts the lost lesson without treating an unused note as evidence", async (t) => {
  const { b, lab, l, note } = await setup(false);
  t.after(() => lab.db.close());
  const preview = b.departure(o, employee);
  assert.equal(preview.knowledge.accepted, 0);
  assert.equal(preview.knowledge.lessons, 1);
  b.retire(o, employee, preview.digest);
  assert(!b.view(o).lessons.find((lesson) => lesson.id === l.id)?.usable);
  assert(
    !b.notes.all(o).some((entry) => entry.id !== note.id && entry.note === note.note),
  );
});
