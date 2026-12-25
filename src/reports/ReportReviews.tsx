import { ReportFilter } from "./ReportFilter";
import { useRef, useState } from "react";
import type { OfficeService } from "../../server/operations/officeService";
import { ReportEvidence } from "./ReportSchedule";
import "./reports.css";
type Desk = ReturnType<OfficeService["view"]>;
export function ReportReviews({
  data,
  busy,
  send,
}: {
  data: Desk;
  busy: boolean;
  send: (a?: object) => Promise<Desk | undefined>;
}) {
  const direct =
    new URLSearchParams(location.search).get("review") === "reports";
  const [open, toggle] = useState(direct);
  const [employee, select] = useState("");
  const [limit, more] = useState(5);
  const [message, say] = useState("");
  const heading = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const rows = [
    ...Object.values(data.routines).flatMap((s) =>
      s.history.filter((r) => !r.reviewed),
    ),
    ...data.detachedReports,
  ].sort((a, b) => a.created - b.created || a.id - b.id);
  const names = new Map(
    [...data.former, ...data.people].map((p) => [p.id, p.name]),
  );
  const shown = employee ? rows.filter((r) => r.person === employee) : rows;
  if (!direct && !rows.length && !open) return null;
  return (
    <section
      className="reportInbox reportSchedule"
      aria-label="Reports to read"
    >
      <button
        type="button"
        className="reportHeading"
        ref={heading}
        aria-expanded={open}
        onClick={() => toggle(!open)}
      >
        Reports to read · {rows.length} {open ? "−" : "+"}
      </button>
      {open && (
        <>
          {(rows.length > 1 || employee) && (
            <ReportFilter
              names={names}
              rows={rows}
              value={employee}
              onChange={(id) => {
                select(id);
                more(5);
                say("");
              }}
            />
          )}
          <div role="status">
            {message} {!rows.length && "No reports waiting for review."}
          </div>
          {shown.slice(0, limit).map((r) => {
            const current = data.people.find((p) => p.id === r.person);
            const former = data.former.find((p) => p.id === r.person);
            return (
              <details key={r.id}>
                <summary>
                  {current?.name ?? (former?.name ?? "Employee") + " (former)"}{" "}
                  · {r.report.split("\n")[0].slice(0, 100)} ·{" "}
                  {new Date(r.created).toLocaleDateString()}
                </summary>
                <article>
                  <ReportEvidence r={r} />
                  {!data.routines[r.person] && (
                    <small>Original schedule removed.</small>
                  )}
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={async () => {
                      if (pending.current) return;
                      pending.current = true;
                      say("");
                      try {
                        const result = await send({
                          kind: "routine",
                          op: "review",
                          person: r.person,
                          revision: data.routines[r.person]?.revision ?? 0,
                          receipt: r.id,
                        });
                        if (
                          result &&
                          ![
                            ...(result.routines[r.person]?.history ?? []),
                            ...result.detachedReports,
                          ].some((item) => item.id === r.id && !item.reviewed)
                        )
                          say("Marked reviewed.");
                        else {
                          say(
                            "Couldn’t confirm this review. Checking the latest reports.",
                          );
                          await send();
                        }
                      } catch {
                        say(
                          "Couldn’t confirm this review. Refresh the page before trying again.",
                        );
                      } finally {
                        pending.current = false;
                        heading.current?.focus();
                      }
                    }}
                  >
                    Mark reviewed
                  </button>
                </article>
              </details>
            );
          })}
          {shown.length > limit && (
            <button
              className="btn"
              type="button"
              onClick={() => more(limit + 5)}
            >
              Show more reports
            </button>
          )}
        </>
      )}
    </section>
  );
}
