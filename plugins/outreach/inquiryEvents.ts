import type { DatabaseSync } from "node:sqlite";
import type { Office } from "../../src/contracts.ts";

// Called inside the sales transaction. Store counts only, never contacts or message text.
export function inquiryEvent(db: DatabaseSync, o: Office, disable = false) {
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='report_schedules'",
      )
      .get()
  )
    return;
  const where =
    " WHERE office=? AND status='Scheduled' AND json_extract(rule,'$.inquiries')=1";
  if (disable) {
    db.prepare(
      "UPDATE report_schedules SET status='Paused',due=0,revision=revision+1" +
        where,
    ).run(o);
  } else {
    db.prepare(
      `UPDATE report_schedules SET rule=json_set(rule,
 '$.pendingReplies',coalesce(json_extract(rule,'$.pendingReplies'),0)+1,
 '$.digestReplies',coalesce(json_extract(rule,'$.digestReplies'),0)+1)` + where,
    ).run(o);
  }
}
export function salesAvailable(db: DatabaseSync, o: Office) {
  return (
    !!db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sales_grant'",
      )
      .get() && !!db.prepare("SELECT 1 FROM sales_grant WHERE office=?").get(o)
  );
}
export function inquirySummary(
  db: DatabaseSync,
  o: Office,
  n: number,
  arrival: boolean,
) {
  if (!salesAvailable(db, o))
    throw Error("Enable Sales in this company before reviewing inquiries.");
  const row = db
    .prepare(
      `SELECT count(*) AS waiting, count(CASE WHEN json_extract(s.body,'$.category') IS NULL THEN 1 END) AS unclassified
 FROM prospects p LEFT JOIN sales_state s USING(office,domain)
 WHERE p.office=? AND json_extract(p.body,'$.history')='replied' AND coalesce(json_extract(s.body,'$.closed'),0)=0`,
    )
    .get(o)!;
  return [
    (arrival ? "Inquiry review" : "Inquiry digest") +
      " · " +
      n +
      " new " +
      (n === 1 ? "reply" : "replies") +
      (arrival ? "" : " since activation or the last digest"),
    row.waiting + " open · " + row.unclassified + " unclassified",
    Number(row.unclassified)
      ? "Check unclassified replies in Sales first."
      : Number(row.waiting)
        ? "Review outstanding replies in Sales."
        : "No open replies need attention.",
  ].join("\n");
}
