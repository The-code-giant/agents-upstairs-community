import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { saveSkills } from "../../../server/extensions/employeeSkills.ts";
import { installDraft } from "../../../server/workspace/installDraft.ts";
import {
  companyDraftDigest,
  parseCompanyDraft,
  exportCompanyDraft,
} from "../../../server/team/companyDraft.ts";
import { blueprint } from "../../../src/team/portableTeam.ts";

function fixture(file = ":memory:") {
  const lab = new Lab(file),
    r = new Runner(lab),
    desk = new OfficeService(new Conversations(r));
  lab.db.exec(
    "CREATE TABLE IF NOT EXISTS profiles(office TEXT PRIMARY KEY,name TEXT,objective TEXT)",
  );
  return { lab, r, desk, db: lab.db };
}
function source(f: ReturnType<typeof fixture>, n = 4) {
  const roster = f.r.team.get("studio");
  roster.employees = [
    roster.employees[0],
    ...Array.from({ length: n - 1 }, (_, i) => ({
      id: "private-" + i,
      name: "Private name " + i,
      role: i === 2 ? ("Reviewer" as const) : ("Researcher" as const),
      active: true,
      specialty: i === 0 ? "Sensitive custom job" : "Engineering",
    })),
  ];
  roster.limit = n;
  f.db
    .prepare("UPDATE staff_rosters SET body=? WHERE office='studio'")
    .run(JSON.stringify(roster));
  f.db.exec("INSERT INTO named_departments VALUES('studio','Private empty')");
  for (const [i, p] of roster.employees.entries()) {
    if (i)
      f.db
        .prepare("INSERT INTO reporting VALUES('studio',?,?,?)")
        .run(p.id, i === 1 ? "" : "Private group", roster.employees[i - 1].id);
    if (i === 2)
      f.db
        .prepare(
          "INSERT INTO department_leads VALUES('studio','Private group',?,1)",
        )
        .run(p.id);
    f.db
      .prepare(
        "INSERT INTO employee_checks VALUES('studio',?,2,60,9999999999999,200,'private note')",
      )
      .run(p.id);
    f.db
      .prepare(
        "INSERT INTO report_schedules VALUES('studio',?,2,'Scheduled',9999999999999,?)",
      )
      .run(
        p.id,
        JSON.stringify({
          zone: "America/Vancouver",
          days: [1, 3, 5],
          time: "08:35",
          policy: "merge",
          since: 909,
        }),
      );
  }
  return f.desk.view("studio");
}
const map = { "private-0": "Engineering" };
test("portable team anonymizes 50 people and 100 duties without losing repeated templates", () => {
  const f = fixture();
  try {
    const data = source(f, 50);
    assert.throws(() => blueprint(data, {}, true, false), /public role/);
    assert.throws(() =>
      blueprint(data, { "private-0": "My secret" }, true, false),
    );
    const d = blueprint(data, map, true, false);
    assert.equal(d.roles.length, 50);
    assert.equal(d.duties?.length, 100);
    assert.deepEqual(d, exportCompanyDraft(d));
    assert.deepEqual(d.departments, ["Unassigned", "Group 1", "Group 2"]);
    assert.doesNotMatch(
      JSON.stringify(d),
      /private|Alder|Vancouver|Sensitive|studio|909|9999999999999|Maya|Office manager/i,
    );
    assert.equal(blueprint(data, map, false, true).duties?.length, 0);
    const o = installDraft(f.r, d, companyDraftDigest(d));
    assert.equal(f.r.team.get(o).employees.length, 50);
    assert.equal(f.r.team.get(o).limit, 50);
    assert.equal(
      f.db.prepare("SELECT attempts FROM office_caps WHERE office=?").get(o)
        ?.attempts,
      3,
    );
    assert.equal(Object.keys(f.desk.routines.list(o)).length, 50);
  } finally {
    f.db.close();
  }
});
test("interrupted import rolls back then fresh IDs, draft settings, leads and zero access survive restart and release", () => {
  const file = join(tmpdir(), randomUUID() + ".sqlite");
  let f = fixture(file);
  try {
    const d = blueprint(source(f), map, true, true);
    const digest = companyDraftDigest(d);
    f.db.exec(
      "CREATE TRIGGER stop BEFORE INSERT ON report_schedules BEGIN SELECT raise(ABORT,'stop');END",
    );
    assert.throws(() => installDraft(f.r, d, digest), /stop/);
    assert.equal(
      f.db.prepare("SELECT count(*) n FROM proposed_heartbeats").get()?.n,
      0,
    );
    f.db.exec("DROP TRIGGER stop");
    const id = installDraft(f.r, d, digest);
    f.db.close();
    f = fixture(file);
    const view = f.desk.view(id);
    assert.equal(view.people.at(-1)?.role, "Reviewer");
    assert.equal(view.seats[0].specialty, "Engineering");
    assert.equal(view.seats[1].specialty, "Engineering");
    assert.equal(view.seats[0].department, "");
    assert.equal(view.seats[1].lead, view.seats[0].name);
    assert.equal(view.departmentLeads["Group 2"].person, id + "-researcher1");
    assert.equal(view.departments.length, 2);
    assert.equal(view.routines[id + "-manager"].status, "Draft");
    assert.deepEqual(view.routines[id + "-manager"].rule, {
      days: [1, 3, 5],
      zone: "America/Vancouver",
      time: "08:35",
    });
    assert.equal(view.routines[id + "-manager"].policy, "merge");
    assert.equal(view.heartbeats[id + "-manager"].minutes, 0);
    assert.equal(view.heartbeats[id + "-manager"].proposed, 60);
    assert.equal(f.r.holds.state(id).held, true);
    f.r.holds.change(id, false, f.r.holds.current(id).revision);
    assert.equal(installDraft(f.r, d, digest), id);
    assert.equal(f.r.holds.state(id).held, false);
    const copy = { ...d, name: "Distinct team" };
    const other = installDraft(f.r, copy, companyDraftDigest(copy));
    assert.notEqual(id, other);
    assert(f.r.holds.state(other).held);
    assert(
      f.r.team.get(other).employees.every((e) => e.id.startsWith(other + "-")),
    );
    f.desk.routines.tick();
    f.desk.checks.tick();
    for (const table of [
      "work",
      "extensions",
      "employee_checks",
      "report_receipts",
      "dialogue",
    ])
      assert.equal(
        f.db
          .prepare("SELECT count(*) n FROM " + table + " WHERE office=?")
          .get(id)?.n,
        0,
      );
    f.desk.checks.save(id, {
      person: id + "-manager",
      minutes: 0,
      revision: 0,
    });
    assert.equal(f.desk.checks.list(id)[id + "-manager"].proposed, undefined);
    f.desk.checks.save(id, {
      person: id + "-researcher",
      minutes: 60,
      revision: 0,
    });
    assert.equal(f.desk.checks.list(id)[id + "-researcher"].minutes, 60);
  } finally {
    f.db.close();
    unlinkSync(file);
  }
});
test("reject malformed duty parameters, extra grants, templates and duplicate leads", () => {
  const f = fixture();
  try {
    const d = blueprint(source(f), map, true, true);
    for (const edit of [
      { time: "23:71" },
      { days: [4, 4] },
      { zone: "folder/key" },
      { minutes: 15 },
      { trigger: "custom" },
      { policy: "send" },
      { enabled: true },
      { credentials: "no" },
    ]) {
      assert.throws(() =>
        parseCompanyDraft({ ...d, duties: [{ ...d.duties![1], ...edit }] }),
      );
    }
    assert.throws(() =>
      parseCompanyDraft({ ...d, duties: [{ ...d.duties![0], minutes: 1 }] }),
    );
    assert.throws(() => parseCompanyDraft({ ...d, grants: ["analytics"] }));
    d.roles[3].departmentLead = true;
    assert.throws(() => parseCompanyDraft(d), /department lead/);
    delete d.roles[3].departmentLead;
    d.roles[2].template = "not allowed";
    assert.throws(() => parseCompanyDraft(d), /template/);
  } finally {
    f.db.close();
  }
});
test("a solo founder can reuse a renamed draft and review skill requests separately", () => {
  const f = fixture();
  try {
    const roster = f.r.team.get("studio");
    for (const e of roster.employees) e.active = e.role === "Manager";
    f.db
      .prepare("UPDATE staff_rosters SET body=? WHERE office='studio'")
      .run(JSON.stringify(roster));
    const manager = f.desk.view("studio").people[0];
    saveSkills(f.r, "studio", {
      person: manager.id,
      packs: ["Writing"],
      revision: 0,
    });
    const draft = blueprint(f.desk.view("studio"), {}, false, false);
    assert.equal(draft.roles.length, 1);
    assert.deepEqual(draft.roles[0].skills, ["writing"]);
    const o = installDraft(f.r, draft, companyDraftDigest(draft));
    const person = o + "-manager";
    assert.equal(f.desk.view(o).people.length, 1);
    assert.deepEqual(f.desk.view(o).suggestedSkills[person], ["writing"]);
    assert.deepEqual(f.desk.view(o).employeeSkills[person].packs, []);
    saveSkills(f.r, o, { person, packs: [], revision: 0 });
    assert.equal(f.desk.view(o).suggestedSkills[person], undefined);
    assert.equal(installDraft(f.r, draft, companyDraftDigest(draft)), o);
    assert.equal(f.desk.view(o).suggestedSkills[person], undefined);
    draft.name = "Another workspace";
    const other = installDraft(f.r, draft, companyDraftDigest(draft));
    assert.deepEqual(f.desk.view(other).suggestedSkills[other + "-manager"], [
      "writing",
    ]);
  } finally {
    f.db.close();
  }
});
