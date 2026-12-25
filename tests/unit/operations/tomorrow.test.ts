import { test } from "node:test";
import assert from "node:assert/strict";
import { tomorrow, rehearse } from "../../../src/operations/tomorrow";
import { dateKey } from "../../../src/operations/scheduleWeek";
const hour = 3600000;
test("rehearsal follows local calendar across both clock changes and a skipped date", () => {
  for (const [stamp, length] of [
    ["2026-03-07", 23],
    ["2026-10-31", 25],
  ] as const) {
    const now = Date.parse(stamp + "T14:00Z"),
      zone = "America/New_York";
    const { start, end } = tomorrow(now, zone);
    assert.equal(end - start, length * hour);
    const line = rehearse(
      {
        dutyRows: [
          {
            name: "A",
            person: "a",
            kind: "heartbeat",
            status: "Active",
            reason: "Scheduled",
            due: now + hour,
          },
        ],
        routines: {},
        heartbeats: { a: { minutes: 60 } },
      },
      now,
      zone,
      false,
    ).lines[0];
    assert.equal(line.time, start);
    assert.match(line.note, new RegExp("^" + length + " assignment"));
  }
  const zone = "Pacific/Apia";
  assert.equal(
    dateKey(tomorrow(Date.parse("2011-12-29T20:00Z"), zone).start, zone),
    "2011-12-31",
  );
});
test("a hold wins, returning late uses actual report policy, previews leave inputs intact", () => {
  const now = Date.parse("2026-05-01T09:00Z"),
    due = now + hour;
  const row = {
    name: "A",
    person: "a",
    kind: "report",
    status: "Active",
    reason: "Scheduled",
    due,
  } as const;
  const data: Parameters<typeof rehearse>[0] = {
    dutyRows: [
      row,
      { ...row, kind: "heartbeat", status: "Paused", reason: "Manager paused" },
    ],
    heartbeats: {},
    routines: {
      a: {
        rule: { time: "10:00", days: [5, 6], zone: "UTC" },
        policy: "review",
        hostDates: [due, due + 24 * hour],
      },
    },
  };
  const before = structuredClone(data);
  assert.equal(
    rehearse(data, now, "UTC", false).lines[0].time,
    due + 24 * hour,
  );
  const { lines } = rehearse(data, now, "UTC", true);
  assert(lines[0].attention);
  assert.equal(lines[1].note, "Manager paused");
  assert.equal(lines[1].time, undefined);
  assert.deepEqual(data, before);
  data.routines.a.policy = "skip";
  assert.match(rehearse(data, now, "UTC", true).lines[0].note, /Skip 2/);
});
