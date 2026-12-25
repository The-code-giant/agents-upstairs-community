import { test } from "node:test";
import assert from "node:assert/strict";
import { upcoming } from "../../../server/operations/calendar.ts";
test("Vancouver reports move to the first valid minute after spring gap", () => {
  const schedule = { time: "02:30", zone: "America/Vancouver", days: [0] };
  assert.equal(
    upcoming(schedule, Date.parse("2025-03-09T09:00Z"))[0],
    Date.parse("2025-03-09T10:00Z"),
  );
});
test("New York fall overlap is only due once, even after restart in repeated hour", () => {
  const schedule = { time: "01:30", zone: "America/New_York", days: [0] };
  assert.equal(
    upcoming(schedule, Date.parse("2025-11-02T04:30Z"))[0],
    Date.parse("2025-11-02T05:30Z"),
  );
  assert.equal(
    upcoming(schedule, Date.parse("2025-11-02T06:00Z"))[0],
    Date.parse("2025-11-09T06:30Z"),
  );
});
test("fractional offsets and non-hour gaps work for weekly schedules", () => {
  assert.equal(
    upcoming(
      { time: "08:00", zone: "Asia/Kathmandu", days: [1] },
      Date.parse("2025-03-09T00:00Z"),
    )[0],
    Date.parse("2025-03-10T02:15Z"),
  );
  assert.equal(
    upcoming(
      { time: "02:10", zone: "Australia/Lord_Howe", days: [0] },
      Date.parse("2025-10-04T00:00Z"),
    )[0],
    Date.parse("2025-10-04T15:30Z"),
  );
});
test("invalid recurrence rules fail closed", () => {
  const base = { time: "09:30", zone: "UTC", days: [1] };
  for (const partial of [
    { time: "25:00" },
    { zone: "Mars/Office" },
    { days: [] },
    { days: [1, 1] },
    { days: [8] },
  ])
    assert.throws(() => upcoming({ ...base, ...partial }, 0));
  assert.throws(() => upcoming(base, 0, 11));
});
