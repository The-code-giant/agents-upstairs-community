import { upcoming, type CalendarRule } from "../operations/calendar.ts";
export const missedReportNotice = "Review overdue. No draft generated.";
export const policies = ["review", "skip", "merge", "replay"] as const;
export type Policy = (typeof policies)[number];
export const policyLabels: Record<Policy, string> = {
  review: "Ask me after a missed day",
  skip: "Skip late reports",
  merge: "Combine missed reports",
  replay: "Replay recent activity",
};
const hour = 3600000;
export function recovery(
  rule: CalendarRule,
  policy: Policy,
  due: number,
  now: number,
) {
  if (now < due) throw Error("The next report is not due.");
  const review = { kind: "review" as const, slots: [due], next: 0 };
  if (now - due >= 72 * hour) return review;
  const slots = [due, ...upcoming(rule, due, 3).filter((at) => at <= now)];
  if (
    slots.length > 3 ||
    (policy === "review" && (now - due >= 24 * hour || slots.length > 1))
  )
    return review;
  const next = upcoming(rule, now, 1)[0];
  const late = slots.filter((at) => now - at >= 15 * 60000);
  if (!late.length || policy === "review")
    return { kind: "current" as const, slots, next };
  return { kind: policy, slots, next, late };
}
export function describeRecovery(result: ReturnType<typeof recovery>) {
  const count = result.slots.length;
  switch (result.kind) {
    case "review":
      return "Stop for your review. No draft will run.";
    case "current":
      return "Create one current report.";
    case "merge":
      return (
        "Combine " +
        count +
        " due date" +
        (count === 1 ? "" : "s") +
        " into one current report."
      );
    case "skip":
      return (
        "Skip " +
        result.late.length +
        " late report" +
        (result.late.length === 1 ? "" : "s") +
        (result.late.length < count ? " and create the on-time report." : ".")
      );
    case "replay":
      return (
        "Show activity for " +
        count +
        " period" +
        (count === 1 ? "" : "s") +
        " in one current report."
      );
  }
}
