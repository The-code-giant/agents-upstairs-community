import { test } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Heartbeats } from "../../../server/operations/heartbeats.ts";
test("opt-in heartbeat coalesces missed checks, respects holds and never invokes AI", () => {
  const lab = new Lab(":memory:"),
    r = new Runner(lab),
    h = new OfficeService(new Conversations(r)).checks;
  try {
    const person = "studio-researcher",
      a = { person, minutes: 60, revision: 0 },
      hour = 3600000;
    assert.equal(h.tick(0), 0);
    assert.throws(() => h.save("apps", a, 0));
    h.save("studio", a, 0);
    assert.throws(() => h.save("studio", a, 0));
    assert.equal(h.tick(hour - 1), 0);
    r.holds.change("*", true, 0);
    assert.equal(h.tick(hour), 0);
    r.holds.change("*", false, 1);
    assert.equal(new Heartbeats(r).tick(4 * hour), 1);
    assert.match(h.list("studio")[person].report, /3 missed/);
    assert.equal(h.tick(4 * hour), 0);
    assert.equal(h.tick(30 * hour), 1);
    assert.equal(h.list("studio")[person].minutes, 0);
    h.save("studio", { ...a, revision: 2, decision: "restart" }, 30 * hour);
    for (let i = 31; i < 55; i++) assert.equal(h.tick(i * hour), 1);
    assert.equal(r.list("studio").jobs.length, 0);
  } finally {
    lab.db.close();
  }
});
test("heartbeat counts current assignments and blocks across company and actor boundaries", () => {
  const lab = new Lab(":memory:"),
    r = new Runner(lab),
    checks = new OfficeService(new Conversations(r)).checks;
  try {
    const person = "studio-researcher",
      hour = 3600000;
    checks.save("studio", { person, minutes: 60, revision: 0 }, 0);
    const put = lab.db.prepare(
      "INSERT INTO projects(office,id,revision,body) VALUES(?,?,0,?)",
    );
    for (const [office, actor, state] of [
      ["studio", person, "Assigned"],
      ["studio", person, "Needs input"],
      ["studio", person, "Complete"],
      ["studio", person, "Canceled"],
      ["studio", "studio-manager", "Needs input"],
      ["apps", person, "Needs input"],
    ]) {
      put.run(office, actor + state, JSON.stringify({ actor, state }));
    }
    assert.equal(checks.tick(hour), 1);
    assert.equal(
      checks.list("studio")[person].report,
      "2 open · 1 waiting for input",
    );
    lab.db
      .prepare(
        "UPDATE staff_rosters SET body=json_set(body,'$.employees[1].active',json('false')) WHERE office=?",
      )
      .run("studio");
    assert.equal(checks.tick(2 * hour), 1);
    assert.equal(
      checks.list("studio")[person].report,
      "Employee inactive. Check disabled.",
    );
    assert.equal(checks.list("studio")[person].minutes, 0);
  } finally {
    lab.db.close();
  }
});

import { Director } from "../../../server/operations/director.ts";
import { commitments } from "../../../server/team/capacity.ts";
test("heartbeat, workload and report count pending reads and workflow steps without leaking titles", (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const r = new Runner(lab),
    d = new Director(r),
    service = new OfficeService(new Conversations(r));
  const o = "studio",
    person = "studio-researcher",
    hour = 3600000;
  const m = d.plan(
    o,
    "manager",
    "Private stock research",
    false,
    "manual",
    "",
    false,
  );
  d.enqueue(m);
  const steps = m.grant.employees.filter((id) => id === person).length;
  assert.ok(steps > 0);
  const put = lab.db.prepare("INSERT INTO projects VALUES(?,?,0,?)");
  for (const office of ["studio", "apps"]) {
    put.run(
      office,
      "reads",
      JSON.stringify({
        actor: "studio-manager",
        state: "Assigned",
        goal: "Private title",
        reads: [
          { employee: person, question: "Private request" },
          { employee: "other", result: "Private result" },
        ],
      }),
    );
  }
  const checks = service.checks;
  checks.save(o, { person, minutes: 60, revision: 0 }, 0);
  assert.equal(checks.tick(hour), 1);
  assert.equal(checks.tick(hour), 0);
  const line = checks.list(o)[person].report;
  assert.match(line, /^1 independent read · [1-9] pending workflow steps?$/);
  assert.equal(commitments(r, o).get(person), steps + 1);
  service.routines.act(o, {
    kind: "routine",
    op: "draft",
    person,
    revision: 0,
    rule: { zone: "UTC", days: [5], time: "16:00" },
  });
  service.routines.act(o, { kind: "routine", op: "once", person, revision: 1 });
  assert.equal(service.routines.list(o)[person].history[0].report, line);
  lab.db.exec(
    "UPDATE projects SET body=json_set(body,'$.reads[0].result','done');UPDATE missions SET body=json_set(body,'$.state','Canceled')",
  );
  assert.equal(checks.tick(hour * 2), 1);
  assert.equal(checks.list(o)[person].report, "No open assignments");
  assert.equal(r.list(o).jobs.length, 0);
});

import { serve } from "../../../server/http.ts";
import { ownerBrief } from "../../../server/operations/ownerBrief.ts";
test("a missed heartbeat can stay off or restart explicitly without replay, even after reopening", (t) => {
  const lab = new Lab(":memory:"),
    r = new Runner(lab),
    desk = new OfficeService(new Conversations(r)),
    h = desk.checks,
    db = lab.db;
  const host = serve(lab, "fixture");
  t.after(async () => {
    await host.drain();
    db.close();
  });
  const person = "studio-researcher",
    o = "studio",
    hour = 3600000;
  const set = (
    revision: number,
    minutes: number,
    at: number,
    decision?: string,
  ) => h.save(o, { person, revision, minutes, decision }, at * hour);
  set(0, 60, 0);
  assert.throws(() => set(1, 0, 1, "keep-off"), /No missed/);
  db.exec(
    "CREATE TEMP TRIGGER refuse BEFORE INSERT ON heartbeat_reviews BEGIN SELECT RAISE(ABORT,'injected'); END",
  );
  assert.throws(() => h.tick(25 * hour), /injected/);
  assert.equal(h.list(o)[person].minutes, 60);
  db.exec("DROP TRIGGER refuse");
  assert.equal(h.tick(25 * hour), 1);
  assert.equal(h.tick(26 * hour), 0);
  assert.equal(ownerBrief(desk, o).heartbeats, 1);
  assert.equal(ownerBrief(desk, "cloud").heartbeats, 0);
  assert.deepEqual(new Heartbeats(r).list(o)[person].review, {
    due: hour,
    minutes: 60,
    checked: 25 * hour,
    missed: 25,
  });
  assert.throws(() => set(2, 60, 26), /Review/);
  assert.throws(() => set(2, 60, 26, "keep-off"), /Review/);
  db.exec(
    "CREATE TEMP TRIGGER refuse BEFORE UPDATE OF revision ON employee_checks BEGIN SELECT RAISE(ABORT,'injected'); END",
  );
  assert.throws(() => set(2, 0, 26, "keep-off"), /injected/);
  assert.equal(h.list(o)[person].review?.missed, 25);
  db.exec("DROP TRIGGER refuse");
  set(2, 0, 26, "keep-off");
  assert.equal(ownerBrief(desk, o).heartbeats, 0);
  assert.equal(h.tick(80 * hour), 0);
  assert.throws(() => set(2, 60, 80, "restart"), /changed/);
  assert.deepEqual(h.list(o)[person].lastDecision, {
    at: 26 * hour,
    minutes: 0,
    missed: 25,
  });
  set(3, 60, 80);
  h.tick(110 * hour);
  set(5, 240, 112, "restart");
  assert.equal(h.tick(115 * hour), 0);
  assert.equal(h.tick(116 * hour), 1);
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) n FROM heartbeat_reviews WHERE decided IS NOT NULL",
      )
      .get()?.n,
    2,
  );
  assert.equal(r.list(o).jobs.length, 0);
});
test("earlier missed warnings retain unknown times and counts until review", (t) => {
  const lab = new Lab(":memory:"),
    r = new Runner(lab),
    h = new OfficeService(new Conversations(r)).checks;
  t.after(() => lab.db.close());
  const person = "studio-researcher";
  lab.db
    .prepare(
      "INSERT INTO employee_checks VALUES('studio',?,1,0,0,123,'Review before restarting')",
    )
    .run(person);
  assert.deepEqual(h.list("studio")[person].review, {
    checked: 123,
    minutes: null,
    missed: null,
    due: null,
  });
  h.save(
    "studio",
    { person, minutes: 0, revision: 1, decision: "keep-off" },
    124,
  );
  assert.equal(h.list("studio")[person].review, undefined);
  assert.equal(h.list("studio")[person].lastDecision?.missed, null);
});

test("manager rule stays inside the founder grant and yields to holds, stale reviews and fixed overrides", (t) => {
  const lab = new Lab(":memory:"),
    r = new Runner(lab),
    desk = new OfficeService(new Conversations(r)),
    h = desk.checks;
  t.after(() => lab.db.close());
  const o = "studio",
    person = "studio-researcher",
    manager = "studio-manager",
    hour = 3600000;
  const grant = {
    person,
    minutes: 60,
    revision: 0,
    delegate: { manager, confirm: true },
  };
  const state = () => h.list(o)[person];
  for (const changed of [
    { minutes: 15 },
    { person: manager },
    { delegate: { manager: "cloud-manager", confirm: true } },
    { delegate: { manager, confirm: false } },
  ])
    assert.throws(() => h.save(o, { ...grant, ...changed }, 0));
  assert.equal(state(), undefined);
  h.save(o, grant, 0);
  assert.equal(state().delegation?.manager, manager);
  assert.equal(h.list("cloud")[person], undefined);
  const pause = r.holds.employee(o, manager).scope;
  r.holds.change(pause, true, 0);
  assert.equal(h.tick(hour), 0);
  assert.equal(
    desk.view(o).dutyRows.find((row) => row.person === person)?.reason,
    "Manager paused",
  );
  r.holds.change(pause, false, 1);
  const reopened = new Heartbeats(r);
  assert.equal(reopened.tick(hour), 1);
  assert.equal(state().minutes, 240);
  assert.equal(state().due, 5 * hour);
  assert.equal(state().delegation?.previous, 60);
  assert.throws(() => h.save(o, { person, minutes: 0, revision: 1 }, hour));
  lab.db
    .prepare("INSERT INTO projects(office,id,revision,body) VALUES(?,?,0,?)")
    .run(
      o,
      "open",
      JSON.stringify({
        actor: person,
        state: "Needs input",
        goal: "NEVER_SHARE_TITLE",
      }),
    );
  assert.equal(h.tick(5 * hour - 1), 0);
  assert.equal(h.tick(6 * hour), 1);
  assert.equal(state().minutes, 60);
  assert.equal(state().due, 7 * hour);
  assert.doesNotMatch(state().report, /NEVER_SHARE_TITLE/);
  assert.equal(h.tick(6 * hour), 0);
  h.save(o, { person, minutes: 60, revision: state().revision }, 6 * hour);
  assert.equal(state().delegation, undefined);
  lab.db.exec("DELETE FROM projects");
  assert.equal(h.tick(7 * hour), 1);
  assert.equal(state().minutes, 60);
  h.save(o, { ...grant, revision: state().revision }, 7 * hour);
  assert.equal(h.tick(32 * hour), 1);
  assert.equal(state().review?.missed, 25);
  assert.equal(state().minutes, 0);
  assert.equal(state().delegation, undefined);
  assert.throws(() =>
    h.save(o, { ...grant, revision: state().revision }, 32 * hour),
  );
  h.save(
    o,
    { person, minutes: 0, decision: "keep-off", revision: state().revision },
    32 * hour,
  );
  assert.equal(h.tick(70 * hour), 0);
  assert.equal(r.list(o).jobs.length, 0);
});

test("a failed manager adjustment rolls back the entire tick", (t) => {
  const lab = new Lab(":memory:"),
    r = new Runner(lab),
    h = new OfficeService(new Conversations(r)).checks;
  t.after(() => lab.db.close());
  const person = "studio-researcher";
  h.save(
    "studio",
    {
      person,
      minutes: 60,
      revision: 0,
      delegate: { manager: "studio-manager", confirm: true },
    },
    0,
  );
  const before = h.list("studio")[person];
  lab.db.exec(
    "CREATE TEMP TRIGGER refusal BEFORE UPDATE ON heartbeat_delegations BEGIN SELECT RAISE(ABORT,'injected'); END",
  );
  assert.throws(() => h.tick(3600000), /injected/);
  assert.deepEqual(h.list("studio")[person], before);
  lab.db.exec("DROP TRIGGER refusal");
  assert.equal(h.tick(3600000), 1);
  assert.equal(h.list("studio")[person].minutes, 240);
});
