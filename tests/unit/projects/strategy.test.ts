import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { OfficeService } from "../../../server/operations/officeService";
import { Conversations } from "../../../server/conversation/conversations";
import {
  needsPlanReview,
  planReviewLabel,
  snapshot,
  workQuery,
  workReply,
  workReport,
} from "../../../src/projects/workLookup";
const o = "studio",
  manager = "studio-manager",
  worker = "studio-researcher";
const plan = JSON.stringify({
  action: "assign",
  employee: "Maya Chen",
  task: "Compare channels",
  criteria: "List risks",
  reason: "Research specialty",
  access: "send",
});
function setup(replies: string[] = [plan]) {
  const lab = new Lab(":memory:"),
    calls: string[] = [];
  const c = new Conversations(
    new Runner(
      lab,
      async (_, prompt) => {
        calls.push(prompt);
        return {
          status: "ok",
          tokens: 4,
          text: replies[calls.length - 1] ?? "Unexpected",
        };
      },
      20,
      500000,
    ),
  );
  const b = new OfficeService(c);
  const current = () => b.list(o)[0];
  const draft = {
    id: randomUUID(),
    goal: "Write a marketing report",
    employee: "",
    limit: 5,
    due: "",
    recall: false,
    planFirst: true,
  };
  const approval = () => ({
    id: draft.id,
    revision: current().revision,
    op: "approvePlan",
    digest: current().proposal!.digest,
  });
  return { lab, calls, c, b, current, draft, approval };
}
test("planning stops across recovery, explicit approval creates one internal ticket and no new permissions", async (t) => {
  const { lab, calls, c, b, current, draft, approval } = setup([
    plan,
    plan,
    "Draft for Canada",
    JSON.stringify({ action: "finish", reason: "Ready" }),
  ]);
  t.after(() => lab.db.close());
  b.start(o, draft);
  await b.resume();
  const desk = new OfficeService(c);
  await desk.resume();
  assert.equal(calls.length, 1);
  assert.equal(current().state, "Needs input");
  assert.deepEqual(current().tickets, []);
  const first = approval();
  for (const patch of [
    { op: "continue", text: "go" },
    { op: "delegate", employee: worker, text: "go" },
    { op: "settings" },
    { digest: "stale" },
    { extraRuns: 3 },
    { access: "send" },
    { employee: worker },
    { op: "replan" },
  ])
    assert.throws(() => desk.change(o, { ...first, ...patch }));
  assert.throws(() => desk.change("cloud", first));
  desk.change(o, { ...first, op: "replan", text: "Cover Canada only" });
  await desk.resume();
  assert.match(calls[1], /Cover Canada only/);
  assert.match(calls[1], /Compare channels/);
  assert.equal(calls.length, 2);
  assert.deepEqual(current().tickets, []);
  assert.throws(() => desk.change(o, first));
  assert.throws(() =>
    desk.change(o, { ...first, revision: current().revision }),
  );
  const next = approval();
  desk.change(o, next);
  assert.throws(() => desk.change(o, next));
  assert.equal(current().tickets.length, 1);
  assert.equal(current().tickets[0].employee, worker);
  assert.equal(current().tickets[0].task, "Compare channels");
  assert(!("access" in current().tickets[0]));
  assert(!current().grants);
  assert.equal(current().limit, 5);
  await desk.resume();
  assert.equal(current().state, "Ready");
  assert.equal(calls.length, 4);
  assert.equal(current().approval, undefined);
});
test("paused, changed and canceled assignments cannot be approved", async (t) => {
  const { lab, calls, c, b, current, draft, approval } = setup();
  t.after(() => lab.db.close());
  b.start(o, draft);
  await b.resume();
  const action = approval();
  for (const held of [true, false]) {
    await b.act(o, {
      kind: "employeeHold",
      employee: worker,
      held,
      revision: c.r.holds.employee(o, worker).revision,
      confirm: true,
    });
    if (held) assert.throws(() => b.change(o, action), /paused/);
  }
  c.r.team.apply(o, { kind: "ownerHire", role: "Researcher", name: "Toby" });
  assert.throws(() => b.change(o, action), /team changed/);
  b.change(o, { ...action, op: "cancel" });
  assert.throws(() => b.change(o, action));
  await b.resume();
  assert.equal(current().state, "Canceled");
  assert.equal(calls.length, 1);
  assert.deepEqual(current().tickets, []);
});
test("plan-only creation rejects scope extensions and cannot delegate planning", async (t) => {
  const { lab, b, calls, current, draft } = setup([
    plan.replace("assign", "delegate"),
  ]);
  t.after(() => lab.db.close());
  for (const patch of [
    { employee: worker },
    { skills: true },
    { recall: true },
    { managerPermission: randomUUID() },
    { followUp: "Another draft" },
    { limit: 2 },
  ])
    assert.throws(() => b.start(o, { ...draft, ...patch }));
  b.start(o, draft);
  await b.resume();
  assert.equal(calls.length, 1);
  assert.equal(current().state, "Needs input");
  assert(!current().proposal);
  assert.deepEqual(current().tickets, []);
});
test("a missed milestone can be released without approving or losing a pending proposal", async (t) => {
  const { lab, b, calls, current, draft, approval } = setup();
  t.after(() => lab.db.close());
  const watch = { target: "draft", deadline: Date.now() + 60000 };
  b.start(o, { ...draft, watch });
  await b.resume();
  const original = approval();
  b.flagMissed(null, watch.deadline);
  assert.throws(() => b.change(o, original), /milestone/);
  await b.act(o, {
    kind: "monitor",
    id: draft.id,
    revision: original.revision,
    prior: current().watch!.id,
    confirm: true,
  });
  await b.resume();
  assert.equal(calls.length, 1);
  assert.deepEqual(current().tickets, []);
  assert.equal(current().proposal?.digest, original.digest);
  assert.throws(() => b.change(o, original));
  b.change(o, approval());
  assert.equal(current().state, "Assigned");
});

import { runOffer } from "../../../server/runtime/runOffer";
function consentFor({
  amount,
  signature,
  expires,
}: NonNullable<ReturnType<typeof runOffer>>) {
  return { amount, signature, expires };
}
test("Resume offers the draft and required reviews when one run remains after a quota interruption", async (t) => {
  const { lab, b, c, current, draft, approval } = setup();
  t.after(() => lab.db.close());
  const lead = c.r.team
    .apply(o, { kind: "ownerHire", role: "Reviewer", name: "Rae" })
    .employees.at(-1)!;
  lab.db
    .prepare("INSERT OR REPLACE INTO reporting VALUES(?,?,?,?)")
    .run(o, worker, "Research", lead.id);
  b.start(o, draft);
  await b.resume();
  b.change(o, approval());
  const p = current();
  p.state = "Needs input";
  p.used = 4;
  assert.equal(runOffer(b, o, p), undefined);
  p.reason = "The remaining runs cannot cover drafting and the required reviews. Check the project allowance.";
  assert.equal(runOffer(b, o, p)?.amount, 2);
  p.ongoing = { goalId: randomUUID(), slot: 1 };
  b.save(o, p);
  const offer = b.view(o).projects[0].runOffer!;
  assert.equal(offer.needed, 3);
  assert.equal(offer.amount, 4);
  const action = {
    op: "continue",
    id: p.id,
    revision: current().revision,
    text: "Continue the existing draft using the assignment evidence.",
  };
  assert.throws(() => b.change(o, action), /approve the increase/);
  b.change(o, { ...action, increase: consentFor(offer) });
  assert.equal(current().limit, 9);
  assert.equal(current().used, 4);
  assert.equal(current().state, "Assigned");
  assert.equal(current().tickets.at(-1)?.id, p.tickets.at(-1)?.id);
});
test("Resume requires fresh exact consent for the remaining review and cannot reset office capacity", async (t) => {
  const { lab, b, c, calls, current, draft } = setup([
    plan,
    "Channel analysis",
    JSON.stringify({ action: "finish", reason: "Accepted" }),
  ]);
  t.after(() => lab.db.close());
  b.start(o, { ...draft, limit: 2, planFirst: false });
  await b.resume();
  assert.equal(calls.length, 2);
  const p = current(),
    action = {
      op: "continue",
      id: p.id,
      revision: p.revision,
      text: "Check analysis",
    };
  const offer = b.view(o).projects[0].runOffer!;
  assert.equal(offer.amount, 1);
  assert.equal(offer.stage, "the remaining review");
  const increase = consentFor(offer);
  for (const receipt of [
    undefined,
    { ...increase, amount: 2 },
    { ...increase, expires: increase.expires + 1 },
    consentFor(runOffer(b, o, p, Date.now() - 901000)!),
    consentFor(runOffer(b, o, { ...p, id: randomUUID() })!),
  ])
    assert.throws(
      () => b.change(o, { ...action, increase: receipt }),
      /approve the increase/,
    );
  assert.throws(() => b.change("cloud", { ...action, increase }));
  c.r.team.apply(o, { kind: "ownerHire", role: "Researcher", name: "Lane" });
  assert.throws(
    () => b.change(o, { ...action, increase }),
    /approve the increase/,
  );
  assert.equal(current().limit, 2);
  lab.db
    .prepare("INSERT OR REPLACE INTO office_caps(office,attempts) VALUES(?,0)")
    .run(o);
  const blocked = c.r.admission(o);
  assert.equal(blocked.slots, 0);
  const fresh = {
    ...action,
    increase: consentFor(b.view(o).projects[0].runOffer!),
  };
  b.change(o, fresh);
  assert.throws(() => b.change(o, fresh));
  await b.resume();
  assert.deepEqual(c.r.admission(o), blocked);
  assert.equal(current().limit, 3);
  assert.equal(calls.length, 2);
  lab.db.prepare("DELETE FROM office_caps WHERE office=?").run(o);
  await new OfficeService(c).resume();
  assert.equal(calls.length, 3);
  assert.equal(current().state, "Ready");
  assert.equal(current().limit, 3);
  assert(!current().baseLimit);
});
test("a manager proposal covers the whole reporting chain and unused runs end at interruption", async (t) => {
  const { lab, b, c, current, draft, approval, calls } = setup([plan, plan]);
  t.after(() => lab.db.close());
  const lead = c.r.team
    .apply(o, { kind: "ownerHire", role: "Reviewer", name: "Rae" })
    .employees.at(-1)!;
  lab.db
    .prepare("INSERT OR REPLACE INTO reporting VALUES(?,?,?,?)")
    .run(o, worker, "Research", lead.id);
  b.start(o, { ...draft, limit: 3 });
  await b.resume();
  const first = approval();
  b.change(o, { ...first, op: "replan", text: "Include dates" });
  await b.resume();
  const offer = b.view(o).projects[0].runOffer!;
  assert.equal(offer.needed, 3);
  assert.equal(offer.amount, 2);
  assert.throws(() => b.change(o, approval()));
  assert.throws(() =>
    b.change(o, {
      ...approval(),
      op: "replan",
      text: "change",
      increase: consentFor(offer),
    }),
  );
  const a = { ...approval(), increase: consentFor(offer) };
  b.change(o, a);
  assert.equal(current().limit, 5);
  assert.equal(current().tickets.length, 1);
  b.change(o, { op: "pause", id: draft.id, revision: current().revision });
  assert.equal(current().limit, 3);
  assert(!current().baseLimit);
  assert.match(current().log.at(-1)!.text, /Released 2/);
  assert.equal(calls.length, 2);
});
test("the project ceiling cannot be exceeded even with an authentic shortfall", async (t) => {
  const { lab, b, current, draft } = setup([plan]);
  t.after(() => lab.db.close());
  b.start(o, { ...draft, limit: 20 });
  await b.resume();
  const p = current();
  p.used = 20;
  b.save(o, p);
  const offer = b.view(o).projects[0].runOffer!;
  assert(offer.ceiling);
  assert.throws(
    () =>
      b.change(o, {
        id: p.id,
        revision: p.revision,
        op: "approvePlan",
        digest: p.proposal!.digest,
        increase: consentFor(offer),
      }),
    /ceiling/,
  );
  assert.equal(current().limit, 20);
  assert(!current().tickets.length);
});
test("conflicting stored states cannot bypass plan consent when the offer is suppressed", async (t) => {
  const { lab, b, current, draft, approval } = setup([plan]);
  t.after(() => lab.db.close());
  b.start(o, { ...draft, limit: 3 });
  await b.resume();
  const p = current();
  p.used = 3;
  for (const conflict of [
    { afterStep: { at: 1, text: "pause" } },
    { document: { state: "Private draft" } },
    { reads: [{ employee: worker }] },
  ]) {
    lab.db
      .prepare("UPDATE projects SET body=? WHERE office=? AND id=?")
      .run(JSON.stringify({ ...p, ...conflict }), o, draft.id);
    assert.throws(() => b.change(o, approval()), /current plan/);
    assert(!current().tickets.length);
  }
});
test("local manager status, project thread and plan cue guide to Work without leaking payload or overriding blockers", async (t) => {
  const { lab, b, c, calls, current, draft, approval } = setup([plan]);
  t.after(() => lab.db.close());
  const watch = { target: "draft", deadline: Date.now() + 60000 };
  b.start(o, { ...draft, watch });
  await b.resume();
  assert.equal(calls.length, 1);
  const before = structuredClone(current());
  const digest = before.proposal!.digest;
  const leak = /Compare channels|List risks|Research specialty|Maya Chen|Inspect blocker/;
  const ask = async (text: string, person = manager) => {
    await b.act(o, { kind: "ask", text, id: randomUUID(), person, recall: true });
    return c.history(o, person).at(-1)!;
  };
  const thread = async (text: string) => {
    const res = await b.projectThread(o, {
      kind: "projectThread",
      project: draft.id,
      person: manager,
      turn: { id: randomUUID(), text, revision: current().revision },
    });
    return res.history.at(-1)!;
  };
  assert.equal(needsPlanReview(before, manager), true);
  assert.equal(needsPlanReview(before, worker), false);
  assert.equal(needsPlanReview({ ...before, actor: worker }, manager), false);
  for (const prompt of [
    "What do you need from me?",
    "Project status",
    "What needs my attention?",
  ]) {
    const m = await ask(prompt);
    assert.equal(m.state, snapshot);
    assert.ok(m.local);
    assert.match(m.reply!, /Review team plan in Work/);
    assert.doesNotMatch(m.reply!, leak);
    assert.ok(!m.reply!.includes(digest));
  }
  for (const prompt of ["Project status", "What do you need from me?"]) {
    const m = await thread(prompt);
    assert.equal(m.state, snapshot);
    assert.ok(m.local);
    assert.match(m.reply!, /Review team plan in Work/);
    assert.doesNotMatch(m.reply!, leak);
    assert.ok(!m.reply!.includes(digest));
  }
  const workerReply = await ask("What do you need from me?", worker);
  assert.doesNotMatch(workerReply.reply!, /Review team plan in Work/);
  assert.equal(calls.length, 1);
  assert.deepEqual(current(), before);
  const people = c.people(o),
    me = people.find((e) => e.id === manager)!;
  const needsQ = workQuery("What do you need from me?", true)!;
  const stepFor = (
    extra: Partial<Parameters<typeof workReport>[3][number]>,
  ) => workReply(needsQ, workReport(needsQ, me, people, [{ ...before, ...extra }]));
  assert.throws(
    () => b.askOwner(o, structuredClone(before), "PRIVATE_QUESTION"),
    /Not a project question/,
  );
  const withQuestion = structuredClone(before);
  withQuestion.state = "Planning";
  b.askOwner(o, withQuestion, "PRIVATE_QUESTION");
  assert.equal(withQuestion.state, "Needs input");
  assert.ok(withQuestion.proposal);
  const questionReply = workReply(
    needsQ,
    workReport(needsQ, me, people, [withQuestion]),
  );
  assert.match(questionReply, /Answer a question/);
  assert.doesNotMatch(questionReply, /Review team plan in Work/);
  assert.doesNotMatch(questionReply, /PRIVATE_QUESTION/);
  assert.equal(needsPlanReview(withQuestion, manager), false);
  const blockers: [Partial<Parameters<typeof workReport>[3][number]>, RegExp][] = [
    [{ ownerPause: "Assigned" as typeof before.ownerPause }, /Review your pause/],
    [
      { handoffRequired: true as unknown as typeof before.handoffRequired },
      /Choose a replacement/,
    ],
    [
      { reviewPause: true as unknown as typeof before.reviewPause },
      /Review corrections/,
    ],
    [
      {
        document: {
          state: "Private draft",
        } as unknown as typeof before.document,
      },
      /Review private sharing/,
    ],
    [{ recoveryHeld: true }, /Inspect blocker/],
    [
      { afterStep: { at: 1, text: "pause" } as unknown as typeof before.afterStep },
      /Inspect blocker/,
    ],
    [{ actor: worker }, /Inspect blocker/],
  ];
  for (const [extra, expected] of blockers) {
    const out = stepFor(extra);
    assert.match(out, expected);
    assert.doesNotMatch(out, /Review team plan in Work/);
    assert.equal(needsPlanReview({ ...before, ...extra }, manager), false);
  }
  for (const blocked of [
    { running: true },
    { waitingFor: "Maya Chen" },
    { checkpointWaiting: true },
    { memory: { stale: true } },
  ])
    assert.equal(needsPlanReview({ ...before, ...blocked }, manager), false);
  b.flagMissed(null, watch.deadline);
  const missedReply = await ask("What do you need from me?");
  assert.match(missedReply.reply!, /Review missed checkpoint/);
  assert.doesNotMatch(missedReply.reply!, /Review team plan in Work/);
  assert.doesNotMatch((await thread("Project status")).reply!, /Review team plan in Work/);
  await b.act(o, {
    kind: "monitor",
    id: draft.id,
    revision: current().revision,
    prior: current().watch!.id,
    confirm: true,
  });
  assert.match(
    (await ask("What do you need from me?")).reply!,
    /Review team plan in Work/,
  );
  b.change(o, approval());
  assert.equal(needsPlanReview(current(), manager), false);
  assert.doesNotMatch(
    (await ask("What do you need from me?")).reply!,
    /Review team plan in Work/,
  );
  assert.doesNotMatch(
    (await ask("Project status")).reply!,
    /Review team plan in Work/,
  );
  assert.doesNotMatch(
    (await thread("Project status")).reply!,
    /Review team plan in Work/,
  );
  assert.equal(calls.length, 1);
  assert.equal(planReviewLabel, "Review team plan in Work");
});
test("canceling a pending manager proposal removes the plan review cue", async (t) => {
  const { lab, b, c, calls, current, draft, approval } = setup([plan]);
  t.after(() => lab.db.close());
  b.start(o, draft);
  await b.resume();
  assert.equal(needsPlanReview(current(), manager), true);
  b.change(o, { ...approval(), op: "cancel" });
  assert.equal(needsPlanReview(current(), manager), false);
  await b.act(o, {
    kind: "ask",
    text: "What do you need from me?",
    id: randomUUID(),
    person: manager,
    recall: true,
  });
  assert.doesNotMatch(
    c.history(o, manager).at(-1)!.reply!,
    /Review team plan in Work/,
  );
  const res = await b.projectThread(o, {
    kind: "projectThread",
    project: draft.id,
    person: manager,
    turn: {
      id: randomUUID(),
      text: "Project status",
      revision: current().revision,
    },
  });
  assert.doesNotMatch(
    res.history.at(-1)!.reply!,
    /Review team plan in Work/,
  );
  assert.equal(calls.length, 1);
});
