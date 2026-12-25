import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { dutyQuery, dutySnapshot } from "../../../src/operations/dutyLookup.ts";
import { dutyRows } from "../../../server/operations/dutyRows.ts";
import { upcoming } from "../../../server/operations/calendar.ts";

test("schedule lookup honors active seats, recovery and pause, without AI, disclosure or schedule writes", async (t) => {
  const l = new Lab(":memory:"),
    calls: string[] = [];
  t.after(() => l.db.close());
  const r = new Runner(l, async (_, p) => {
      calls.push(p);
      return { status: "ok", text: "OK", tokens: 1 };
    }),
    c = new Conversations(r),
    desk = new OfficeService(c);
  const o = "studio",
    boss = "studio-manager",
    worker = "studio-researcher",
    now = Date.now();
  const ask = async (text: string, person = boss) => {
    await desk.act(o, { kind: "ask", id: randomUUID(), person, text });
    const turn = c.history(o, person).at(-1)!;
    assert.equal(turn.state, dutySnapshot);
    return turn.reply!;
  };
  assert.match(await ask("What’s scheduled?"), /No matching/);
  const rule = { zone: "UTC", days: [5], time: "10:00" };
  for (const person of [boss, worker]) {
    desk.routines.act(
      o,
      { kind: "routine", op: "draft", revision: 0, person, rule },
      now,
    );
    desk.checks.save(o, { person, revision: 0, minutes: 60 }, now);
  }
  desk.routines.act(
    o,
    {
      kind: "routine",
      op: "enable",
      person: boss,
      revision: 1,
      preview: upcoming(rule, now),
    },
    now,
  );
  l.db
    .prepare("UPDATE employee_checks SET report='PRIVATE_NOTE' WHERE office=?")
    .run(o);
  const saved = () =>
    JSON.stringify(
      ["employee_checks", "report_schedules"].map((table) =>
        l.db.prepare("SELECT * FROM " + table).all(),
      ),
    );
  const before = saved();
  assert.match(await ask("Show me our routines"), /3 active · 1 draft/);
  const answer = await ask("What do you have scheduled?", worker);
  assert.match(answer, /1 active · 1 draft/);
  assert.doesNotMatch(answer, /PRIVATE_NOTE|Office manager/);
  assert.equal(dutyRows(desk, "cloud").length, 0);
  assert.equal(dutyQuery("Show me our routines and start them"), undefined);
  r.holds.change("employee:" + JSON.stringify([o, worker]), true, 0);
  assert.match(await ask("Which automations are paused?"), /Employee paused/);
  const key = createHash("sha256")
    .update(JSON.stringify([o, "report", boss]))
    .digest("hex");
  l.db
    .prepare("INSERT INTO recovery_deferred VALUES(?,?,?,?)")
    .run(o, o, "report", key);
  assert.equal(
    dutyRows(desk, o).find((x) => x.person === boss && x.kind === "report")
      ?.reason,
    "Held in Run controls",
  );
  assert.match(await ask("Which routines are active?"), /1 active/);
  r.holds.change(o, true, 0);
  assert.match(await ask("Show heartbeats"), /2 paused/);
  assert(!dutyRows(desk, o).some((x) => x.due));
  assert.equal(calls.length, 0);
  assert.equal(saved(), before);
  r.holds.change(o, false, r.holds.current(o).revision);
  await desk.act(o, {
    kind: "ask",
    person: boss,
    id: randomUUID(),
    text: "Suggest a project name",
  });
  assert.equal(calls.length, 1);
  assert.doesNotMatch(
    calls[0],
    /2 paused|Show heartbeats|Which routines|Which automations|PRIVATE_NOTE/,
  );
});
