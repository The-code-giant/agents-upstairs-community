import { test } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { Routines } from "../../../server/operations/routines.ts";
import { upcoming } from "../../../server/operations/calendar.ts";
const rule = {
  zone: "America/Vancouver",
  days: [1, 2, 3, 4, 5],
  time: "09:00",
};
const start = Date.parse("2026-12-14T16:00:00Z");
const preview = upcoming(rule, start),
  person = "studio-researcher";
function fixture() {
  const lab = new Lab(":memory:"),
    runner = new Runner(lab),
    service = new OfficeService(new Conversations(runner)),
    s = service.routines;
  const act = (op: string, revision: number, extra: object = {}, now = start) =>
    s.act("studio", { kind: "routine", op, revision, person, ...extra }, now);
  const state = () => s.list("studio")[person];
  return { lab, runner, s, act, state };
}
test("scheduled report is inert until approved, fenced, deduplicated and scoped", () => {
  const { lab, runner, s, act, state } = fixture();
  try {
    const add = lab.db.prepare("INSERT INTO projects VALUES(?,?,0,?)");
    for (const [o, actor, goal, status] of [
      ["studio", person, "Review logo", "Needs input"],
      ["studio", "studio-manager", "other", "Assigned"],
      ["apps", person, "cross", "Needs input"],
      ["studio", person, "done", "Complete"],
    ])
      add.run(o, goal, JSON.stringify({ actor, goal, state: status }));
    act("draft", 0, { rule });
    assert.equal(s.tick(preview[0]), 0);
    assert.throws(() => act("enable", 1, { preview: [1, 2, 3] }));
    assert.throws(() => act("enable", 1, { preview }, preview[0]));
    act("enable", 1, { preview });
    assert.throws(() => act("draft", 2, { rule }));
    assert.throws(() => act("skip", 1));
    runner.holds.change("studio", true, 0);
    assert.equal(s.tick(preview[0]), 0);
    assert.throws(() => act("once", 2));
    runner.holds.change("studio", false, 1);
    assert.equal(new Routines(runner).tick(preview[0]), 1);
    assert.equal(s.tick(preview[0]), 0);
    const row = state().history[0];
    assert.equal(
      row.report,
      "1 open · 1 waiting for input\nNeeds input — Review logo",
    );
    assert.throws(() =>
      s.act("apps", {
        kind: "routine",
        op: "review",
        person,
        revision: 0,
        receipt: row.id,
      }),
    );
    act("review", 3, { receipt: row.id }, preview[0] + 1);
    assert.throws(() => act("review", 3, { receipt: row.id }));
    assert.equal(state().due, preview[1]);
    act("skip", 3, {}, preview[0] + 1);
    assert.equal(state().due, preview[2]);
    act("pause", 4);
    assert.equal(s.tick(preview[2]), 0);
    act("once", 5);
    assert.equal(state().status, "Paused");
    act("archive", 6);
    assert.throws(() => act("once", 7));
    assert.equal(runner.list("studio").jobs.length, 0);
  } finally {
    lab.db.close();
  }
});
test("late reports stop for review instead of replay and no-work reports are deterministic", () => {
  const { lab, s, state, act } = fixture();
  try {
    act("draft", 0, { rule });
    act("once", 1);
    assert.equal(state().history[0].report, "No open assignments.");
    act("enable", 2, { preview });
    assert.equal(s.tick(preview[0] + 86400000), 1);
    assert.equal(state().status, "Review overdue");
    assert.equal(s.tick(preview[2]), 0);
    assert.equal(state().history.length, 2);
  } finally {
    lab.db.close();
  }
});
test("recent history keeps older unreviewed reports visible", () => {
  const { lab, state, act } = fixture();
  try {
    act("draft", 0, { rule });
    for (let i = 1; i <= 15; i++) act("once", i);
    const all = state().history;
    assert.equal(all.length, 15);
    for (const row of all) act("review", 16, { receipt: row.id });
    assert.equal(state().history.length, 12);
  } finally {
    lab.db.close();
  }
});
test("retirement forbids new drafts but preserves pause, archive and past report review", () => {
  for (const early of [true, false]) {
    const { lab, s, act, state } = fixture();
    try {
      act("draft", 0, { rule });
      act("once", 1);
      act("enable", 2, { preview });
      const receipt = state().history[0].id;
      lab.db
        .prepare(
          "UPDATE staff_rosters SET body=json_set(body,'$.employees[1].active',json('false')) WHERE office=?",
        )
        .run("studio");
      assert.throws(() => act("once", 3));
      if (early) act("pause", 3);
      else {
        assert.equal(s.tick(preview[0]), 1);
        assert.equal(state().status, "Employee inactive");
      }
      assert.throws(() => act("enable", 4, { preview }));
      act("review", 4, { receipt });
      act("archive", 4);
      assert.equal(state().status, "Archived");
      assert.equal(s.tick(preview[1]), 0);
    } finally {
      lab.db.close();
    }
  }
});
test("a second spring slot blocks automatic catch-up even after only 23 hours", () => {
  const { lab, s, act, state } = fixture();
  try {
    const rule = { zone: "America/New_York", days: [6, 0], time: "09:00" },
      now = Date.parse("2025-03-08T12:00Z"),
      preview = upcoming(rule, now);
    assert.equal(preview[1] - preview[0], 23 * 3600000);
    act("draft", 0, { rule }, now);
    act("enable", 1, { preview }, now);
    assert.equal(s.tick(preview[1]), 1);
    assert.equal(state().status, "Review overdue");
    assert.match(state().history[0].report, /No draft generated/);
  } finally {
    lab.db.close();
  }
});

test("missed reports survive restart with a single current snapshot and an immutable schedule", () => {
  for (const policy of ["merge", "replay", "skip"]) {
    const { lab, s, runner, act, state } = fixture();
    try {
      act("draft", 0, { rule, policy });
      act("enable", 1, { preview });
      const add = lab.db.prepare("INSERT INTO projects VALUES(?,?,0,?)");
      for (const office of ["studio", "cloud"])
        add.run(
          office,
          "p",
          JSON.stringify({
            goal: "Inventory",
            actor: person,
            state: "Assigned",
            log: [
              { at: start, kind: "review", person },
              { at: preview[0], kind: "draft", person, text: "not for report" },
              { at: preview[1], kind: "comment", person },
              { at: preview[1], kind: "review", person: "someone" },
              { at: preview[2], kind: "assignment", person },
            ],
          }),
        );
      const now = preview[2] + 900000;
      assert.throws(() => act("once", 2, {}, now), /scheduled report/);
      assert.equal(new Routines(runner).tick(now), 1);
      assert.equal(s.tick(now), 0);
      assert.equal(state().history.length, 1);
      const row = state().history[0];
      assert.equal(row.created, now);
      assert.deepEqual(row.snapshot, { rule, policy, slots: preview });
      assert.equal(state().status, "Scheduled");
      if (policy === "skip") {
        assert.match(row.report, /Skipped 3/);
        assert.ok(row.reviewed);
      } else {
        assert.equal(row.report.split("Inventory").length, 2);
        assert.doesNotMatch(row.report, /not for report/);
        assert.equal(row.reviewed, 0);
        if (policy === "replay")
          assert.deepEqual(row.report.match(/\d+ work events?/g), [
            "1 work event",
            "0 work events",
            "1 work event",
          ]);
        else assert.match(row.report, /Combined 3/);
      }
      act("pause", 3, {}, now);
      act(
        "draft",
        4,
        { rule: { ...rule, zone: "UTC" }, policy: "review" },
        now,
      );
      assert.deepEqual(state().history[0], row);
      assert.throws(() => act("draft", 4, { rule }, now), /changed/);
      assert.equal(runner.list("studio").jobs.length, 0);
    } finally {
      lab.db.close();
    }
  }
});
test("skip honors the exact grace boundary and preserves an on-time slot", () => {
  for (const [late, expected] of [
    [899999, 1],
    [900000, 0],
    [86400000, 1],
  ]) {
    const { lab, s, act, state } = fixture();
    try {
      act("draft", 0, { rule, policy: "skip" });
      act("enable", 1, { preview });
      s.tick(preview[0] + late);
      assert.equal(state().history.filter((r) => !r.reviewed).length, expected);
      if (late === 86400000) {
        assert.equal(state().history.length, 2);
        assert.equal(state().history[0].slot, preview[1]);
        assert.equal(state().history[1].slot, preview[0]);
      }
    } finally {
      lab.db.close();
    }
  }
});
test("all policies stop at three days and stale clocks cannot replay a draft", () => {
  for (const policy of ["merge", "skip", "review", "replay"]) {
    const { lab, s, act, state } = fixture();
    try {
      act("draft", 0, { rule, policy });
      act("enable", 1, { preview });
      assert.equal(s.tick(preview[0] + 72 * 3600000), 1);
      assert.equal(state().status, "Review overdue");
      assert.equal(s.tick(preview[0]), 0);
      assert.equal(state().history.length, 1);
      assert.match(state().history[0].report, /No draft/);
    } finally {
      lab.db.close();
    }
  }
});
test("legacy rules stay on review, top ten remain bounded and a stale manual action cannot duplicate them", () => {
  const { lab, act, state } = fixture();
  try {
    lab.db
      .prepare("INSERT INTO report_schedules VALUES(?,?,?,?,?,?)")
      .run("studio", person, 1, "Draft", 0, JSON.stringify(rule));
    assert.equal(state().policy, "review");
    for (let i = 0; i < 12; i++)
      lab.db.prepare("INSERT INTO projects VALUES(?,?,0,?)").run(
        "studio",
        "p" + i,
        JSON.stringify({
          actor: person,
          state: i ? "Assigned" : "Needs input",
          goal: "item " + i,
        }),
      );
    act("once", 1);
    assert.throws(() => act("once", 1), /changed/);
    assert.equal(state().history.length, 1);
    const report = state().history[0].report;
    assert.match(report, /12 open · 1 waiting for input\nNeeds input — item 0/);
    assert.match(report, /remaining 2/);
    assert.equal(report.match(/item /g)?.length, 10);
  } finally {
    lab.db.close();
  }
});

import { prospects } from "../../../plugins/prospects/prospects.ts";
test("inquiry arrivals survive restart and remain separate from Friday snapshots under grant changes", () => {
  const { lab, runner, s, act, state } = fixture();
  try {
    const friday = { zone:"UTC", days: [5], time: "16:00" },
      preview = upcoming(friday, start);
    const draft = {
      inquiries: true,
      rule: friday,
      hours: { start: "09:00", end: "17:00" },
    };
    const grant = (kind: string) => prospects(lab.db, "studio", { kind });
    const approve = () =>
      act("enable", state().revision, { preview, inquiries: true });
    act("draft", 0, draft);
    assert.throws(approve);
    grant("enable");
    approve();
    assert.throws(() => act("draft", 2, draft));
    const domain = "trial.invalid";
    grant("read");
    prospects(lab.db, "studio", {
      kind: "assess",
      candidate: {
        domain,
        profile: "Local fixture",
        role: "Owner",
        signal: "Question",
        source: "https://trial.invalid",
        observed: "2026-12-01",
        verified: true,
        matches: true,
        history: "clear",
      },
    });
    for (let i = 0; i < 2; i++) {
      const revision = String(
        lab.db
          .prepare(
            "SELECT json_extract(body,'$.revision') r FROM sales_state WHERE office='studio'",
          )
          .get()?.r ?? "",
      );
      const reply = () => prospects(lab.db, "studio", {
        kind: "sales",
        domain,
        revision,
        event: { kind: "reply", date: "2020-01-01", reference: "same" },
      });
      if(i)assert.throws(reply); else reply();
    }
    assert.equal(state().pendingReplies, 1);
    assert.equal(s.tick(start+3600000), 0);
    grant("disable");
    assert.equal(state().status, "Paused");
    assert.throws(approve);
    assert.equal(s.tick(preview[0]), 0);
    assert.equal(state().history.length, 0);
    grant("enable");
    assert.equal(state().status, "Paused");
    approve();
    assert.equal(new Routines(runner).tick(preview[0]), 2);
    assert.equal(s.tick(preview[0]), 0);
    assert.deepEqual(
      state().history.map((x) => x.snapshot?.trigger),
      ["scheduled", "arrival"],
    );
    assert.equal(s.tick(preview[1]), 1);
    assert.match(state().history[0].report, /0 new replies/);
    s.tick(preview[2] + 86400000);
    assert.equal(state().status, "Review overdue");
  } finally {
    lab.db.close();
  }
});

test("an overdue report requires acknowledgement of the current missed notice", () => {
  const { lab, s, runner, act, state } = fixture();
  try {
    act("draft", 0, { rule });
    act("enable", 1, { preview });
    const now = preview[0] + 86400000;
    assert.equal(s.tick(now), 1);
    const { revision, history } = state();
    const receipt = history[0].id;
    const restarted = new Routines(runner);
    assert.equal(restarted.list("studio")[person].status, "Review overdue");

    const nextPreview = upcoming(rule, now);
    assert.throws(() => act("draft", revision, { rule }, now));
    assert.throws(() => act("pause", revision, {}, now));
    assert.throws(() => act("enable", revision, { preview: nextPreview }, now));
    assert.throws(() => act("once", revision, {}, now));
    assert.throws(() => act("acknowledge", revision - 1, { receipt }, now));
    assert.throws(() => act("acknowledge", revision, { receipt: receipt + 1 }, now));
    lab.db.prepare("INSERT INTO report_receipts(office,person,revision,slot,created,report,reviewed) SELECT ?,person,revision,slot,created,report,reviewed FROM report_receipts WHERE id=?").run("cloud",receipt);
    assert.throws(() => act("acknowledge", revision, { receipt: receipt + 1 }, now));
    assert.equal(state().status, "Review overdue");
    assert.equal(state().revision, revision);
    assert.deepEqual(state().history, history);

    lab.db.exec("CREATE TRIGGER reject_receipt BEFORE INSERT ON report_snapshots BEGIN SELECT RAISE(ABORT, 'No audit storage'); END");
    assert.throws(() => act("acknowledge", revision, {receipt}, now), /No audit storage/);
    assert.equal(state().status, "Review overdue");
    assert.deepEqual(state().history, history);
    lab.db.exec("DROP TRIGGER reject_receipt");
    restarted.act("studio", { kind: "routine", op: "acknowledge", person, revision, receipt }, now);
    assert.throws(() => act("acknowledge", revision, {receipt}, now));
    assert.throws(() => act("acknowledge", revision+1, {receipt}, now));
    const acknowledged = state();
    assert.equal(acknowledged.status, "Paused");
    assert.equal(acknowledged.revision, revision + 1);
    assert.equal(acknowledged.history.length, history.length + 1);
    assert.notEqual(acknowledged.history[0].id, receipt);
    assert.match(acknowledged.history[0].report, /acknowledged/i);
    assert.equal(s.tick(nextPreview[0]), 0);
    assert.equal(runner.list("studio").jobs.length, 0);
    act("enable", revision + 1, { preview: nextPreview }, now);
    assert.equal(state().status, "Scheduled");
  } finally {
    lab.db.close();
  }
});

test("an overdue report schedule can be archived explicitly", () => {
  const { lab, s, act, state } = fixture();
  try {
    act("draft", 0, { rule });
    act("enable", 1, { preview });
    const now = preview[0] + 86400000;
    assert.equal(s.tick(now), 1);
    assert.equal(state().status, "Review overdue");
    const missed = state().history[0];
    act("archive", state().revision, {}, now);
    assert.equal(state().status, "Archived");
    assert.match(state().history[0].report, /Schedule archived/);
    assert.deepEqual(state().history[0].snapshot?.slots, [missed.slot]);
    assert.throws(() => act("acknowledge", state().revision, {receipt: missed.id}, now));
  } finally {
    lab.db.close();
  }
});
