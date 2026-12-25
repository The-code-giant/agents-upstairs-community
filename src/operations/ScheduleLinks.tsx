import { useState } from "react";
import type { Row } from "./dutyLookup";
const PAGE_SIZE = 3;

const formatPlannedDue = (due: number) =>
  new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(due));

export function ScheduleLinks({
  rows,
  visit,
}: {
  rows: Row[];
  visit: (row: Row) => void;
}) {
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  if (rows.length === 0) {
    return (
      <section className="scheduleLinks" aria-label="Employee schedule links">
        <p role="status">No matching routines.</p>
      </section>
    );
  }

  const visibleRows = rows.slice(0, visibleCount);
  const remaining = rows.length - visibleRows.length;
  const nextBatch = Math.min(PAGE_SIZE, remaining);

  return (
    <section className="scheduleLinks" aria-label="Employee schedule links">
      <strong>Open in Automations</strong>
      <ul>
        {visibleRows.map((row) => {
          const dueDate =
            row.status === "Active" &&
            typeof row.due === "number" &&
            Number.isFinite(row.due)
              ? new Date(row.due)
              : null;

          return (
            <li key={`${row.person}-${row.kind}`}>
              <button type="button" onClick={() => visit(row)}>
                <strong>
                  {row.name} ·{" "}
                  {row.kind === "heartbeat" ? "Heartbeat" : "Report"} ↗
                </strong>
                <span>{row.reason}</span>
                {dueDate && (
                  <small>
                    Planned ·{" "}
                    <time dateTime={dueDate.toISOString()}>
                      {formatPlannedDue(dueDate.getTime())}
                    </time>
                  </small>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {remaining > 0 && (
        <button
          type="button"
          onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
        >
          Show {nextBatch} more ({remaining} remaining)
        </button>
      )}
    </section>
  );
}
