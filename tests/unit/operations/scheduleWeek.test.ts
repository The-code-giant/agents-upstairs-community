import { yearOffsets } from "../../../server/operations/calendar.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { draftWeek, scheduleWeek, weekSlots } from "../../../src/operations/scheduleWeek.ts";
test("viewing weeks cross year and weekday boundaries in local time", () => {
  const now = Date.parse("2027-01-04T01:00Z");
  assert.equal(scheduleWeek(now, "America/Vancouver", 0)[0], "2026-12-28");
  assert.equal(scheduleWeek(now, "America/Vancouver", 1)[0], "2027-01-04");
  assert.equal(scheduleWeek(now, "Pacific/Kiritimati", 0)[0], "2027-01-04");
});
test("Sunday spring gap and autumn repeat project once at actual host time", () => {
  const zone = "America/Los_Angeles";
  for (const [day, time, iso] of [
    ["2026-03-08", "02:30", "2026-03-08T10:00:00.000Z"],
    ["2026-11-01", "01:30", "2026-11-01T08:30:00.000Z"],
  ]) {
    const days = scheduleWeek(Date.parse(day + "T12:00Z"), zone, 0);
    const slots = weekSlots({ zone, time, days: [0] }, days, zone, 0);
    assert.deepEqual(slots, [{ key: day, time: Date.parse(iso) }]);
    assert.deepEqual(
      weekSlots({ zone, time, days: [0] }, days, zone, slots[0].time),
      [],
    );
  }
});
test("mixed zones include both ends of a full seven day week", () => {
  for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
    const days = scheduleWeek(Date.parse("2026-12-31T00:00Z"), zone, 0);
    const rule = { zone: "UTC", days: [0, 1, 2, 3, 4, 5, 6], time: "10:00" };
    assert.deepEqual(
      weekSlots(rule, days, zone, 0).map((x) => x.key),
      days,
    );
    assert.deepEqual(weekSlots({ ...rule, time: "" }, days, zone, 0), []);
  }
});

test("a summer agreement can conceal a different winter offset", () => {
  const summer = Date.parse("2025-07-07T12:00:00Z");
  const a = yearOffsets("America/Los_Angeles", summer);
  const b = yearOffsets("America/Phoenix", summer);
  assert.equal(a.split(";")[0], b.split(";")[0]);
  assert.notEqual(a, b);
  assert.equal(b, "0=-420;");
});
import { reportWindow } from "../../../server/operations/calendar.ts";
test("gaps and repeated clocks cannot reopen or duplicate a shift", () => {
  const zone = "America/New_York";
  const check = (start: string, end: string, at: string) =>
    reportWindow(zone, { start, end }, Date.parse(at));
  assert.equal(
    check("02:15", "02:45", "2026-03-08T06:55Z").start,
    Date.parse("2026-03-09T06:15Z"),
  );
  assert.equal(check("02:15", "04:00", "2026-03-08T07:00Z").open, true);
  assert.equal(check("22:00", "01:30", "2026-11-01T05:29Z").open, true);
  assert.equal(check("22:00", "01:30", "2026-11-01T06:01Z").open, false);
  assert.equal(
    check("22:00", "02:30", "2026-11-01T06:01Z").start,
    Date.parse("2026-11-01T02:00Z"),
  );
});
test("draft week follows the next local report across year and DST boundaries",()=>{
  const rule = {zone:"America/Los_Angeles",time:"09:00",days:[1]};
  for (const iso of ["2026-12-31T22:00Z","2026-03-08T21:00Z","2026-11-01T22:00Z"]) {
    const now = Date.parse(iso);
    const preview = draftWeek(rule, now);
    assert.equal(preview?.offset,1);
    assert.equal(weekSlots(rule,scheduleWeek(now,rule.zone,1),rule.zone,now)[0].time,preview?.next);
  }
  const now = Date.parse("2026-12-14T16:59Z");
  assert.equal(draftWeek(rule,now)?.offset,0);
  assert.equal(draftWeek(rule,now+60000)?.offset,1);
  assert.equal(draftWeek({...rule,days:[]},now),undefined);
  assert.equal(draftWeek({...rule,time:""},now),undefined);
  assert.equal(draftWeek({...rule,zone:"Invalid/Zone"},now),undefined);
});
test("Vancouver preview changes weeks at the local Monday report time",()=>{
  const rule = {zone:"America/Vancouver",time:"09:00",days:[1]};
  const preview=draftWeek(rule,Date.parse("2026-12-13T20:00Z"))!;
  assert.equal(new Date(preview.next).toLocaleTimeString("en-GB",{timeZone:rule.zone}),"09:00:00");
  assert.equal(draftWeek(rule,preview.next-60000)?.offset,0);
  assert.equal(draftWeek(rule,preview.next)?.offset,1);
});
