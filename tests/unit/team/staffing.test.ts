import { reviewDigest } from "../../../server/projects/projects.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { Supervisor } from "../../../server/team/supervisor.ts";
import { organize, chart } from "../../../server/team/organization.ts";
import { saveProfile } from "../../../server/workspace/identity.ts";
import { recommendation, staffing } from "../../../server/team/staffing.ts";
const question =
  "find best person to research about this website example.invalid";
function setup() {
  const responses: unknown[] = [];
  const r = new Runner(
    new Lab(":memory:"),
    async () => ({
      status: "ok",
      tokens: 5,
      text: JSON.stringify(responses.shift()),
    }),
    100,
    3000000,
  );
  const c = new Conversations(r);
  const s = new Supervisor(c);
  const lead = c.people("studio")[0].name;
  const first = c.people("studio")[1].name;
  organize(
    c,
    "studio",
    [first, "Rio"].map((name) => ({
      name,
      specialty: "Research",
      department: "Lab",
      lead,
    })),
    true,
  );
  const people = c.people("studio");
  const [, a, b] = people;
  const answer = () =>
    recommendation(r, "studio", question, c.people("studio"))!;
  const rank = () => staffing(r, "studio", question, c.people("studio"))!;
  async function work(
    employee: string,
    state: string,
    revision = false,
    office = "studio",
    attributed = true,
    task = "Research website",
  ) {
    const id = randomUUID();
    if (state === "Complete" && office === "studio" && attributed) {
      s.start("studio", {
        id,
        goal: task,
        employee,
        limit: 6,
        due: "",
        recall: false,
      });
      if (revision)
        responses.push("Initial version", {
          action: "revise",
          reason: "Add details",
        });
      responses.push("confidential output", {
        action: "finish",
        reason: "Checked",
      });
      const latest = () => s.list("studio").find((p) => p.id === id)!;
      for (let i = 0; i < (revision ? 4 : 2); i++)
        await s.advance("studio", latest());
      const p = latest();
      assert.equal(p.state, "Ready", p.reason);
      s.change("studio", {
        id,
        revision: p.revision,
        op: "accept",
        digest: reviewDigest("studio", p),
      });
      return;
    }
    const draft = {
      ticket: id,
      kind: "draft",
      person: employee,
      text: "confidential output",
    };
    const body = {
      id,
      state,
      actor: employee,
      approval: { scope: "internal", at: Date.now() },
      tickets: [{ employee, id, task, accepted: true, output: draft.text }],
      log: !attributed ? [] : revision ? [draft, draft] : [draft],
    };
    r.db
      .prepare("INSERT INTO projects VALUES(?,?,0,?)")
      .run(office, id, JSON.stringify(body));
  }
  return { r, s, a, b, answer, rank, work };
}
test("similar owner-approved drafts count once, sparse data falls back to active tasks, unrelated drafts stay private", async () => {
  const { r, a, b, answer, rank, work, s } = setup();
  assert.match(answer(), /Equally matched/);
  await work(a.id, "Assigned");
  await work(a.id, "Complete", false, "cloud");
  await work(a.id, "Complete", false, "studio", false);
  await work(a.id, "Complete", false, "studio", true, "Research prices");
  await work(b.id, "Canceled");
  assert.equal(rank().workers[0].accepted, 0);
  assert.deepEqual(rank().best, [b.name]);
  for (let n = 0; n < 2; n++) {
    await work(a.id, "Complete");
    await work(b.id, "Complete", true);
  }
  assert.equal(rank().compare, false);
  assert.match(answer(), /Too little/);
  await work(a.id, "Complete");
  await work(b.id, "Complete", true);
  assert.deepEqual(rank().best, [a.name]);
  assert.match(answer(), /3 of 3/);
  for (let n = 0; n < 11; n++) await work(b.id, "Complete");
  assert.equal(rank().workers[1].accepted, 10);
  assert.deepEqual(rank().best, [b.name]);
  const before = r.usage().used;
  const id = randomUUID();
  s.start("studio", {
    goal: "Research website",
    id,
    employee: "",
    due: "",
    limit: 4,
    recall: false,
  });
  const plan = s.context("studio", s.list("studio")[0]);
  assert.deepEqual(plan.staffing?.best, [b.name]);
  assert.doesNotMatch(JSON.stringify(plan), /confidential output/);
  assert.equal(r.usage().used, before);
});
test("custom duties break ties, retirement removes candidates and explicit assignments win", () => {
  const { r, a, b, s, answer, rank } = setup();
  saveProfile(r, "studio", {
    person: b.id,
    version: 0,
    remit: "Research website accessibility",
    voice: "Brief and specific",
  });
  assert.deepEqual(rank().best, [b.name]);
  assert.match(answer(), /matching duties/);
  s.start("studio", {
    goal: question,
    employee: a.id,
    id: randomUUID(),
    due: "",
    limit: 3,
    recall: false,
  });
  assert.equal(s.list("studio")[0].actor, a.id);
  saveProfile(r, "studio", {
    person: b.id,
    version: 1,
    remit: "Never research websites.",
    voice: "Brief and specific",
  });
  assert.deepEqual(rank().best, [a.name]);
  r.team.apply("studio", { kind: "retire", employee: b.id });
  assert.deepEqual(rank().best, [a.name]);
  assert.equal(
    staffing(r, "studio", question, [{ ...a, specialty: "" }])!.workers.length,
    0,
  );
  assert.match(recommendation(r, "studio", question, [])!, /No active/);
});

const trafficQuestion = "Who should review traffic?";
test("traffic lookup prefers the domain over generic QA and preserves comparable evidence privately", async () => {
  const { r, s, a, b, work } = setup();
  const c = s.c;
  const seats = chart(c, "studio");
  seats[0].specialty = "QA";
  seats[1].specialty = "Web analytics";
  organize(c, "studio", seats, true);
  for (let i = 0; i < 5; i++)
    await work(a.id, "Complete", false, "studio", true, "Review copy");
  await work(b.id, "Complete", false, "studio", true, "Review organic traffic");
  await work(b.id, "Complete", false, "studio", true, "Review network traffic");
  await work(b.id, "Assigned");
  const id = randomUUID();
  const before = r.usage().used;
  await c.ask("studio", "studio-manager", trafficQuestion, id);
  const m = c.history("studio", "studio-manager")[0];
  assert.ok(m.local);
  assert.equal(m.ranking?.candidates.length, 1);
  const candidate = m.ranking!.candidates[0];
  assert.equal(candidate.id, b.id);
  assert.equal(candidate.active, 1);
  assert.equal(candidate.accepted, 1);
  assert.equal(candidate.verified, undefined);
  assert.doesNotMatch(JSON.stringify(m), /confidential output/);
  assert.equal(r.usage().used, before);
  assert.equal(s.list("studio").length, 8);
  assert.deepEqual(
    new Conversations(r).history("studio", "studio-manager")[0].ranking,
    m.ranking,
  );
  assert.equal(c.history("cloud", "cloud-manager").length, 0);
});

test("simulated approval cannot qualify a specialist, nor can negative or out-of-office duties", async (t) => {
  const { SkillWorkshop } = await import("../../../server/extensions/skillWorkshop.ts");
  const r = new Runner(
    new Lab(":memory:"),
    async () => ({ status: "ok", tokens: 5, text: "Verified count" }),
    10,
    300000,
  );
  const employee = "studio-researcher";
  const w = new SkillWorkshop(r, true);
  let p = await w.act("studio", {
    employee,
    op: "save",
    fields: {
      title: "Web analytics",
      purpose: "Review website traffic",
      steps: "Check the count of visits.",
      sample: "Site had ten visitors.",
      required: "Verified count",
      forbidden: "Missing",
    },
  });
  for (const op of ["test", "approve"])
    p = await w.act("studio", {
      employee,
      op,
      id: p.id,
      revision: p.revision,
      confirm: true,
    });
  assert.ok(p.installed && p.proof?.passed);
  const person = r.team.get("studio").employees.find((e) => e.id === employee)!;
  const rank = (specialty: string, id = person.id) =>
    staffing(r, "studio", trafficQuestion, [{ ...person, id, specialty }])!
      .workers;
  assert.equal(rank("Research").length, 0);
  assert.equal(rank("Do not review traffic").length, 0);
  assert.equal(rank("Review traffic lights").length, 0);
  assert.equal(rank("Web analytics", "cloud-researcher").length, 0);
  assert.equal(rank("Web analytics")[0].verified, undefined);
  assert.equal(
    rank("Web analytics. Do not review copy. No traffic cap.").length,
    1,
  );
  assert.equal(rank("Network support. Website traffic.").length, 1);
  // Synthetic transport and seal in this in-memory office only.
  const settings = {
    ...r.settings.get("studio", employee),
    model: "sample",
    effort: "medium",
  };
  t.mock.method(r.settings, "get", () => settings);
  r.db
    .exec(`UPDATE skill_approvals SET body=json_set(body,'$.proof.engine','codex','$.proof.model','sample','$.proof.effort','medium');
  UPDATE work SET body=json_set(body,'$.settings.model','sample','$.settings.effort','medium','$.attempts[0].engine','codex','$.attempts[0].path','codex-cli','$.attempts[0].delivery','codex-cli');`);
  assert.equal(rank("Research").length, 0);
  t.mock.method(r.workers, "integrity", () => "verified");
  assert.equal(rank("Research")[0]?.verified?.title, "Web analytics");
  assert.equal(
    staffing(r, "studio", trafficQuestion, [person], "project")!.workers[0]
      .verified,
    undefined,
  );
  settings.model = "changed";
  assert.equal(rank("Research").length, 0);
  settings.model = "sample";
  settings.effort = "high";
  assert.equal(rank("Research").length, 0);
  r.db.close();
});

test("a changed approval cannot influence specialist ranking", async () => {
  const { r, a, rank, work } = setup();
  await work(a.id, "Complete");
  assert.equal(rank().workers[0].accepted, 1);
  r.db.exec(
    "UPDATE projects SET body=json_set(body,'$.summary','Changed after acceptance')",
  );
  assert.equal(rank().workers[0].accepted, 0);
});

import { Director } from "../../../server/operations/director.ts";
import { commitments, capacityReply } from "../../../server/team/capacity.ts";
import { chatIntent } from "../../../src/conversation/chatIntent.ts";

test("capacity reads active commitments, ignores finished steps and never assigns", async () => {
  const { r, s, a, b, rank } = setup();
  const d = new Director(r);
  const mission = d.plan(
    "studio",
    "manager",
    "Review confidential project details",
  );
  d.enqueue(mission);
  const [first, last] = mission.grant.employees;
  assert.equal(mission.grant.employees.length, 2);
  assert.notEqual(first, last);
  assert.equal(commitments(r, "studio").get(first), 1);
  assert.equal(commitments(r, "cloud").size, 0);
  const update = r.db.prepare(
    "UPDATE missions SET body=? WHERE office='studio' AND id=?",
  );
  const pending = {
    ...mission,
    artifacts: [{ employee: first, event: "private" }],
    state: "Waiting for quota",
  };
  update.run(JSON.stringify(pending), mission.id);
  assert.deepEqual([...commitments(r, "studio")], [[last, 1]]);
  assert.deepEqual(rank().best, [first === a.id ? a.name : b.name]);
  const q = "Who has capacity?";
  assert.equal(chatIntent(q, true).local, true);
  assert.equal(chatIntent(q, false).local, false);
  assert.equal(
    chatIntent("Who has capacity and assign the report?", true).local,
    false,
  );
  const before = r.usage().used;
  await s.c.ask("studio", "studio-manager", q, randomUUID());
  const reply = s.c.history("studio", "studio-manager")[0];
  assert.ok(reply.local);
  assert.match(reply.reply!, /Lightest workloads/);
  assert.doesNotMatch(reply.reply!, /private|confidential/);
  assert.equal(r.usage().used, before);
  assert.equal(s.list("studio").length, 0);
  update.run(JSON.stringify({ ...pending, state: "Canceled" }), mission.id);
  assert.equal(commitments(r, "studio").size, 0);
  assert.match(
    capacityReply(
      Array.from({ length: 6 }, (_, i) => ({ active: 0, name: "Test" + i })),
      true,
    ),
    /paused[\s\S]*2 more people are tied/,
  );
});

test("a held supervisor excludes their reports from both comparisons", () => {
  const { r, s, a, b, rank } = setup();
  const seats = chart(s.c, "studio");
  seats[1].lead = a.name;
  organize(s.c, "studio", seats, true);
  r.holds.change("employee:" + JSON.stringify(["studio", a.id]), true, 0);
  assert.equal(rank().workers.length, 0);
  assert.ok(
    !recommendation(
      r,
      "studio",
      "Who’s available?",
      s.c.people("studio"),
    )!.includes(b.name),
  );
});

test("unfinished independent readers count in place of the writer", () => {
  const { r, a, b } = setup();
  const id = randomUUID();
  const body = {
    state: "Assigned",
    actor: a.id,
    reads: [{ employee: a.id, result: "done" }, { employee: b.id }],
  };
  r.db
    .prepare("INSERT INTO projects VALUES(?,?,0,?)")
    .run("studio", id, JSON.stringify(body));
  assert.deepEqual([...commitments(r, "studio")], [[b.id, 1]]);
  assert.equal(commitments(r, "studio", id).size, 0);
});
