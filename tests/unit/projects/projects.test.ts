import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { Projects, reviewDigest } from "../../../server/projects/projects.ts";
import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
const goal = () => ({
  goal: "Draft a plan",
  id: randomUUID(),
  employee: "studio-researcher",
  limit: 7,
  due: "",
  recall: false,
});
test("direct work is tracked by the manager and survives reload", () => {
  const c = new Conversations(new Runner(new Lab(":memory:")));
  const board = new Projects(c);
  const g = goal();
  board.start("studio", g);
  board.start("studio", g);
  const [p] = new Projects(c).list("studio");
  assert.equal(board.list("studio").length, 1);
  assert.equal(p.manager, "studio-manager");
  assert.equal(p.tickets[0].employee, g.employee);
  assert.throws(() =>
    board.start("studio", { ...goal(), employee: "cloud-researcher" }),
  );
  const update = { id: g.id, revision: 0, op: "comment", text: "Check Friday" };
  board.change("studio", update);
  assert.throws(() => board.change("studio", update));
  assert.throws(() => board.change("cloud", update));
  board.change("studio", { ...update, revision: 1, op: "cancel" });
  assert.equal(board.list("studio")[0].state, "Canceled");
});
import { Supervisor } from "../../../server/team/supervisor.ts";
test("manager delegates, rejects, reviews, hands off and returns evidence to owner", async () => {
  const scripts: any[] = [];
  const r = new Runner(
    new Lab(":memory:"),
    async () => ({
      status: "ok",
      tokens: 5,
      text: JSON.stringify(scripts.shift()),
    }),
    12,
    200000,
  );
  r.team.apply("studio", {
    kind: "ownerHire",
    name: "Ada",
    role: "Researcher",
  });
  const c = new Conversations(r);
  const b = new Supervisor(c);
  const employee = c.people("studio")[1].name;
  const plan = {
    action: "assign",
    employee,
    task: "Check dates",
    criteria: "Include date",
    reason: "Check",
  };
  scripts.push(
    plan,
    "bad",
    { action: "revise", reason: "Missing date" },
    "Friday",
    {
      ...plan,
      action: "handoff",
      employee: "Ada",
      task: "Verify date sources",
    },
    "Verified Friday",
    { action: "finish", reason: "Friday confirmed" },
  );
  b.start("studio", {
    ...goal(),
    employee: "",
    followUp: "Verify date sources",
  });
  for (let i = 0; i < 7; i++)
    await new Supervisor(c).advance("studio", b.list("studio")[0]);
  const [p] = b.list("studio");
  assert.equal(p.state, "Ready");
  assert.equal(p.tickets[1].dependsOn, p.tickets[0].id);
  assert.equal(p.summary, "Friday confirmed");
  assert.equal(p.used, 7);
  b.change("studio", {
    id: p.id,
    revision: p.revision,
    digest: reviewDigest("studio", p),
    op: "accept",
  });
  assert.equal(b.list("studio")[0].state, "Complete");
});
import { Notebook } from "../../../server/knowledge/notebook.ts";
test("memory is opt in and bounded by employee, project and company", () => {
  const b = new Supervisor(new Conversations(new Runner(new Lab(":memory:"))));
  const notes = new Notebook(b.c);
  b.start("studio", goal());
  const [p] = b.list("studio");
  for (let i = 0; i < 6; i++)
    notes.edit("studio", {
      scope: "person",
      target: p.actor,
      text: "Plan example " + i,
    });
  assert.deepEqual(b.context("studio", p).references, []);
  assert.equal(
    b.context("studio", { ...p, recall: true }).references.length,
    3,
  );
  assert.deepEqual(notes.recall("studio", p.manager, p.goal), []);
  assert.deepEqual(notes.all("cloud"), []);
  notes.edit("studio", {
    scope: "project",
    target: p.id,
    text: "Draft restricted",
  });
  assert.equal(notes.recall("studio", p.manager, p.goal, p.id).length, 1);
});
import { candidates, promote } from "../../../server/knowledge/lessons.ts";
test("a fabricated completion without an acceptance digest cannot save guidance", () => {
  const b = new Supervisor(new Conversations(new Runner(new Lab(":memory:"))));
  b.start("studio", goal());
  const [p] = b.list("studio"),
    notes = new Notebook(b.c);
  Object.assign(p.tickets[0], {
    original: "Monday",
    output: "Friday",
    correction: "Include Friday",
    accepted: true,
  });
  assert.deepEqual(candidates(p), []);
  p.state = "Complete";
  assert.equal(notes.all("studio").length, 0);
  assert.throws(()=>promote(b.c, "studio", p, {...candidates(p)[0],wording:"Check dates",proof:"0".repeat(64),confirm:true,previous:null}),/accepted/);
  assert.equal(notes.all("studio").length, 0);
});
import { Registry, catalog } from "../../../server/extensions/extensions.ts";
test("only confirmed employee checklists enter a project and removal takes effect", () => {
  const r = new Runner(new Lab(":memory:"));
  const b = new Supervisor(new Conversations(r));
  const reg = new Registry(r.db, r.team);
  const [app] = reg.apply("studio", {
    kind: "install",
    employee: "studio-researcher",
    spec: catalog[0],
  }).installed;
  b.start("studio", { ...goal(), goal: "Draft an intake plan", skills: true });
  const [p] = b.list("studio");
  assert.deepEqual(b.context("studio", p).checklists, [catalog[0].skill]);
  assert.deepEqual(
    b.context("studio", { ...p, actor: p.manager }).checklists,
    [],
  );
  reg.apply("studio", { kind: "remove", id: catalog[0].id, hash: app.hash });
  assert.deepEqual(b.context("studio", p).checklists, []);
});
import { OfficeService } from "../../../server/operations/officeService.ts";
test("service resumes a queued project after a budget pause and spends nothing on idle ticks", async () => {
  const r = new Runner(new Lab(":memory:"), async () => ({
    status: "ok",
    tokens: 3,
    text:
      ++calls === 1
        ? "Research"
        : JSON.stringify({ action: "finish", reason: "Checked" }),
  }));
  let calls = 0;
  const c = new Conversations(r);
  r.limits("studio", 0, 0);
  const a = new OfficeService(c);
  a.start("studio", goal());
  await a.resume();
  assert.equal(calls, 0);
  r.limits("studio", 3, 0);
  const b = new OfficeService(c);
  await Promise.all([b.resume(), b.resume()]);
  await b.resume();
  assert.equal(b.list("studio")[0].state, "Ready");
  assert.equal(calls, 2);
});
import { organize, chart } from "../../../server/team/organization.ts";
test("a department lead reviews before the manager and overdue work surfaces", async () => {
  const responses = [
    "draft",
    JSON.stringify({ action: "approve", reason: "Meets requirements" }),
    JSON.stringify({ action: "finish", reason: "Ready to read" }),
  ];
  const r = new Runner(new Lab(":memory:"), async () => ({
    status: "ok",
    text: responses.shift(),
    tokens: 1,
  }));
  const b = new OfficeService(new Conversations(r));
  const [s] = chart(b.c, "studio");
  organize(
    b.c,
    "studio",
    [
      { ...s, lead: "Taylor" },
      { ...s, name: "Taylor", department: "Custom" },
    ],
    true,
  );
  b.start("studio", { ...goal(), due: "2001-01-01" });
  const [before] = b.view("studio").projects;
  assert.equal(before.overdue, true);
  await b.resume();
  const p = b.list("studio")[0];
  assert.equal(p.state, "Ready");
  assert.equal(
    p.log.at(-2)?.person,
    b.c.people("studio").find((x) => x.name === "Taylor")?.id,
  );
  assert.equal(p.log.at(-1)?.person, "studio-manager");
});
test("uncertain execution after a crash cannot silently replay", async () => {
  let runs = 0;
  const r = new Runner(new Lab(":memory:"), async () => {
    runs++;
    return { status: "ok", text: "draft", tokens: 100 };
  });
  const b = new OfficeService(new Conversations(r));
  b.start("studio", goal());
  const [p] = b.list("studio");
  await b.c.infer("studio", p.actor, p.step, "test", {});
  const job = r.list("studio").jobs[0];
  r.db
    .prepare("UPDATE work SET body=? WHERE id=?")
    .run(JSON.stringify({ ...job, pid: undefined, state: "Running" }), job.id);
  const restarted = new OfficeService(new Conversations(r));
  await restarted.resume();
  assert.equal(restarted.list("studio")[0].state, "Needs input");
  assert.equal(runs, 1);
});
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unlinkSync } from "node:fs";
test("department lead receives the brief and returns reviewed work across restarts", async (t) => {
  const results = [
    {
      action: "delegate",
      employee: "Jo",
      task: "Break down launch work",
      criteria: "Include launch dates",
      reason: "Jo leads launches",
    },
    {
      action: "assign",
      employee: "Maya Chen",
      task: "List dates",
      criteria: "Include Friday",
      reason: "Specialist",
    },
    "Friday",
    { action: "approve", reason: "Date present" },
    { action: "finish", reason: "Reviewed launch dates" },
  ];
  const prompts: string[] = [];
  const file = join(tmpdir(), "companyos-flow-" + randomUUID() + ".sqlite");
  let paused = false;
  function reopen() {
    const runner = new Runner(
      new Lab(file),
      async (_e, prompt) => {
        prompts.push(prompt);
        const result = results.shift();
        paused = true;
        return {
          status: "ok",
          tokens: 3,
          text: typeof result === "string" ? result : JSON.stringify(result),
        };
      },
      6,
      200000,
    );
    return new OfficeService(new Conversations(runner), () => paused);
  }
  let b = reopen();
  t.after(() => {
    b.c.r.db.close();
    unlinkSync(file);
  });
  const [s] = chart(b.c, "studio");
  organize(
    b.c,
    "studio",
    [
      { ...s, lead: "Jo" },
      { ...s, name: "Jo" },
      { ...s, name: "Rae" },
    ],
    true,
  );
  b.start("studio", { ...goal(), employee: "" });
  for (let turn = 1; turn <= 5; turn++) {
    paused = false;
    await b.resume();
    assert.equal(prompts.length, turn);
    b.c.r.db.close();
    b = reopen();
    await b.resume();
    assert.equal(prompts.length, turn);
  }
  paused = false;
  await b.resume();
  assert.equal(prompts.length, 5);

  const p = b.list("studio")[0];
  const jo = b.c.people("studio").find((x) => x.name === "Jo")!.id;
  assert.deepEqual(
    p.receipts?.map((r) => r.actor),
    [p.manager, jo, "studio-researcher", jo, p.manager],
  );
  assert.match(prompts[1], /Break down launch work/);
  assert.match(prompts[1], /installed packs/);
  assert.match(prompts[3], /As department lead/);
  assert.match(prompts[4], /Separate task acceptance from business readiness/);
  assert.equal(p.state, "Ready");
  assert.deepEqual(
    b.eligible("studio", jo).map((e) => e.name),
    ["Maya Chen"],
  );
});
test("a proposed reorganization cannot overwrite a newer team", async () => {
  const b = new OfficeService(
    new Conversations(new Runner(new Lab(":memory:"))),
  );
  const base = chart(b.c, "studio");
  const seats = base.map((s) => ({ ...s, department: "Accounts" }));
  await b.act("studio", { kind: "structure", base, seats });
  await assert.rejects(
    b.act("studio", { kind: "structure", base, seats: base }),
    /changed/,
  );
  assert.deepEqual(chart(b.c, "studio"), seats);
});

test("department changes and replacement hires do not carry old private notes", () => {
  const r = new Runner(new Lab(":memory:"));
  const c = new Conversations(r);
  const notes = new Notebook(c);
  const [seat] = chart(c, "studio");
  const person = "studio-researcher";
  organize(c, "studio", [{ ...seat, department: "Design" }], true);
  notes.edit("studio", {
    scope: "department",
    target: "Design",
    text: "Preferences · Use blue",
  });
  notes.edit("studio", {
    scope: "person",
    target: person,
    text: "Preferences · Prefer early calls",
  });
  assert.equal(notes.recall("studio", person, "preferences").length, 2);
  organize(c, "studio", [{ ...seat, department: "Research" }], true);
  assert.deepEqual(
    notes.recall("studio", person, "preferences").map((x) => x.text),
    ["Preferences · Prefer early calls"],
  );
  r.team.apply("studio", { kind: "retire", employee: person });
  organize(c, "studio", [{ ...seat, department: "Research" }], true);
  const replacement = c.people("studio").find((x) => x.name === seat.name)!;
  assert.notEqual(replacement.id, person);
  assert.deepEqual(notes.recall("studio", replacement.id, "preferences"), []);
});

test("three drafts survive, and internal acceptance is bound to the reviewed version", async () => {
  const results = [
    "Monday",
    JSON.stringify({ action: "revise", reason: "Check date" }),
    "Tuesday",
    JSON.stringify({ action: "revise", reason: "Confirm day" }),
    "Friday",
    JSON.stringify({ action: "finish", reason: "Friday checked" }),
  ];
  const r = new Runner(
    new Lab(":memory:"),
    async () => ({ status: "ok", text: results.shift(), tokens: 5 }),
    9,
    300000,
  );
  const b = new OfficeService(new Conversations(r));
  b.start("studio", goal());
  await b.resume();
  const held = b.view("studio").projects[0];
  assert.equal(held.state, "Needs input");
  assert.equal(held.used, 4);
  assert.equal(held.tickets[0].output, "Tuesday");
  b.change("studio", {
    id: held.id,
    revision: held.revision,
    op: "revise",
    ticket: held.tickets[0].id,
    digest: held.reviewPause?.digest,
    text: "Confirm Friday in the final draft",
  });
  await b.resume();
  const p = b.view("studio").projects[0];
  assert.equal(p.state, "Ready");
  const drafts = p.log.filter((x) => x.kind === "draft");
  assert.deepEqual(
    drafts.map((x) => x.text),
    ["Monday", "Tuesday", "Friday"],
  );
  assert.equal(new Set(drafts.map((x) => x.digest)).size, 3);
  for (const draft of drafts)
    assert(
      p.receipts?.some(
        (x) => x.event === draft.event && x.actor === draft.person,
      ),
    );
  const accept = {
    id: p.id,
    revision: p.revision,
    op: "accept",
    digest: p.reviewDigest,
  };
  assert(p.reviewDigest);
  assert.deepEqual(
    p.comparisons[0].versions.map((v) => v.findings.length),
    [1, 1, 1],
  );
  for (const change of [
    (q: typeof p) => {
      q.log.at(-1)!.mark!.proof = "altered";
    },
    (q: typeof p) => {
      q.log.at(-1)!.mark = undefined;
    },
    (q: typeof p) => {
      q.log.at(-1)!.person = "other";
    },
    (q: typeof p) => {
      q.log.at(-1)!.text += " changed";
    },
    (q: typeof p) => {
      q.tickets[0].criteria += " new";
    },
    (q: typeof p) => {
      q.attachment = "new source";
    },
    (q: typeof p) => {
      q.log.push({ ...drafts[2] });
    },
    (q: typeof p) => {
      q.log.filter((e) => e.kind === "draft").at(-1)!.at++;
    },
  ]) {
    const q = structuredClone(p);
    change(q);
    assert.equal(b.firstInvalid("studio", q), 0);
    assert.equal(b.currentReview("studio", q), undefined);
  }
  assert.throws(() =>
    b.change("studio", { ...accept, digest: "0".repeat(64) }),
  );
  assert.equal(reviewDigest("studio", { ...p, tickets: [] }), undefined);
  assert.notEqual(reviewDigest("cloud", p), p.reviewDigest);
  assert.notEqual(
    reviewDigest("studio", {
      ...p,
      tickets: p.tickets.map((t) => ({ ...t, output: "altered" })),
    }),
    p.reviewDigest,
  );
  b.change("studio", {
    ...accept,
    op: "comment",
    text: "Please check once more",
  });
  assert.throws(() => b.change("studio", accept));
  const next = b.view("studio").projects[0];
  assert.throws(() =>
    b.change("studio", { ...accept, revision: next.revision }),
  );
  b.change("studio", {
    ...accept,
    revision: next.revision,
    digest: next.reviewDigest,
  });
  const completed = b.list("studio")[0];
  assert.equal(completed.approval?.digest, next.reviewDigest);
  assert.equal(completed.approval?.revision, next.revision);
  assert.equal(completed.state, "Complete");
});

test("a reassignment preserves the old draft without turning it into review feedback", async () => {
  const r = new Runner(new Lab(":memory:"), async () => ({
    status: "ok",
    text: "Private first draft",
    tokens: 5,
  }));
  const c = new Conversations(r);
  const b = new OfficeService(c);
  const employee = r.team
    .apply("studio", { kind: "ownerHire", name: "Other", role: "Researcher" })
    .employees.at(-1)!;
  b.start("studio", goal());
  await b.advance("studio", b.list("studio")[0]);
  const [first] = b.list("studio");
  assert.equal(b.context("studio", first).latestReview, undefined);
  b.change("studio", {
    op: "delegate",
    id: first.id,
    revision: first.revision,
    text: "Rewrite",
    employee: employee.id,
  });
  const [next] = b.list("studio");
  assert.equal(next.actor, employee.id);
  assert(
    !JSON.stringify(b.context("studio", next)).includes("Private first draft"),
  );
  assert.equal(
    next.log.find((x) => x.kind === "draft")?.actorName,
    "Maya Chen",
  );
  assert.throws(() => b.decide("studio", next, "   "));
  assert.equal(next.log.filter((x) => x.kind === "draft").length, 1);
});

test("review context follows the current draft, current task and assigned planner", () => {
  const c = new Conversations(new Runner(new Lab(":memory:")));
  const b = new Supervisor(c);
  b.start("studio", goal());
  const [p] = b.list("studio");
  const ticket = p.tickets[0];
  p.log.push(
    { person: "Owner", text: "legacy assignment", at: 1 },
    {
      person: "Owner",
      kind: "revise",
      ticket: "older-task",
      text: "past task",
      at: 2,
      revision: 1,
    },
  );
  b.decide("studio", p, "First version");
  b.save("studio", p);
  b.log(p, "other-lead", "first approval", "review");
  assert.equal(b.context("studio", p).latestReview, "first approval");
  b.decide(
    "studio",
    p,
    JSON.stringify({ action: "revise", reason: "replace detail" }),
  );
  b.save("studio", p);
  assert.equal(b.context("studio", p).latestReview, undefined);
  assert.equal(b.context("studio", p).current?.feedback, "replace detail");
  b.decide("studio", p, "New version");
  b.save("studio", p);
  const next = b.context("studio", p);
  assert.equal(next.latestReview, undefined);
  assert.equal(next.current?.feedback, undefined);
  assert.deepEqual(next.messages, []);
  p.briefing = [
    {
      from: p.manager,
      to: ticket.employee,
      task: "Lead task",
      criteria: "Dates",
    },
  ];
  p.state = "Planning";
  assert.equal(b.context("studio", p).latestBrief, undefined);
});

test("review expiry survives comments, then a revision earns a fresh owner window", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const responses = [
    "first",
    JSON.stringify({ action: "finish", reason: "Verified" }),
    "second",
    JSON.stringify({ action: "finish", reason: "Verified again" }),
  ];
  const r = new Runner(
    new Lab(":memory:"),
    async () => ({ status: "ok", text: responses.shift(), tokens: 1 }),
    8,
  );
  const b = new OfficeService(new Conversations(r));
  b.start("studio", goal());
  await b.resume();
  const p = b.view("studio").projects[0];
  assert.ok(p.reviewDigest);
  const accept = {
    op: "accept",
    revision: p.revision,
    id: p.id,
    digest: p.reviewDigest,
  };
  t.mock.timers.tick(86400000);
  assert.throws(() => b.change("studio", accept));
  b.change("studio", { ...accept, op: "comment", text: "Checking" });
  const stale = b.view("studio").projects[0];
  assert.equal(stale.reviewDigest, undefined);
  b.change("studio", {
    ...accept,
    op: "revise",
    revision: stale.revision,
    text: "Verify again",
  });
  await b.resume();
  const fresh = b.view("studio").projects[0];
  assert.ok(fresh.reviewDigest);
  assert.notEqual(fresh.reviewDigest, p.reviewDigest);
  b.change("studio", {
    ...accept,
    revision: fresh.revision,
    digest: fresh.reviewDigest,
  });
});
test("reviewer can verify a direct report without drafting privileges and retirement invalidates acceptance", async () => {
  const responses = [
    "draft",
    JSON.stringify({ action: "approve", reason: "Independent check" }),
    JSON.stringify({ action: "finish", reason: "Ready" }),
  ];
  const r = new Runner(new Lab(":memory:"), async () => ({
    status: "ok",
    text: responses.shift(),
    tokens: 1,
  }));
  const b = new OfficeService(new Conversations(r));
  const reviewer = r.team
    .apply("studio", { kind: "ownerHire", role: "Reviewer", name: "Rae" })
    .employees.at(-1)!;
  const [author, lead] = chart(b.c, "studio");
  organize(b.c, "studio", [{ ...author, lead: "Rae" }, lead], true);
  assert.equal(r.team.authorized("studio", reviewer.id), false);
  b.start("studio", goal());
  await b.resume();
  const p = b.view("studio").projects[0];
  assert.deepEqual(p.tickets[0].reviewers, [reviewer.id, p.manager]);
  const reversed = structuredClone(p);
  const [first, second] = p.comparisons[0].versions[0].findings;
  assert.deepEqual(p.comparisons[0].issues, {});
  [reversed.log[first], reversed.log[second]] = [
    reversed.log[second],
    reversed.log[first],
  ];
  assert.equal(b.currentReview("studio", reversed), undefined);
  assert.ok(p.reviewDigest);
  r.team.apply("studio", { kind: "retire", employee: reviewer.id });
  assert.equal(chart(b.c, "studio")[0].lead, "Office manager");
  assert.equal(b.view("studio").projects[0].reviewDigest, undefined);
  assert.throws(() =>
    b.change("studio", {
      id: p.id,
      revision: p.revision,
      digest: p.reviewDigest,
      op: "accept",
    }),
  );
});
test("retired actor blocks before inference", async () => {
  let calls = 0;
  const r = new Runner(new Lab(":memory:"), async () => {
    calls++;
    return { status: "error" };
  });
  const b = new OfficeService(new Conversations(r));
  b.start("studio", goal());
  r.team.apply("studio", { kind: "retire", employee: "studio-researcher" });
  await b.resume();
  assert.equal(calls, 0);
  assert.equal(b.list("studio")[0].state, "Needs input");
});

test("retiring the first reviewer reopens the affected task and all dependent drafts in order", async () => {
  const finish = JSON.stringify({ action: "finish", reason: "Checked" });
  const responses = [
    "first draft",
    JSON.stringify({ action: "approve", reason: "Verified" }),
    JSON.stringify({
      action: "handoff",
      employee: "Kai",
      task: "Proofread",
      criteria: "Confirm sources",
      reason: "Check this",
    }),
    "dependent draft",
    finish,
    "corrected first",
    finish,
    "corrected second",
    finish,
  ];
  const r = new Runner(
    new Lab(":memory:"),
    async () => ({ status: "ok", text: responses.shift(), tokens: 2 }),
    12,
    300000,
  );
  const c = new Conversations(r);
  const b = new OfficeService(c);
  const reviewer = r.team
    .apply("studio", { kind: "ownerHire", role: "Reviewer", name: "Rae" })
    .employees.at(-1)!;
  r.team.apply("studio", {
    kind: "ownerHire",
    role: "Researcher",
    name: "Kai",
  });
  const [author, lead, second] = chart(c, "studio");
  organize(c, "studio", [{ ...author, lead: "Rae" }, lead, second], true);
  b.start("studio", { ...goal(), limit: 12, followUp: "Proofread" });
  await b.resume();
  const p = b.view("studio").projects[0];
  assert.ok(p.reviewDigest);
  assert.equal(p.tickets.length, 2);
  r.team.apply("studio", { kind: "retire", employee: reviewer.id });
  const stale = b.view("studio").projects[0];
  assert.equal(stale.reviewDigest, undefined);
  assert.equal(stale.revisionStart, 0);
  const revise = {
    op: "revise",
    text: "Use current evidence",
    id: p.id,
    revision: p.revision,
  };
  assert.throws(() =>
    b.change("studio", { ...revise, ticket: p.tickets[1].id }),
  );
  b.change("studio", { ...revise, ticket: p.tickets[0].id });
  const restarted = new OfficeService(c);
  await restarted.resume();
  const fresh = restarted.view("studio").projects[0];
  assert.deepEqual(
    fresh.tickets.map((x) => x.output),
    ["corrected first", "corrected second"],
  );
  assert.deepEqual(
    fresh.tickets.map((x) => x.id),
    p.tickets.map((x) => x.id),
  );
  assert.equal(fresh.log.filter((x) => x.kind === "draft").length, 4);
  assert.ok(fresh.reviewDigest);
  restarted.change("studio", {
    id: p.id,
    revision: fresh.revision,
    digest: fresh.reviewDigest,
    op: "accept",
  });
  assert.equal(restarted.list("studio")[0].state, "Complete");
});

test("repeat handoff and insufficient follow-up budget stop without mutating draft or charging another run", async () => {
  for (const mode of ["repeat", "revision", "dependency", "handoff"]) {
    const r = new Runner(new Lab(":memory:"), async () => {
      throw Error("Unexpected inference");
    });
    const b = new Supervisor(new Conversations(r));
    r.team.apply("studio", {
      kind: "ownerHire",
      name: "Ada",
      role: "Researcher",
    });
    b.start("studio", goal());
    const p = b.list("studio")[0];
    b.decide("studio", p, "Saved draft");
    const t = p.tickets[0];
    p.used = mode === "repeat" ? 3 : p.limit - 1;
    if (mode === "dependency") p.queuedRevisions = [{ ...t, id: "next" }];
    const before = JSON.stringify(p.tickets);
    b.decide(
      "studio",
      p,
      JSON.stringify({
        action:
          mode === "revision"
            ? "revise"
            : mode === "dependency"
              ? "finish"
              : "handoff",
        employee:
          mode === "repeat"
            ? b.c.people("studio").find((x) => x.id === t.employee)!.name
            : "Ada",
        reason: "Review",
        task: "Rephrase the same task",
        criteria: "Check",
      }),
    );
    assert.equal(p.state, "Needs input");
    assert.match(
      p.reason!,
      mode === "repeat" ? /repeat assignment/ : /two more runs/,
    );
    assert.equal(JSON.stringify(p.tickets), before);
    if (mode === "dependency") assert.equal(p.queuedRevisions?.length, 1);
    const count = p.log.length;
    await b.advance("studio", p);
    assert.equal(p.log.length, count);
  }
});

import { rosterLookup } from "../../../src/team/specialties.ts";
test("manager recommendation requests stay local, even after a restart", async () => {
  let calls = 0;
  const r = new Runner(new Lab(":memory:"), async () => {
    calls++;
    return { status: "error" };
  });
  const c = new Conversations(r);
  const q = "find best person to research about this website example.invalid";
  for (const work of [
    "Research example.invalid",
    "Find the best person to research and then assign it",
    "Who can research? Start now.",
  ])
    assert.equal(rosterLookup(work), undefined);
  await c.ask("studio", "studio-manager", q, randomUUID());
  assert.match(
    c.history("studio", "studio-manager")[0].reply!,
    /No work has started/,
  );
  const b = new OfficeService(c);
  b.start("studio", { ...goal(), employee: "", goal: q });
  const restarted = new OfficeService(c);
  await restarted.resume();
  const [p] = restarted.list("studio");
  assert.equal(p.state, "Needs input");
  assert.equal(p.used, 0);
  assert.equal(p.tickets.length, 0);
  assert.equal(calls, 0);
  restarted.change("studio", {
    op: "continue",
    id: p.id,
    revision: p.revision,
    text: "Start a report now.",
  });
  assert.equal(restarted.list("studio")[0].state, "Planning");
});

test("three steps stay one task and review cannot silently split the result", () => {
  const lab = new Lab(":memory:");
  try {
    const r = new Runner(lab);
    r.team.apply("studio", {
      kind: "ownerHire",
      name: "Ada",
      role: "Researcher",
    });
    const b = new Supervisor(new Conversations(r));
    const g = {
      ...goal(),
      employee: "",
      goal: "Check dates, compare sources and draft a timeline",
    };
    assert.throws(
      () => b.start("studio", { ...g, followUp: g.goal.toUpperCase() + "!" }),
      /separate/,
    );
    for (const followUp of [
      undefined,
      "Source list",
      "TIMELINE!",
      "Timeline",
    ]) {
      const id = randomUUID();
      b.start("studio", { ...g, id, followUp });
      const p = b.list("studio").find((x) => x.id === id)!;
      b.decide(
        "studio",
        p,
        JSON.stringify({
          action: "assign",
          employee: b.c
            .people("studio")
            .find((x) => x.id === "studio-researcher")!.name,
          task: "Timeline",
          criteria: "Check dates and compare sources",
          reason: "One report",
        }),
      );
      b.decide("studio", p, "Dated timeline with citations");
      const before = JSON.stringify(p.tickets);
      if (followUp === "Timeline") {
        b.decide(
          "studio",
          p,
          JSON.stringify({ action: "finish", reason: "All steps covered" }),
        );
        assert.equal(p.state, "Ready");
      } else {
        b.decide(
          "studio",
          p,
          JSON.stringify({
            action: "handoff",
            employee: "Ada",
            task: followUp === "TIMELINE!" ? "timeline." : "Another report",
            criteria: "Include dates",
            reason: "Next",
          }),
        );
        assert.equal(p.state, "Needs input");
        assert.match(p.reason!, /No separate assignment/);
        assert.equal(JSON.stringify(p.tickets), before);
      }
      assert.equal(p.tickets.length, 1);
    }
  } finally {
    lab.db.close();
  }
});

test("a follow-up needs another specialist and never authorizes a third assignment", () => {
  const lab = new Lab(":memory:");
  try {
    const r = new Runner(lab);
    const b = new Supervisor(new Conversations(r));
    const input = { ...goal(), followUp: "Source list" };
    assert.throws(() => b.start("studio", input), /second specialist/);
    r.team.apply("studio", {
      kind: "ownerHire",
      name: "Ada",
      role: "Researcher",
    });
    b.start("studio", input);
    const [p] = b.list("studio");
    const hand = (employee: string) =>
      JSON.stringify({
        action: "handoff",
        task: "SOURCE LIST!",
        criteria: "References",
        employee,
        reason: "Next",
      });
    b.decide("studio", p, "Draft");
    b.decide("studio", p, hand("Ada"));
    assert.equal(p.tickets[1].task, input.followUp);
    b.decide("studio", p, "References");
    b.decide(
      "studio",
      p,
      hand(b.c.people("studio").find((e) => e.id === input.employee)!.name),
    );
    assert.equal(p.state, "Needs input");
    assert.equal(p.tickets.length, 2);
    assert.equal(p.tickets[1].accepted, undefined);
  } finally {
    lab.db.close();
  }
});

test("a planning brief cannot be claimed by a second lead or survive a move across supervisors", async () => {
  const calls: string[] = [];
  const lab = new Lab(":memory:");
  const create = () =>
    new OfficeService(
      new Conversations(
        new Runner(lab, async (_, text) => {
          calls.push(text);
          return { status: "ok", text: "Unexpected", tokens: 1 };
        }),
      ),
    );
  let b = create();
  const [s] = chart(b.c, "studio");
  const roster = [
    { ...s, lead: "Jo" },
    { ...s, name: "Jo" },
    { ...s, name: "Rae" },
  ];
  organize(b.c, "studio", roster, true);
  b.start("studio", { ...goal(), employee: "" });
  const [p] = b.list("studio");
  b.decide(
    "studio",
    p,
    JSON.stringify({
      action: "delegate",
      employee: "Jo",
      task: "Plan the launch",
      criteria: "Dates",
      reason: "Jo leads launches",
    }),
  );
  b.save("studio", p);
  const choice = { employee: s.name, task: "List dates", criteria: "Friday" };
  const rae = b.c.people("studio").find((e) => e.name === "Rae")!.id;
  assert.throws(() =>
    b.assign("studio", p, { ...choice, employee: "studio-researcher" }, rae),
  );
  assert.throws(() =>
    b.assign("studio", p, { ...choice, employee: rae }, p.actor),
  );
  assert.equal(p.tickets.length, 0);
  organize(
    b.c,
    "studio",
    [roster[0], { ...roster[1], lead: "Rae" }, roster[2]],
    true,
  );
  b = create();
  await b.resume();
  const [paused] = b.list("studio");
  assert.equal(paused.state, "Needs input");
  assert.equal(paused.actor, paused.manager);
  assert.equal(paused.tickets.length, 0);
  assert.match(paused.reason!, /Reporting lines changed/);
  assert.equal(paused.used, 0);
  assert.deepEqual(calls, []);
  lab.db.close();
});

test("old active tasks with no saved review order wait for the owner", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const b = new OfficeService(
    new Conversations(
      new Runner(lab, async () => {
        calls++;
        return { status: "ok", tokens: 1, text: "Unexpected" };
      }),
    ),
  );
  b.start("studio", goal());
  const [p] = b.list("studio");
  delete p.tickets[0].reviewRoute;
  b.save("studio", p);
  await b.resume();
  const [held] = b.list("studio");
  assert.equal(held.handoffRequired, true);
  assert.match(held.reason!, /no saved review order/);
  assert.equal(calls, 0);
  lab.db.close();
});

test("moving a writer mid-run keeps the receipt, withholds the result and requires explicit reassignment", async () => {
  const lab = new Lab(":memory:");
  let move = () => {};
  const b = new OfficeService(
    new Conversations(
      new Runner(lab, async () => {
        move();
        return { status: "ok", text: "Stale result", tokens: 7 };
      }),
    ),
  );
  const [s] = chart(b.c, "studio");
  const roster = [
    { ...s, lead: "Jo" },
    { ...s, name: "Jo" },
    { ...s, name: "Rae" },
  ];
  organize(b.c, "studio", roster, true);
  b.start("studio", goal());
  move = () =>
    organize(
      b.c,
      "studio",
      [{ ...s, lead: "Rae" }, roster[1], roster[2]],
      true,
    );
  await b.resume();
  const [p] = b.list("studio");
  assert.equal(p.handoffRequired, true);
  assert.equal(p.state, "Needs input");
  assert.equal(p.tickets[0].output, undefined);
  assert.equal(p.used, 1);
  assert.equal(p.receipts?.length, 1);
  const input = { id: p.id, revision: p.revision, text: "Review with Rae" };
  assert.throws(() => b.change("studio", { ...input, op: "continue" }));
  b.change("studio", { ...input, op: "revise", employee: "studio-researcher" });
  const [next] = b.list("studio");
  assert.equal(next.state, "Assigned");
  assert.equal(next.tickets[0].firstWriter, "studio-researcher");
  assert.equal(
    next.tickets[0].reviewRoute?.[0],
    b.c.people("studio").find((e) => e.name === "Rae")!.id,
  );
  lab.db.close();
});

test("review cannot cross a supervisor change while the reviewer is working", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const b = new OfficeService(
    new Conversations(
      new Runner(lab, async () => {
        if (++calls === 1)
          return { status: "ok", text: "First draft", tokens: 1 };
        const [s] = chart(b.c, "studio");
        organize(
          b.c,
          "studio",
          [
            { ...s, lead: "Jo" },
            { ...s, name: "Jo" },
          ],
          true,
        );
        return {
          status: "ok",
          tokens: 1,
          text: JSON.stringify({ action: "finish", reason: "Stale" }),
        };
      }),
    ),
  );
  b.start("studio", goal());
  await b.resume();
  const [p] = b.list("studio");
  assert.equal(p.state, "Needs input");
  assert.equal(p.handoffRequired, true);
  assert.equal(p.used, 2);
  assert.equal(p.tickets[0].output, "First draft");
  assert.equal(p.summary, undefined);
  assert.equal(b.currentReview("studio", p), undefined);
  lab.db.close();
});

test("Gmail delivery receipts stay with the assigned ticket and manager", () => {
  const b = new Supervisor(new Conversations(new Runner(new Lab(":memory:"))));
  b.start("studio", goal());
  const [p] = b.list("studio");
  const receipt = "Gmail accepted two distinct self-test messages in one thread. Reference 0123abcd";
  b.log(p, p.actor, receipt, "settings");
  assert.equal(b.context("studio", p).gmailTestReceipt, undefined);
  b.log(p, p.manager, receipt, "settings");
  assert.equal(b.context("studio", p).gmailTestReceipt, receipt);
  p.log.at(-1)!.ticket = randomUUID();
  assert.equal(b.context("studio", p).gmailTestReceipt, undefined);
});

test("a saved rewrite keeps the newer owner correction visible during review", () => {
  const b = new Supervisor(new Conversations(new Runner(new Lab(":memory:"))));
  b.start("studio", goal());
  const [p] = b.list("studio");
  const ticket = p.tickets[0].id;
  b.log(p, "Owner", "Under 100 words", "continue", ticket);
  b.save("studio", p);
  b.log(p, "Owner", "Remove the word limit", "revise", ticket);
  b.save("studio", p);
  b.decide("studio", p, "Revised checklist with supporting facts");
  b.save("studio", p);
  const [saved] = b.list("studio");
  assert.equal(saved.state, "Review");
  assert.deepEqual(b.context("studio", saved).messages.map(m => m.text),
    ["Under 100 words", "Remove the word limit"]);
});

test("suggested working leads keep domain packs and fill spare review slots", async t => {
  const desk = new OfficeService(new Conversations(new Runner(new Lab(":memory:"))));
  t.after(() => desk.c.r.db.close());
  const [writer] = chart(desk.c, "studio");
  const lead = {
    ...writer, name: "Jo", specialty: "Engineering",
    hire: { remit: "Own product quality", voice: "Precise", deliverable: "Review findings", packs: ["Design"] }
  };
  desk.c.infer = async () => ({
    output: JSON.stringify([{ ...writer, lead: "Jo" }, lead]),
  }) as Awaited<ReturnType<Conversations["infer"]>>;
  const propose = () => desk.c.suggest("studio", "Add a product lead", randomUUID());
  const first = await propose();
  lead.hire.packs = ["Writing", "Design", "Sales"];
  const full = (await propose()).find(x => x.name === "Jo");
  assert.deepEqual(full, lead);
  assert.deepEqual(chart(desk.c, "studio"), [writer]);
  organize(desk.c, "studio", first, true);
  desk.start("studio", { ...goal(), employee: "" });
  const p = desk.list("studio")[0];
  const context = desk.context("studio", p);
  assert.deepEqual(context.employees.find(e => e.name === "Jo")?.packs, ["Design", "Management", "Review"]);
  assert.deepEqual(desk.reviewRoute("studio", "studio-researcher", p.manager),
    [desk.c.people("studio").find(e => e.name === "Jo")!.id, p.manager]);
});
