import { policies, type Policy } from "./reportRecovery.ts";
import type { CalendarRule } from "../operations/calendar.ts";

export type DraftCadence =
  { minutes: number } | (CalendarRule & { policy: Policy });
export const cadenceFields = [
  "time",
  "days",
  "zone",
  "policy",
  "minutes",
] as const;
export function readCadence(
  d: Record<string, unknown>,
): DraftCadence | undefined {
  const has = (k: string) => Object.hasOwn(d, k);
  const count = cadenceFields.filter(has).length;
  if (!count) return; // Existing event-only v1 duties stay inert.
  if (d.trigger === "heartbeat") {
    if (
      count !== 1 ||
      !(d.minutes === 15 || d.minutes === 60 || d.minutes === 240)
    )
      throw Error("Choose a heartbeat of 15, 60 or 240 minutes.");
    return { minutes: d.minutes };
  }
  if (d.trigger === "assignment-report") {
    const { zone, time, days, policy } = d;
    if (
      count !== 4 ||
      typeof time !== "string" ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
      typeof zone !== "string" ||
      zone.length > 80 ||
      !/^([A-Za-z][A-Za-z0-9_+-]*)(\/[A-Za-z0-9_+-]+)*$/.test(zone) ||
      !Array.isArray(days) ||
      !days.length ||
      days.length > 7 ||
      new Set(days).size !== days.length ||
      days.some((x) => !Number.isInteger(x) || x < 0 || x > 6) ||
      !policies.includes(policy as Policy)
    )
      throw Error(
        "Check report time, weekdays, time zone and missed report policy.",
      );
    let canonical: string;
    try {
      canonical = new Intl.DateTimeFormat("en", {
        timeZone: zone,
      }).resolvedOptions().timeZone;
    } catch {
      throw Error("Choose a supported time zone.");
    }
    if (
      canonical.toLowerCase() !== zone.toLowerCase() &&
      zone !== "UTC" &&
      !Intl.supportedValuesOf("timeZone").includes(zone)
    )
      throw Error("Choose a canonical time zone.");
    return { zone, time, days: [...days], policy: policy as Policy };
  }
  if (count) throw Error("Unknown routine settings.");
}
