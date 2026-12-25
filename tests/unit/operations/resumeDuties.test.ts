import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { upcoming } from "../../../server/operations/calendar.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Runner } from "../../../server/runtime/runner.ts";

const office = "studio";
const person = "studio-researcher";
const heldPerson = "studio-manager";
const hour = 60 * 60 * 1000;
const start = Date.parse("2026-12-14T06:00:00Z");
const rule = { zone: "UTC", days: [0, 1, 2, 3, 4, 5, 6], time: "09:00" };
const preview = upcoming(rule, start);

function seed(lab: Lab) {
  const runner = new Runner(lab);
  const desk = new OfficeService(new Conversations(runner));
  for (const employee of [person, heldPerson]) {
    desk.checks.save(
      office,
      { person: employee, minutes: 60, revision: 0 },
      start,
    );
    const report = { kind: "routine", person: employee };
    desk.routines.act(
      office,
      {
        ...report,
        op: "draft",
        revision: 0,
        rule,
        policy: "merge",
      },
      start,
    );
    desk.routines.act(
      office,
      {
        ...report,
        op: "enable",
        revision: 1,
        preview,
      },
      start,
    );
  }
  runner.holds.change(runner.holds.employee(office, heldPerson).scope, true, 0);
}

test("the wake check catches up persisted duties once and stops stale duties for review", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const dir = mkdtempSync(join(tmpdir(), "companyos-resume-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "lab.sqlite");
  const initial = new Lab(path);
  try {
    seed(initial);
  } finally {
    initial.db.close();
  }

  const wake = start + 4 * hour;
  t.mock.timers.setTime(wake);
  const reopened = new Lab(path);
  const runner = new Runner(reopened);
  const desk = new OfficeService(new Conversations(runner));
  let paused = true;
  let invocations = 0;
  const execute = () => {
    invocations++;
    throw Error("Duties must not invoke AI");
  };
  const host = serve(
    reopened,
    "fixture",
    "dist",
    () => paused,
    undefined,
    undefined,
    execute,
  );
  const tokenless = serve(
    reopened,
    undefined,
    "dist",
    undefined,
    undefined,
    undefined,
    execute,
  );
  const state = (employee: string) => {
    // checkedAt is the time of reading, not a change to the schedule.
    const { checkedAt, ...routine } = desk.routines.list(office)[employee];
    assert.equal(checkedAt, Date.now());
    return { heartbeat: desk.checks.list(office)[employee], routine };
  };

  try {
    const before = state(person);
    const held = state(heldPerson);
    tokenless.resumeDuties();
    host.resumeDuties();
    assert.deepEqual(state(person), before);

    paused = false;
    host.resumeDuties();
    const caughtUp = state(person);
    assert.match(caughtUp.heartbeat.report, /3 missed checks combined/);
    assert.equal(caughtUp.heartbeat.due, wake + hour);
    assert.equal(caughtUp.routine.history.length, 1);
    assert.equal(caughtUp.routine.history[0].created, wake);
    assert.deepEqual(caughtUp.routine.history[0].snapshot?.slots, [preview[0]]);
    assert.equal(caughtUp.routine.due, preview[1]);
    assert.deepEqual(state(heldPerson), held);

    host.resumeDuties();
    assert.deepEqual(state(person), caughtUp);

    t.mock.timers.setTime(preview[1] + 73 * hour);
    host.resumeDuties();
    const stale = state(person);
    assert.equal(stale.heartbeat.minutes, 0);
    assert.ok(stale.heartbeat.review);
    assert.equal(stale.routine.status, "Review overdue");
    assert.equal(stale.routine.history.length, 2);
    assert.match(stale.routine.history[0].report, /No draft/);
    assert.deepEqual(state(heldPerson), held);

    host.resumeDuties();
    assert.deepEqual(state(person), stale);

    assert.equal(await host.drain(), true);
    runner.holds.change(
      runner.holds.employee(office, heldPerson).scope,
      false,
      1,
    );
    host.resumeDuties();
    assert.deepEqual(state(heldPerson), held);
    assert.equal(invocations, 0);
    assert.equal(runner.list(office).jobs.length, 0);
  } finally {
    await host.drain();
    await tokenless.drain();
    reopened.db.close();
  }
});
