import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { serve } from "../../../server/http";
import { installDraft } from "../../../server/workspace/installDraft";
import { sampleDraft as d, companyDraftDigest } from "../../../server/team/companyDraft";
import { manageTemplate, templateInfo } from "../../../server/templates/templateLifecycle";
test("review is scoped, stale safe and atomic across update rollback and detach", async () => {
  const lab = new Lab(":memory:", false),
    s = serve(lab, "fixture"),
    r = new Runner(lab);
  try {
    const o = installDraft(r, d, companyDraftDigest(d));
    const db = r.db;
    const change = (value: string) =>
      db
        .prepare("UPDATE profiles SET objective=? WHERE office=?")
        .run(value, o);
    const next = structuredClone(d);
    next.version = "1.1.0";
    next.objective = "New template goal";
    next.roles[1].name = "Cleo";
    next.roles.reverse();
    const input = { mode: "update", draft: next };
    const review = () => manageTemplate(r, o, input);
    change("Custom goal");
    const a = review();
    assert(a.changes.find((x) => x.key === "objective")?.conflict);
    assert.throws(
      () => manageTemplate(r, o, { ...input, receipt: a.receipt }),
      /Resolve/,
    );
    const apply = (receipt: string) =>
      manageTemplate(r, o, {
        ...input,
        receipt,
        choices: { objective: "keep" },
      });
    change("Changed after review");
    assert.throws(() => apply(a.receipt), /changed/);
    db.exec(
      "CREATE TRIGGER stop_change BEFORE INSERT ON draft_changes BEGIN SELECT raise(ABORT,'stop');END",
    );
    assert.throws(() => apply(review().receipt), /stop/);
    assert.equal(r.team.get(o).employees[1].name, "Maya Chen");
    db.exec("DROP TRIGGER stop_change");
    apply(review().receipt);
    assert.equal(r.team.get(o).employees[1].name, "Cleo");
    assert.equal(
      db.prepare("SELECT objective FROM profiles").get()?.objective,
      "Changed after review",
    );
    assert.throws(review, /newer/);
    const back = { mode: "rollback", choices: { objective: "keep" } };
    const receipt = manageTemplate(r, o, back).receipt;
    r.holds.change(o, false, r.holds.current(o).revision);
    assert.throws(() => manageTemplate(r, o, { ...back, receipt }), /changed/);
    r.holds.change(o, true, r.holds.current(o).revision);
    manageTemplate(r, o, {
      ...back,
      receipt: manageTemplate(r, o, back).receipt,
    });
    assert.equal(r.team.get(o).employees[1].name, "Maya Chen");
    db.prepare("INSERT INTO projects VALUES(?,?,?,?)").run(
      o,
      "proof",
      1,
      JSON.stringify({ state: "Complete", summary: "kept" }),
    );
    const off = { mode: "detach" };
    const check = manageTemplate(r, o, off);
    assert.equal(check.projects, 1);
    manageTemplate(r, o, { ...off, receipt: check.receipt });
    assert.equal(templateInfo(r, o), undefined);
    assert.equal(installDraft(r, d, companyDraftDigest(d)), o);
    assert.equal(
      db.prepare("SELECT count(*) n FROM proposed_skills").get()?.n,
      0,
    );
    assert.match(
      String(db.prepare("SELECT body FROM projects").get()?.body),
      /kept/,
    );
    assert.throws(review, /attached/);
  } finally {
    await s.drain();
    lab.db.close();
  }
});
test("detaching removes untouched routine proposals only, and does not cross company boundaries", async () => {
  const l = new Lab(":memory:", false),
    s = serve(l, "fixture"),
    r = new Runner(l);
  try {
    const template = structuredClone(d);
    template.duties = [
      { owner: "analyst", trigger: "heartbeat", minutes: 60, enabled: false },
      {
        owner: "designer",
        trigger: "assignment-report",
        days: [1],
        zone: "UTC",
        time: "08:30",
        policy: "review",
        enabled: false,
      },
    ];
    const a = installDraft(r, template, companyDraftDigest(template));
    template.name = "Other studio";
    const b = installDraft(r, template, companyDraftDigest(template));
    const request = { mode: "detach" };
    const first = manageTemplate(r, a, request);
    assert.equal(first.removedTimers, 2);
    assert.throws(
      () => manageTemplate(r, b, { ...request, receipt: first.receipt }),
      /changed/,
    );
    l.db
      .prepare("UPDATE report_schedules SET revision=2 WHERE office=?")
      .run(a);
    assert.throws(
      () => manageTemplate(r, a, { ...request, receipt: first.receipt }),
      /changed/,
    );
    const second = manageTemplate(r, a, request);
    assert.equal(second.removedTimers, 1);
    manageTemplate(r, a, { ...request, receipt: second.receipt });
    assert.equal(
      l.db
        .prepare("SELECT revision FROM report_schedules WHERE office=?")
        .get(a)?.revision,
      2,
    );
    assert.equal(
      l.db.prepare("SELECT office FROM proposed_heartbeats").get()?.office,
      b,
    );
    assert.equal(manageTemplate(r, b, request).removedTimers, 2);
  } finally {
    await s.drain();
    l.db.close();
  }
});

test("template reporting choices use installed identities across reorder and rollback and never move a department", async () => {
  const lab = new Lab(":memory:", false),
    s = serve(lab, "fixture"),
    r = new Runner(lab);
  try {
    const o = installDraft(r, d, companyDraftDigest(d));
    const employee = o + "-researcher2";
    const current = () =>
      r.db
        .prepare(
          "SELECT department,lead FROM reporting WHERE office=? AND id=?",
        )
        .get(o, employee)!;
    const next = structuredClone(d);
    next.version = "2.0.0";
    next.roles[3].reportsTo = "designer";
    next.roles[3].department = "Creative";
    next.roles[2].name = "Renamed designer";
    next.roles.reverse();
    const action = { mode: "update", draft: next };
    const a = manageTemplate(r, o, action);
    const supervisor = a.changes.find((x) => x.supervisor)!;
    assert.equal(supervisor.next, "Leo Park");
    assert(supervisor.conflict);
    assert(a.changes.find((x) => x.key === "researcher.department")?.conflict);
    assert.throws(
      () => manageTemplate(r, o, { ...action, receipt: a.receipt }),
      /Resolve each/,
    );
    const choices = {
      "researcher.supervisor": "use",
      "researcher.department": "keep",
    };
    const update = () =>
      manageTemplate(r, o, { ...action, receipt: a.receipt, choices });
    r.db.exec(
      "CREATE TRIGGER simulated BEFORE INSERT ON draft_changes BEGIN SELECT raise(ABORT,'interrupted');END",
    );
    assert.throws(update, /interrupted/);
    assert.equal(current().lead, o + "-researcher");
    r.db.exec("DROP TRIGGER simulated");
    update();
    assert.equal(current().lead, o + "-researcher1");
    assert.equal(current().department, "Insights");
    assert(r.holds.state(o).held);
    const back = manageTemplate(r, o, { mode: "rollback" });
    manageTemplate(r, o, { mode: "rollback", receipt: back.receipt, choices });
    assert.equal(current().lead, o + "-researcher");
    assert.equal(current().department, "Insights");
  } finally {
    await s.drain();
    lab.db.close();
  }
});
test("a valid proposed team can conflict with owner reporting edits, open work and stale receipts", async () => {
  const lab = new Lab(":memory:", false),
    s = serve(lab, "fixture"),
    r = new Runner(lab);
  try {
    const o = installDraft(r, d, companyDraftDigest(d));
    const next = structuredClone(d);
    next.version = "1.1.0";
    next.roles[1].reportsTo = "designer";
    const action = { mode: "update", draft: next };
    const choices = { "analyst.supervisor": "use" };
    const first = manageTemplate(r, o, action);
    r.db
      .prepare("UPDATE reporting SET lead=? WHERE office=? AND id=?")
      .run(o + "-researcher2", o, o + "-researcher1");
    const apply = (receipt: string) =>
      manageTemplate(r, o, { ...action, receipt, choices });
    assert.throws(() => apply(first.receipt), /changed/);
    const merged = manageTemplate(r, o, action);
    assert.throws(() => apply(merged.receipt), /without a loop/);
    assert.equal(templateInfo(r, o)?.version, "1.0.0");
    r.db
      .prepare("INSERT INTO projects VALUES(?,?,?,?)")
      .run(o, "busy", 1, JSON.stringify({ state: "Assigned" }));
    const locked = manageTemplate(r, o, action);
    assert(locked.changes.find((x) => x.key === "analyst.supervisor")?.manual);
    assert.throws(() => apply(locked.receipt), /in Team/);
    assert.equal(templateInfo(r, o)?.version, "1.0.0");
  } finally {
    await s.drain();
    lab.db.close();
  }
});

test("department transfers bind current authority and never transfer protected notes or leaders", async () => {
  const lab = new Lab(":memory:", false),
    s = serve(lab, "fixture"),
    r = new Runner(lab);
  try {
    const o = installDraft(r, d, companyDraftDigest(d)),
      db = r.db;
    const next = structuredClone(d);
    next.version = "1.2.0";
    next.roles[3].department = "Creative";
    const input = { mode: "update", draft: next };
    const preview = () => manageTemplate(r, o, input);
    const apply = (receipt: string) =>
      manageTemplate(r, o, {
        ...input,
        receipt,
        choices: { "researcher.department": "use" },
      });
    const first = preview();
    assert.throws(
      () => manageTemplate(r, o, { ...input, receipt: first.receipt }),
      /department change/,
    );
    db.prepare("INSERT INTO department_leads VALUES(?,?,?,1)").run(
      o,
      "Insights",
      o + "-researcher2",
    );
    assert.throws(() => apply(first.receipt), /Team|changed/);
    assert.match(
      preview().changes.find((x) => x.department)!.reason!,
      /leadership/,
    );
    db.prepare("DELETE FROM department_leads WHERE office=?").run(o);
    db.prepare("INSERT INTO notebook VALUES(?,?,?,?,?)").run(
      o,
      "secret",
      "department",
      "Creative",
      "PRIVATE_CONTENT",
    );
    db.prepare(
      "INSERT INTO note_scope SELECT office,'secret',id,0,NULL,'Private' FROM department_keys WHERE office=? AND name='Creative'",
    ).run(o);
    const protectedReview = preview();
    assert.match(
      protectedReview.changes.find((x) => x.department)!.reason!,
      /notes/,
    );
    assert(!JSON.stringify(protectedReview).includes("PRIVATE_CONTENT"));
    assert.throws(() => apply(protectedReview.receipt), /Team/);
    assert.throws(() => apply(first.receipt), /Team|changed/);
    assert.equal(
      db
        .prepare("SELECT department FROM reporting WHERE office=? AND id=?")
        .get(o, o + "-researcher2")?.department,
      "Insights",
    );
    assert.equal(templateInfo(r, o)?.version, "1.0.0");
  } finally {
    await s.drain();
    lab.db.close();
  }
});

test("last member moving out and rolling back rotates the group identity without changing supervisors", async () => {
  const lab = new Lab(":memory:", false),
    s = serve(lab, "fixture"),
    r = new Runner(lab);
  try {
    const o = installDraft(r, d, companyDraftDigest(d)),
      db = r.db;
    const next = structuredClone(d);
    next.version = "1.2.0";
    next.roles[2].department = "Insights";
    const input = { mode: "update", draft: next };
    const group = () =>
      db
        .prepare(
          "SELECT id FROM department_keys WHERE office=? AND name='Creative'",
        )
        .get(o)?.id;
    db.prepare("INSERT INTO department_keys VALUES(?,?,?)").run(
      o,
      "Unrelated",
      "unchanged",
    );
    const before = group();
    assert(before);
    const choices = { "designer.department": "use" };
    const update = () =>
      manageTemplate(r, o, {
        ...input,
        receipt: manageTemplate(r, o, input).receipt,
        choices,
      });
    db.exec(
      "CREATE TRIGGER stop_dept BEFORE INSERT ON draft_changes BEGIN SELECT raise(ABORT,'interrupted');END",
    );
    assert.throws(update, /interrupted/);
    assert.equal(group(), before);
    db.exec("DROP TRIGGER stop_dept");
    update();
    assert.equal(group(), undefined);
    const back = manageTemplate(r, o, { mode: "rollback" });
    manageTemplate(r, o, { mode: "rollback", receipt: back.receipt, choices });
    assert(group());
    assert.notEqual(group(), before);
    assert.equal(
      db
        .prepare("SELECT id FROM department_keys WHERE office=? AND name=?")
        .get(o, "Unrelated")?.id,
      "unchanged",
    );
    assert.equal(
      db
        .prepare("SELECT lead FROM reporting WHERE office=? AND id=?")
        .get(o, o + "-researcher1")?.lead,
      o + "-manager",
    );
  } finally {
    await s.drain();
    lab.db.close();
  }
});

test("member edits survive an unrelated upgrade and queued work blocks new membership", async () => {
  const lab = new Lab(":memory:", false),
    s = serve(lab, "fixture"),
    r = new Runner(lab);
  try {
    const o = installDraft(r, d, companyDraftDigest(d)),
      db = r.db;
    const who = o + "-researcher2";
    db.prepare(
      "UPDATE reporting SET department='Creative' WHERE office=? AND id=?",
    ).run(o, who);
    const input = { mode: "update", draft: { ...d, version: "1.1.0" } };
    const reviewed = manageTemplate(r, o, input);
    const option = reviewed.changes.find((x) => x.department)!;
    assert.equal(option.current, "Creative");
    assert.equal(option.conflict, false);
    manageTemplate(r, o, { ...input, receipt: reviewed.receipt });
    const current = () =>
      db
        .prepare("SELECT department FROM reporting WHERE office=? AND id=?")
        .get(o, who)?.department;
    assert.equal(current(), "Creative");
    const back = manageTemplate(r, o, { mode: "rollback" });
    db.prepare("INSERT INTO work VALUES(?,?,?,?)").run(
      "hold",
      o,
      "later",
      JSON.stringify({ state: "Waiting for quota" }),
    );
    const choices = { "researcher.department": "use" };
    assert.throws(
      () =>
        manageTemplate(r, o, {
          mode: "rollback",
          receipt: back.receipt,
          choices,
        }),
      /Team|changed/,
    );
    const fresh = manageTemplate(r, o, { mode: "rollback" });
    assert.match(
      fresh.changes.find((x) => x.department)!.reason!,
      /Unfinished work/,
    );
    assert.throws(
      () =>
        manageTemplate(r, o, {
          mode: "rollback",
          receipt: fresh.receipt,
          choices,
        }),
      /Team/,
    );
    assert.equal(current(), "Creative");
  } finally {
    await s.drain();
    lab.db.close();
  }
});
