import { upcoming, type CalendarRule } from "../../server/operations/calendar.ts";

const day = 86400000;
export function dateKey(epoch: number, zone: string) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(epoch);
}
// UTC numbers below represent calendar labels, not instants of local midnight.
export function scheduleWeek(now: number, zone: string, offset: number) {
  const label = Date.parse(dateKey(now, zone) + "T00:00:00Z");
  const monday =
    label + day * (offset * 7 - ((new Date(label).getUTCDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) =>
    new Date(monday + i * day).toISOString().slice(0, 10),
  );
}
export function weekSlots(
  rule: CalendarRule,
  days: string[],
  zone: string,
  after: number,
) {
  if (!rule.days.length || !rule.time) return [];
  // Start before midnight even for UTC+14. Resolve actual times in the rule's
  // zone first, then group by the viewer's week (including offset changes).
  const start = Date.parse(days[0] + "T00:00:00Z") - day;
  return upcoming(rule, start, 10).flatMap((time) => {
    const key = dateKey(time, zone);
    return time > after && days.includes(key) ? [{ key, time }] : [];
  });
}

// Compare local Monday labels rather than elapsed hours across DST.
export function draftWeek(rule: CalendarRule, now: number) {
  if (!rule.days.length || !rule.time) return;
  try {
    const next = upcoming(rule, now, 1)[0];
    if (next === undefined) return;
    const monday = (at: number) => Date.parse(scheduleWeek(at, rule.zone, 0)[0]);
    return { next, offset: (monday(next) - monday(now)) / (7 * day) };
  } catch {
    return;
  }
}
