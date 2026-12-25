import type { Office } from "../../src/contracts.ts";
import type { Row } from "../../src/operations/dutyLookup.ts";
import type { OfficeService } from "./officeService.ts";

export function dutyRows(
  desk: OfficeService,
  o: Office,
  checks = desk.checks.list(o),
) {
  const r = desk.c.r;
  const paused = desk.paused() || r.holds.state(o).held;
  const reports = new Map(
    r.db
      .prepare(
        "SELECT person,status,due FROM report_schedules WHERE office=? AND status NOT IN ('Archived','Employee inactive')",
      )
      .all(o)
      .map((row) => [String(row.person), row]),
  );
  const rows: Row[] = [];
  for (const { id: person, name } of desk.c.people(o)) {
    const report = reports.get(person),
      h = checks[person];
    if (!report && !h?.minutes && !h?.review) continue;
    const employee = r.holds.employee(o, person).held;
    function add(kind: Row["kind"], saved: string, due: number) {
      const reason =
        saved === "Review overdue"
          ? "Review missed checks"
          : saved === "Draft"
            ? "Draft only"
            : saved !== "Scheduled"
              ? "Schedule paused"
              : r.holds.recovery.blocked(o, kind, person)
                ? "Held in Run controls"
                : paused
                  ? "Office paused"
                  : kind === "heartbeat" && h?.delegation?.paused
                    ? "Manager paused"
                    : employee
                      ? "Employee paused"
                      : "Scheduled";
      const status =
        reason === "Scheduled"
          ? "Active"
          : saved === "Review overdue"
            ? "Needs attention"
            : saved === "Draft"
              ? "Draft"
              : "Paused";
      rows.push({
        person,
        name,
        kind,
        status,
        reason,
        ...(status === "Active" && due > 0 ? { due } : {}),
      });
    }
    if (report) add("report", String(report.status), Number(report.due));
    if (h?.minutes || h?.review)
      add("heartbeat", h.review ? "Review overdue" : "Scheduled", h.due);
  }
  const rank = { "Needs attention": 0, Paused: 1, Active: 2, Draft: 3 };
  return rows.sort(
    (a, b) =>
      rank[a.status] - rank[b.status] ||
      (a.due ?? 0) - (b.due ?? 0) ||
      a.name.localeCompare(b.name),
  );
}
