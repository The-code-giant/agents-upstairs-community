import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import {
  managerPulse,
  interval,
} from "../../../server/operations/managerPulse.ts";
import {
  linkPlanner,
  moduleGoal,
} from "../../../server/operations/plannerEdition.ts";
const o = "studio",
  manager = "studio-manager",
  employee = "studio-researcher";
function fixture() {
  const desk = new OfficeService(
    new Conversations(new Runner(new Lab(":memory:"))),
  );
  let wakes = 0;
  desk.resume = async () => {
    wakes++;
  };
  const id = randomUUID(),
    goal = "Build an internal example source module";
  desk.start(o, { id, goal, employee: "", limit: 20, due: "", recall: false });
  const read = () => desk.list(o).find((p) => p.id === id)!;
  const p = read();
  desk.assign(
    o,
    p,
    { employee, task: goal, criteria: "Review source" },
    manager,
  );
  desk.save(o, p);
  desk.mobileSource = (_, p) => p.id === id;
  const pulse = managerPulse(desk, o, manager, () => true);
  return { desk, pulse, read, wakes: () => wakes };
}
test("late checks do not burst, duplicate or spend idle model runs", () => {
  const { desk, wakes } = fixture();
  const t = Date.now();
  assert.throws(() =>
    desk.checks.save(o, { person: employee, revision: 0, minutes: 5 }, t),
  );
  desk.checks.save(o, { person: manager, revision: 0, minutes: 5 }, t);
  assert.equal(desk.checks.list(o)[manager].minutes, 5);
  assert.equal(desk.checks.tick(t + interval - 1), 0);
  assert.equal(desk.checks.tick(t + interval), 1);
  assert.equal(desk.checks.tick(t + interval), 0);
  assert.equal(desk.checks.tick(t + interval * 6), 1);
  assert.match(desk.checks.list(o)[manager].report, /Manager check/);
  desk.checks.save(
    o,
    { person: manager, revision: 1, minutes: 0 },
    t + interval * 6,
  );
  assert.equal(desk.checks.tick(t + interval * 7), 0);
  assert.equal(desk.checks.list(o)[manager].minutes, 0);
  assert.equal(wakes(), 0);
});
test("recover exact drained worker only, preserve manual cancellation and holds", async () => {
  for (const kind of ["manual", "drain", "pause", "timeout", "budget"]) {
    const { desk, read, wakes } = fixture();
    const now = Date.now();
    desk.checks.save(o, { person: manager, revision: 0, minutes: 5 }, now);
    const p = read(),
      event = "talk-" + p.step;
    if (kind === "drain" || kind === "pause")
      desk.c.r.db
        .prepare("INSERT INTO manager_drains VALUES(?,?,?,?)")
        .run(o, p.id, event, p.revision);
    p.receipts = [
      {
        stage: "Assigned",
        actor: employee,
        at: Date.now(),
        event,
        result: kind === "timeout" ? "Stopped · timeout" : "Canceled",
        settings: {},
      },
    ];
    p.state = "Needs input";
    if (kind === "pause") p.ownerPause = "Assigned";
    if (kind === "budget") p.used = 19;
    desk.log(p, "System", "Waiting", "blocked");
    desk.save(o, p);
    desk.checks.tick(now + interval);
    await Promise.resolve();
    const ok = kind === "drain" || kind === "timeout";
    assert.equal(read().state, ok ? "Assigned" : "Needs input", kind);
    assert.equal(wakes(), Number(ok));
  }
});
test("planner interface links all four modules and rejects unexpected imports", async () => {
  const files = [
    "import Pantry from './Pantry';import {plan} from './planner';import store from '@react-native-async-storage/async-storage';export default ()=>[Pantry,plan,store]",
    "export default function Pantry(){}",
    "import {recipes} from './recipes';export function plan(){return recipes}",
    "export const recipes=[1]",
  ];
  await linkPlanner(files);
  await assert.rejects(
    linkPlanner([
      ...files.slice(0, 3),
      "import 'node:fs';export const recipes=[]",
    ]),
  );
  files.forEach((_, i) =>
    assert.ok(moduleGoal(i, "x".repeat(220)).length <= 1500),
  );
});

import { DELIVERABLE_MAX_CHARS, parse } from "../../../server/runtime/cli.ts";
test("large valid source drafts compact before review, never arbitrary replies or truncated code", () => {
  const raw = (text: string) => ({
    code: 0,
    err: "",
    out: [
      { type: "item.completed", item: { type: "agent_message", text } },
      {
        type: "turn.completed",
        usage: { input_tokens: 10, output_tokens: 4700 },
      },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n"),
  });
  const code =
    "import React from 'react';" +
    " ".repeat(18001) +
    "export default function App(){return <View/>}";
  const oversizedOrdinary =
    "import React from 'react';" +
    " ".repeat(DELIVERABLE_MAX_CHARS + 1) +
    "export default function App(){return <View/>}";
  assert.match(
    parse("codex", raw(code), false, true).text ?? "",
    /return *<View/,
  );
  assert.equal(parse("codex", raw(code), true, true).status, "error");
  assert.equal(parse("codex", raw(oversizedOrdinary)).status, "error");
  assert.equal(parse("codex", raw(code + "("), false, true).status, "error");
});

import { editionCorrections } from "../../../server/operations/plannerEdition.ts";
import { hashText } from "../../../server/projects/projects.ts";
test("each returned card reserves once and the next check follows the latest child", () => {
  const { desk, read } = fixture();
  const p = read(),
    t = p.tickets[0],
    now = Date.now(),
    other = randomUUID();
  const { correct, current } = editionCorrections(
    desk,
    o,
    manager,
    [p.id, other],
    () => true,
  );
  desk.correctModule = correct;
  p.used = 19;
  p.actor = manager;
  p.state = "Needs input";
  t.output = "export const value=1";
  const digest = hashText(t.output);
  p.reviewPause = { ticket: t.id, digest };
  desk.log(p, manager, "Correct the result", "settings");
  Object.assign(p.log.at(-1)!, { ticket: t.id, digest, returned: true });
  desk.log(p, "System", "Reviewers returned this task", "blocked");
  desk.save(o, p);
  assert.equal(correct(o, p), false);
  desk.checks.save(o, { person: manager, minutes: 5, revision: 0 }, now);
  assert.equal(correct(o, p), false);
  const goal = "Build the second component";
  desk.start(o, {
    id: other,
    goal,
    employee: "",
    limit: 20,
    due: "",
    recall: false,
  });
  const donor = desk.list(o).find((x) => x.id === other)!;
  desk.assign(o, donor, { employee, task: goal, criteria: "review" }, manager);
  donor.tickets[0].output = "export const other=2";
  donor.tickets[0].accepted = true;
  donor.used = 7;
  donor.state = "Ready";
  desk.save(o, donor);
  assert.equal(correct(o, { ...p, ownerPause: "Review" }), false);
  desk.checks.tick(now + interval);
  assert.notEqual(current(p.id), p.id);
  assert.equal(correct(o, p), false);
  const child = desk.list(o).find((x) => x.id === current(p.id))!;
  assert.equal(child.limit, 6);
  assert.equal(child.tickets[0].original, t.output);
  assert.equal(child.tickets[0].feedback, "Correct the result");
  assert.equal(read().state, "Needs input");
  const saved = editionCorrections(desk, o, manager, [p.id, other], () => true);
  assert.equal(saved.current(p.id), child.id);
  assert.equal(saved.successor(o, p.id, p.revision), child.id);
  assert.equal(saved.successor(o, p.id, p.revision + 1), undefined);
  desk.mobileSource = (_, x) => x.id !== other;
  let next = child;
  for (let i = 0; i < 3; i++) {
    const ticket = next.tickets[0];
    next.actor = manager;
    next.used = i === 0 ? 5 : next.limit;
    next.state = "Needs input";
    ticket.output = "export const value=" + (i + 2);
    const digest = hashText(ticket.output);
    next.reviewPause = { ticket: ticket.id, digest };
    desk.log(next, manager, "Fix the remaining problem", "review", digest);
    Object.assign(next.log.at(-1)!, {
      ticket: ticket.id,
      digest,
      returned: true,
    });
    if (i === 0) {
      next.actor = employee;
      next.reviewPause.unchanged = true;
      ticket.original = ticket.output;
      ticket.feedback = "Fix the remaining problem";
      desk.log(
        next,
        employee,
        "Returned the same draft after feedback.",
        "settings",
        digest,
      );
    }
    desk.log(next, "System", "Reviewers returned this task", "blocked");
    desk.save(o, next);
    assert.equal(saved.correct(o, next), i < 2);
    if (i === 1)
      assert.equal(
        desk.list(o).find((x) => x.id === saved.current(p.id))?.limit,
        3,
      );
    assert.equal(saved.correct(o, next), false);
    if (i === 2) {
      const prior = randomUUID();
      desk.start(o, {
        id: prior,
        goal,
        employee: "",
        limit: 20,
        due: "",
        recall: false,
      });
      const old = desk.list(o).find((x) => x.id === prior)!;
      desk.assign(
        o,
        old,
        { employee, task: goal, criteria: "review" },
        manager,
      );
      old.tickets[0].output = "export const prior=1";
      old.tickets[0].accepted = true;
      old.used = 16;
      old.state = "Ready";
      desk.save(o, old);
      const pool = editionCorrections(
        desk,
        o,
        manager,
        [p.id, other],
        () => true,
        [prior, prior, other],
      );
      desk.mobileSource = (_, x) => x.id !== prior;
      assert.equal(pool.correct(o, next), false);
      desk.mobileSource = () => true;
      assert.equal(pool.correct(o, next), true);
      assert.equal(
        desk.list(o).find((x) => x.id === pool.current(p.id))?.limit,
        4,
      );
      assert.equal(pool.correct(o, next), false);
    }
    next = desk.list(o).find((x) => x.id === saved.current(p.id))!;
    if (i === 0) {
      assert.equal(next.actor, manager);
      assert.equal(next.clarification?.worker, employee);
      desk.decide(
        o,
        next,
        JSON.stringify({ action: "guide", reason: "Update the calculation" }),
      );
    }
  }
});

test("quality brief uses same developer once and rechecks authorization after inference", async () => {
  const { desk, read } = fixture();
  const p = read(),
    t = p.tickets[0];
  t.output = "export default function App(){}";
  t.accepted = true;
  p.used = 3;
  p.state = "Ready";
  desk.save(o, p);
  let valid = true,
    calls = 0;
  const { polish, current } = editionCorrections(
    desk,
    o,
    manager,
    [p.id],
    () => valid,
  );
  const event = randomUUID();
  Object.assign(desk.c, {
    infer: async () => {
      calls++;
      if (calls === 1) valid = false;
      return { state: "Answered", output: "Make the dinner view actionable." };
    },
  });
  await polish(event);
  assert.equal(calls, 0);
  desk.checks.save(o, { person: manager, minutes: 5, revision: 0 }, Date.now());
  const holds = desk.c.r.holds;
  const state = holds.state,
    person = holds.employee,
    blocked = holds.recovery.blocked;
  Object.assign(holds, { state: () => ({ held: true }) });
  await polish(event);
  Object.assign(holds, { state, employee: () => ({ held: true }) });
  await polish(event);
  Object.assign(holds, { employee: person });
  Object.assign(holds.recovery, { blocked: () => true });
  await polish(event);
  Object.assign(holds.recovery, { blocked });
  assert.equal(calls, 0);
  await polish(event);
  assert.equal(current(p.id), p.id);
  valid = true;
  await polish(event);
  await polish(event);
  assert.equal(calls, 2);
  const child = desk.list(o).find((x) => x.id === current(p.id))!;
  assert.equal(child.limit, 12);
  assert.equal(child.tickets[0].employee, employee);
  assert.equal(child.tickets[0].original, t.output);
  assert.equal(child.tickets[0].criteria, "Make the dinner view actionable.");
});

import { sourceEdits } from "../../../server/team/supervisor.ts";
test("focused edits preserve source on ambiguous context or oversized results", () => {
  const edit = (find: string, replace: string) =>
    JSON.stringify({ edits: [{ find, replace }] });
  assert.equal(sourceEdits("a b a", edit("a", "new")), "a b a");
  assert.equal(sourceEdits("a b a", edit("b", "new")), "a new a");
  assert.equal(sourceEdits("a b a", edit("b", " ".repeat(18000))), "a b a");
  assert.equal(sourceEdits("a b a", edit("z", "new")), "a b a");
});

test("one repeated draft gets a fresh manager question then a checked edit and review", () => {
  const { desk, read } = fixture();
  const now = Date.now();
  desk.checks.save(o, { person: manager, minutes: 5, revision: 0 }, now);
  const p = read(),
    t = p.tickets[0];
  const source = "export const value=1",
    digest = hashText(source);
  t.original = t.output = source;
  t.feedback = t.correction = "Correct the number";
  p.actor = employee;
  p.state = "Needs input";
  p.reviewPause = { ticket: t.id, digest, unchanged: true };
  desk.log(p, manager, t.feedback, "review", digest);
  Object.assign(p.log.at(-1)!, { returned: true, ticket: t.id });
  desk.log(
    p,
    employee,
    "Returned the same draft after feedback.",
    "settings",
    digest,
  );
  desk.log(p, "System", "Waiting", "blocked");
  desk.save(o, p);
  desk.checks.tick(now + interval);
  const work = read();
  assert.equal(work.actor, manager);
  assert.equal(work.clarification?.worker, employee);
  desk.decide(
    o,
    work,
    JSON.stringify({ action: "guide", reason: "Set the value to two." }),
  );
  assert.equal(work.actor, employee);
  const fallback = structuredClone(work);
  desk.decide(o, fallback, '{"edits":[]}');
  assert.equal(fallback.state, "Assigned");
  assert.equal(fallback.tickets[0].original, source);
  assert.match(fallback.log.at(-1)!.text, /complete corrected source/);
  desk.decide(o, fallback, "export const value=2");
  assert.equal(fallback.state, "Review");
  desk.decide(
    o,
    work,
    JSON.stringify({ edits: [{ find: "value=1", replace: "value=2" }] }),
  );
  assert.equal(work.state, "Review");
  assert.equal(work.tickets[0].output, "export const value=2");
});

test("a focused edit can compact without losing the changed JSX", () => {
  const original =
    "import React from 'react';" +
    " ".repeat(17900) +
    "export default ()=> <Text>before</Text>";
  const result = sourceEdits(
    original,
    JSON.stringify({
      edits: [{ find: "before", replace: "after".repeat(60) }],
    }),
  );
  assert.ok(result.length < 18000);
  assert.ok(result.includes("after".repeat(60)));
  assert.equal(
    sourceEdits(
      original,
      JSON.stringify({
        edits: [{ find: "before", replace: "after".repeat(3700) }],
      }),
    ),
    original,
  );
});
