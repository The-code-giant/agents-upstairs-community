export const dutySnapshot = "Schedule snapshot";
export type Row = {
  person: string;
  name: string;
  kind: "heartbeat" | "report";
  status: "Active" | "Paused" | "Needs attention" | "Draft";
  reason: string;
  due?: number;
};
export function dutyQuery(text: string) {
  const q = text
    .trim()
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[?.!]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (
    /^(?:what(?: is|'s) scheduled|what (?:do we|do you) have scheduled|(?:show|list)(?: me)? (?:my |our |your |the )?(?:schedules?|routines|automations)|(?:schedule|routine|automation) status)$/.test(
      q,
    )
  )
    return "all";
  if (
    /^(?:what|which) (?:routines|automations|schedules|checks) (?:are |were )?(?:overdue|missed|need review|need attention)$/.test(
      q,
    ) ||
    /^(?:show (?:me )?)?missed checks$/.test(q)
  )
    return "Needs attention";
  if (
    /^(?:what|which) (?:routines|automations|schedules|checks) are paused$/.test(
      q,
    )
  )
    return "Paused";
  if (
    /^(?:what|which) (?:routines|automations|schedules|checks) are active$/.test(
      q,
    )
  )
    return "Active";
  if (
    /^(?:show (?:me )?)?(?:our |my |your )?heartbeats(?: status)?$|^heartbeat status$/.test(
      q,
    )
  )
    return "heartbeat";
  if (/^(?:show (?:me )?)?(?:our |my |your )?scheduled reports$/.test(q))
    return "report";
}
export function matchingDuties(
  rows: Row[],
  question: string,
  speaker: { id: string; role: string },
) {
  const filter = dutyQuery(question);
  return rows.filter(
    (r) =>
      (speaker.role === "Manager" || r.person === speaker.id) &&
      (filter === "all" || r.status === filter || r.kind === filter),
  );
}
export function dutyReply(rows: Row[]) {
  if (!rows.length)
    return "No matching reports or heartbeats in this schedule.";
  const totals = (
    ["Needs attention", "Paused", "Active", "Draft"] as const
  ).flatMap((status) => {
    const n = rows.filter((r) => r.status === status).length;
    if (!n) return [];
    if (status === "Needs attention")
      return [n === 1 ? "1 needs attention" : n + " need attention"];
    return [
      n +
        " " +
        status.toLowerCase() +
        (status === "Draft" && n !== 1 ? "s" : ""),
    ];
  });
  const first = rows[0];
  return (
    totals.join(" · ") +
    "\n" +
    first.name +
    " · " +
    (first.kind === "heartbeat" ? "Heartbeat" : "Report") +
    " · " +
    first.reason
  );
}
