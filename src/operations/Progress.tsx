import { useState, useEffect } from "react";
import { api } from "../api";
import type { progress } from "../../server/projects/progress";
import type { Office } from "../contracts";
import {
  Activity,
  ArrowUpRight,
  CheckCircle2,
  ShieldCheck,
} from "lucide-react";
type Report = ReturnType<typeof progress>;
const fmt = (n: number) => n.toLocaleString();
export function Progress({
  open,
  tick,
}: {
  open: (o: Office) => void;
  tick: number;
}) {
  const [data, update] = useState<Report>();
  const [error, show] = useState("");
  useEffect(() => {
    const signal = new AbortController();
    let timer: number;
    const refresh = async () => {
      try {
        const response = await api("/api/progress", { signal: signal.signal });
        if (!response.ok)
          throw Error(
            response.status === 423
              ? "Workspace paused. Resume from the Mac menu."
              : "Cannot read progress.",
          );
        update(await response.json());
        show("");
      } catch (e) {
        if (!signal.signal.aborted)
          show(e instanceof Error ? e.message : "Reconnecting");
      } finally {
        if (!signal.signal.aborted)
          timer = window.setTimeout(refresh, document.hidden ? 30000 : 5000);
      }
    };
    void refresh();
    return () => {
      signal.abort();
      clearTimeout(timer);
    };
  }, [tick]);
  if (!data) return <p role="status">{error || "Checking workspace…"}</p>;
  const connected = data.businesses.filter((x) => x.source);
  const available = Math.max(
    0,
    data.tokenCap - data.personalReserve - data.reserved - data.reported,
  );
  return (
    <>
      {error && (
        <p role="alert" className="notice">
          {error} · Showing last available results
        </p>
      )}
      <section className="stats">
        {[
          [
            "CRM monitoring",
            connected.filter(
              (x) => x.enabled && x.success && data.at - x.success < 2100000,
            ).length +
              " / " +
              connected.length,
            "Successful read in 35 min",
          ],
          ["Codex attempts", data.used + " / " + data.cap, "Rolling 24 hours"],
          [
            "Reported tokens",
            data.unknown && !data.knownAttempts && !data.reported
              ? "Unknown"
              : fmt(data.reported),
            fmt(data.reserved) + " held for unknown usage",
          ],
          [
            "Tokens available",
            fmt(available),
            available < 24000 || data.used >= data.cap
              ? "Local checks continue"
              : "24,000 reserved per call",
          ],
        ].map(([title, value, detail]) => (
          <div key={title}>
            <small>{title}</small>
            <b>{value}</b>
            <small>{detail}</small>
          </div>
        ))}
      </section>
      {data.hosted && (
        <section className="panel progress">
          <div className="top">
            <h2>Team insights</h2>
            <span className="tag">Pro</span>
          </div>
          {data.insights ? (
            data.insights.length ? (
              data.insights.map((row) => (
                <p className="progressrow" key={row.office + row.employee}>
                  <span>
                    {row.employee}
                    <small>
                      {row.accepted} accepted · {row.rejected} rejected ·{" "}
                      {row.calls} attempts
                    </small>
                  </span>
                </p>
              ))
            ) : (
              <p className="empty">No completed assignments yet.</p>
            )
          ) : (
            <p className="empty">
              A Pro subscription is required for team insights. Community tools
              remain available.
            </p>
          )}
        </section>
      )}
      {data.analytics && (
        <section className="panel">
          <div className="top">
            <h2>
              Website · {data.businesses.find((b) => b.id === "studio")?.name}
            </h2>
            <small>
              90 days · {data.analytics.via} snapshot ·{" "}
              {new Date(data.analytics.at).toLocaleDateString()}
            </small>
          </div>
          <div className="stats">
            {["Active users", "Events", "Views", "Key events"].map((k, i) => (
              <div key={k}>
                <small>{k}</small>
                <b>{data.analytics!.metrics[i]}</b>
              </div>
            ))}
          </div>
        </section>
      )}
      <section className="panel progress">
        <div className="top">
          <h2>
            <Activity />
            Pipeline monitor
          </h2>
          <small>Updated {new Date(data.at).toLocaleTimeString()}</small>
        </div>
        {connected.map((b) => (
          <button key={b.id} className="progressrow" onClick={() => open(b.id)}>
            <span>
              {b.source}
              <small>
                {b.total ?? "—"} leads ·{" "}
                {b.success
                  ? "Last read " + new Date(b.success).toLocaleString()
                  : "Waiting for first read"}
              </small>
            </span>
            <span className="tag">
              {!b.enabled
                ? "Paused"
                : !b.checked || data.at - b.checked > 2100000
                  ? "Check service"
                  : b.state}
            </span>
            <ArrowUpRight />
          </button>
        ))}
        {!connected.length && (
          <p className="empty">No CRM monitors in this workspace.</p>
        )}
      </section>
      <section className="panel progress">
        <div className="top">
          <h2>
            <ShieldCheck />
            Build verification
          </h2>
          <small>
            {data.checks.filter((c) => c.state === "Passed").length} passed
          </small>
        </div>
        {data.checks.map((c) => (
          <div key={String(c.name)} className="progressrow">
            <span>
              {String(c.name)}
              <small>
                {String(c.revision)} ·{" "}
                {new Date(Number(c.started)).toLocaleString()}
              </small>
            </span>
            <span className="tag">
              {!c.finished && data.at - Number(c.started) > 900000
                ? "Check process"
                : String(c.state)}
            </span>
            {c.state === "Passed" ? <CheckCircle2 /> : <Activity />}
          </div>
        ))}
        {!data.checks.length && (
          <p className="empty">No verification run recorded yet.</p>
        )}
      </section>
      <section className="panel progress">
        <div className="top">
          <h2>Recent assignments</h2>
          <small>Across all businesses</small>
        </div>
        {data.tasks.map((t) => (
          <button
            className="progressrow"
            key={t.id}
            onClick={() => open(t.office)}
          >
            <span>
              {t.title.length > 140
                ? t.title.slice(0, 140).trimEnd() + "…"
                : t.title}
              <small>
                {data.businesses.find((x) => x.id === t.office)?.name} ·{" "}
                {t.source} · {new Date(t.created).toLocaleString()} · {t.calls}{" "}
                attempts
              </small>
            </span>
            <span className="tag">{t.state}</span>
            <ArrowUpRight />
          </button>
        ))}
        <details>
          <summary>Activity log · latest 20</summary>
          {data.audit.map((x) => (
            <p className="progressrow" key={String(x.seq)}>
              <span>
                {String(x.office)} · {String(x.actor)} · {String(x.action)}
                <small>
                  {new Date(Number(x.at)).toLocaleString()} ·{" "}
                  {String(x.ref ?? "")}
                </small>
              </span>
            </p>
          ))}
        </details>
        {!data.tasks.length && <p className="empty">No assignments yet.</p>}
      </section>
    </>
  );
}
