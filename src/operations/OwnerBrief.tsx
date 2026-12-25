import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  Inbox,
  RefreshCw,
  Target,
  CalendarClock,
  ListChecks,
} from "lucide-react";
import type { ownerBrief } from "../../server/operations/ownerBrief";
import type { Office } from "../contracts";
import { api } from "../api";
import { workspacePath } from "../app/routes";
import "./ownerBrief.css";

type Brief = ReturnType<typeof ownerBrief>;
export function OwnerBrief({ office }: { office: Office }) {
  const [result, update] = useState<Brief | "error">();
  const [generation, refresh] = useState(0);
  useEffect(() => {
    let pending: AbortController | undefined;
    async function check() {
      pending?.abort();
      const req = new AbortController();
      pending = req;
      update(undefined);
      try {
        const res = await api("/api/" + office + "/owner-brief", {
          signal: AbortSignal.any([req.signal, AbortSignal.timeout(10000)]),
          cache: "no-store",
        });
        if (!res.ok) throw Error();
        const data: Brief = await res.json();
        if (!req.signal.aborted) update(data);
      } catch {
        if (!req.signal.aborted) update("error");
      }
    }
    const focus = () => {
      if (!document.hidden) void check();
    };
    void check();
    window.addEventListener("focus", focus);
    return () => {
      pending?.abort();
      window.removeEventListener("focus", focus);
    };
  }, [office, generation]);
  const brief = result && result !== "error" ? result : undefined;
  const sales =
    brief && typeof brief.sales === "object" ? brief.sales : undefined;
  const items = brief
    ? [
        {
          page: 13,
          key: "replies",
          title: "Sales replies",
          count: sales?.replies,
          icon: Inbox,
        },
        {
          page: 6,
          key: "reports",
          title: "Reports to read",
          count: brief.pendingReports,
          icon: Inbox,
        },
        {
          page: 6,
          key: "staffing",
          title: "Assignments needing help",
          count: brief.staffing,
          icon: ListChecks,
        },
        {
          page: 6,
          key: "workflows",
          title: "Workflow reviews",
          count: brief.workflows,
          icon: ListChecks,
        },
        {
          page: 6,
          key: "goals",
          title: "Goals to review",
          count: brief.due,
          icon: Target,
        },
        {
          page: 6,
          key: "checks",
          title: "Missed checks",
          count: brief.reports + brief.heartbeats,
          icon: CalendarClock,
        },
        {
          page: 13,
          key: "decisions",
          title: "Sales fit checks",
          count: sales?.decisions,
          icon: ListChecks,
        },
      ].filter((i) => i.count)
    : [];
  return (
    <section className="ownerBrief" aria-label="Other company reviews">
      <header>
        <strong>Other reviews</strong>
        <button
          type="button"
          onClick={() => refresh((n) => n + 1)}
          disabled={!result}
          aria-label="Refresh company reviews"
        >
          <RefreshCw size={14} />
          Refresh
        </button>
      </header>
      {!result ? (
        <p role="status">Checking local records…</p>
      ) : result === "error" ? (
        <p role="alert">
          Couldn’t check company reviews. Refresh to try again.
        </p>
      ) : (
        <>
          {items.map(({ key, page, count, title, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                history.pushState(
                  null,
                  "",
                  workspacePath(office, page) + "?review=" + key,
                );
                window.dispatchEvent(new PopStateEvent("popstate"));
              }}
            >
              <Icon size={17} />
              <span>{title}</span>
              <b>{count}</b>
              <ArrowUpRight size={15} />
            </button>
          ))}
          {!items.length && (
            <p>
              {sales
                ? "No reports, workflows, goals, missed checks or sales items need review."
                : "No reports, workflows, goals or missed checks need review."}
            </p>
          )}
          {result.sales === "disabled" && <p>Sales research is off.</p>}
          {result.sales === "unavailable" && (
            <p role="alert">Sales counts unavailable. Refresh to retry.</p>
          )}
          <small>
            Local records ·{" "}
            {new Date(result.checked).toLocaleString(undefined, {
              dateStyle: "short",
              timeStyle: "short",
            })}
          </small>
        </>
      )}
    </section>
  );
}
