import { dateKey } from "./scheduleWeek";
import {
  describeRecovery,
  recovery,
  type Policy,
} from "../../server/reports/reportRecovery";
import type { CalendarRule } from "../../server/operations/calendar";
import type { Row } from "./dutyLookup";
const hour = 3600000;
export function tomorrow(now: number, zone: string) {
  function boundary(at: number) {
    const key = dateKey(at, zone);
    let lo = at,
      hi = at + hour;
    while (dateKey(hi, zone) <= key) {
      lo = hi;
      hi += hour;
    }
    while (hi - lo > 1) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (dateKey(mid, zone) > key) hi = mid;
      else lo = mid;
    }
    return hi;
  }
  const start = boundary(Math.floor(now));
  return { start, end: boundary(start) };
}
type Saved = {
  dutyRows: Row[];
  routines: Record<
    string,
    { rule: CalendarRule; policy: Policy; hostDates: number[] }
  >;
  heartbeats: Record<string, { minutes: number; delegation?: unknown }>;
};
export function rehearse(
  data: Saved,
  now: number,
  zone: string,
  offline: boolean,
) {
  const { start, end } = tomorrow(now, zone);
  const tick = offline ? end - 1 : now;
  const lines = data.dutyRows
    .map((row) => {
      const { person, due } = row;
      const result = (note: string, time?: number, attention = false) => ({
        row,
        note,
        time,
        attention,
      });
      if (row.status !== "Active")
        return result(row.reason, undefined, row.status === "Needs attention");
      if (!due) return result("Check the saved time.", undefined, true);
      if (due >= end) return result("Next due after tomorrow.");
      if (row.kind === "report") {
        const r = data.routines[person];
        if (!r) return result("Refresh the schedule.", undefined, true);
        if (due <= tick) {
          const decision = recovery(r.rule, r.policy, due, tick);
          return result(
            (offline ? "" : "Already due. ") + describeRecovery(decision),
            offline ? tick : due,
            decision.kind === "review",
          );
        }
        const times = r.hostDates.filter((at) => at >= start && at < end);
        return times.length
          ? result(
              times.length === 1
                ? "Prepare an internal report."
                : "Two report times fall on this date.",
              times[0],
            )
          : result("No report due tomorrow.");
      }
      const h = data.heartbeats[person];
      if (!h?.minutes) return result("Refresh the heartbeat.", undefined, true);
      const period = h.minutes * 60000;
      if (tick - due >= 24 * hour)
        return result(
          "Review missed checks before restarting.",
          offline ? tick : due,
          true,
        );
      if (offline)
        return result("Check once on return. Combine any missed checks.", tick);
      if (h.delegation)
        return result(
          "Manager adjusts after each check. Next saved time shown.",
          due,
        );
      const first =
        due + Math.max(0, Math.ceil((start - due) / period)) * period;
      if (first >= end) return result("No checks due tomorrow.");
      const n = Math.ceil((end - first) / period);
      return result(
        n +
          " assignment check" +
          (n === 1 ? "" : "s") +
          " · every " +
          h.minutes +
          " min",
        first,
      );
    })
    .sort(
      (a, b) =>
        Number(b.attention) - Number(a.attention) ||
        (a.time ?? Infinity) - (b.time ?? Infinity),
    );
  return { start, lines };
}
