import { reviewCount } from "./workflowReviews.ts";
import { staffingCount } from "../team/staffingRecovery.ts";
import type { OfficeService } from "./officeService.ts";
import type { Office } from "../../src/contracts.ts";
import { candidateRows } from "../../plugins/prospects/prospects.ts";
import { goalDue, missedHeartbeat } from "../../src/operations/reviewRules.ts";

export function ownerBrief(desk: OfficeService, o: Office) {
  const db = desk.c.r.db;
  db.exec("SAVEPOINT owner_brief");
  try {
    const live = new Set(desk.c.people(o).map((p) => p.id));
    const { goals, today } = desk.companyGoals.view(o, []);
    const due = goals.filter((g) => goalDue(g, today)).length;
    const reports = db
      .prepare(
        "SELECT person FROM report_schedules WHERE office=? AND status='Review overdue'",
      )
      .all(o)
      .filter((r) => live.has(String(r.person))).length;
    const checks = desk.checks.list(o);
    const heartbeats = [...live].filter((id) =>
      missedHeartbeat(checks[id]),
    ).length;
    const sales = () => {
      try {
        if (
          !db
            .prepare(
              "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sales_grant'",
            )
            .get() ||
          !db.prepare("SELECT 1 FROM sales_grant WHERE office=?").get(o)
        )
          return "disabled" as const;
        const rows = candidateRows(db, o);
        return {
          replies: rows.filter((r) => r.pending).length,
          decisions: rows.filter((r) => r.decision).length,
        };
      } catch {
        return "unavailable" as const;
      }
    };
    return {
      checked: Date.now(),
      due,
      reports,
      heartbeats,
      staffing: staffingCount(db,o),
      pendingReports: desk.routines.pendingCount(o),
      workflows: reviewCount(desk.c.r, o),
      sales: sales(),
    };
  } finally {
    db.exec("ROLLBACK TO owner_brief; RELEASE owner_brief");
  }
}
