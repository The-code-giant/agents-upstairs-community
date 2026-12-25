import {BackupPanel} from "../recovery/BackupPanel";
import { useEffect, useState, useRef, useLayoutEffect } from "react";
import {
  Activity,
  ChartColumn,
  Server,
  Plug,
  Clock,
  FileCheck,
  Settings,
  Sparkles,
  Users,
  RefreshCw,
} from "lucide-react";
import { api } from "../api";
import type { Office } from "../contracts";
import type { usageOverview } from "../../server/runtime/usageOverview";
import { Face } from "../office/Face";
import { quotaHelp } from "./Connection";
import { workspacePath, visitProfile } from "../app/routes";
import { usePanelWidths } from "../app/PanelWidths";
import "./usageOverview.css";

type Data = ReturnType<typeof usageOverview>;
type Task = Data["tasks"][number];
function settingsDifference(
  defaults: NonNullable<Task["defaults"]>,
  a: Task["attempts"][number],
) {
  const values = { model: a.requested, effort: a.effort, priority: a.priority };
  const changes = (["model", "effort", "priority"] as const).filter(
    (k) => values[k] && values[k] !== defaults[k],
  );
  return changes.length
    ? "Task overrides · " + changes.join(", ")
    : Object.values(values).every(Boolean)
      ? "Matches original profile"
      : "Override details unavailable";
}
const sources = {
  provider: "Provider",
  local: "Local",
  practice: "Practice",
  verified: "Owner verified",
  unclassified: "Unclassified",
};
const keys = Object.keys(sources) as (keyof typeof sources)[];
const fmt = (n: number) => n.toLocaleString();
const stamp = (n: number) =>
  new Date(n).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
const tick = (at: number) =>
  new Date(at).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
const total = (b: Data["bins"][number]) => keys.reduce((v, k) => v + b[k], 0);
export function UsageOverview({
  office,
  open,
}: {
  office: Office;
  open: (n: number) => void;
}) {
  const panels = usePanelWidths("usage-" + office, [20, 70]);
  const [d, set] = useState<Data>();
  const graph = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (graph.current) graph.current.scrollLeft = graph.current.scrollWidth;
  }, [d]);
  const [person, select] = useState("");
  const [request, load] = useState<{page:number; days:Data["days"]; end?:number}>({ page: 0, days: 1 });
  const [error, fail] = useState(false);
  const [busy, lock] = useState(true);
  const [hour, inspect] = useState<number>();
  useEffect(() => {
    const abort = new AbortController();
    lock(true);
    fail(false);
    const period = request.end ? "?days="+request.days+"&end="+request.end :
      request.days === 1 ? "" : "?days="+request.days;
    api("/api/" + office + "/usage/" + request.page + period, {
      signal: abort.signal,
      cache: "no-store",
    })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const data: Data = await r.json();
        if (!abort.signal.aborted) {
          set(data);
          inspect(undefined);
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) fail(true);
      })
      .finally(() => {
        if (!abort.signal.aborted) lock(false);
      });
    return () => abort.abort();
  }, [office, request]);
  const retry = (
    <button onClick={() => load({ ...request })} disabled={busy}>
      Retry connection
    </button>
  );
  if (!d)
    return error ? (
      <div role="alert">Could not read office usage. {retry}</div>
    ) : (
      <p role="status">Reading usage receipts…</p>
    );
  function openSection(section: "providers" | "workers" | "limits") {
    history.pushState(
      null,
      "",
      workspacePath(office, 4) + "?section=" + section,
    );
    window.dispatchEvent(new PopStateEvent("popstate"));
  }
  function viewReceipt(id: string) {
    history.pushState(
      null,
      "",
      workspacePath(office, 4) + "?receipt=" + encodeURIComponent(id),
    );
    window.dispatchEvent(new PopStateEvent("popstate"));
  }
  const c = d.capacity;
  const team = d.employees.filter((p) => p.active);
  const p =
    team.find((p) => p.id === person) ??
    team.find((p) => p.id === d.tasks[0]?.employee) ??
    team[0];
  const max = Math.max(1, ...d.bins.map(total));
  const attempts = d.bins.reduce((v, b) => v + b.attempts, 0);
  const unknown = d.bins.reduce((v, b) => v + b.unknown, 0);
  const selectedBin = hour ?? d.bins.length - 1;
  const bin = d.bins[selectedBin];
  const daily = d.days !== 1;
  const plotTitle = daily ? "Daily usage" : "Hourly usage";
  const ending = daily ? "24 hours ending " : "Hour ending ";
  const label = (end:number) => daily ? new Date(end).toLocaleDateString(undefined,{month:"short",day:"numeric"}) : tick(end);
  const breakdown = keys.map((k) => sources[k] + " " + fmt(bin[k])).join(" · ");
  return (
    <div className="autoDesk usageHome">
      {error && (
        <div role="alert" className="hostWarning">
          Could not refresh. Showing records from {stamp(d.at)}. {retry}
        </div>
      )}
      <div className="autoGrid" style={panels.style}>
        <div className="autoMenu">
          <h1>AI usage</h1>
          <p>Runs and token history</p>
          <button
            aria-current="page"
            onClick={() => document.getElementById("officeUsage")?.focus()}
          >
            <ChartColumn />
            Overview
          </button>
          <button onClick={() => open(3)}>
            <Users />
            Employees
          </button>
          <button onClick={() => openSection("providers")}>
            <Plug />
            Providers
          </button>
          <button onClick={() => openSection("workers")}>
            <Server />
            Workers
          </button>
          <button onClick={() => open(16)}>
            <Clock />
            Automations
          </button>
          <button onClick={() => openSection("limits")}>
            <Settings />
            Limits and history
          </button>
          <BackupPanel key={office} office={office} />
          <hr />
          <small>
            Last checked
            <br />
            {stamp(d.at)}
          </small>
          <button disabled={busy} onClick={() => load({ page: 0, days: d.days })}>
            <RefreshCw />
            {busy ? "Updating…" : "Refresh"}
          </button>
        </div>
        {panels.first}
        <div className="autoMain" tabIndex={-1} id="officeUsage">
          <div className="calendarHeading">
            <h2>Office usage</h2>
            <label className="usagePeriod">Period
              <select disabled={busy} value={d.days} onChange={e=>load({page:0, days:Number(e.target.value) as Data["days"]})}>
                <option value={1}>Last 24 hours</option>
                <option value={7}>Last 7 days</option>
                <option value={30}>Last 30 days</option>
              </select>
            </label>
          </div>
          {(d.paused || !c.limit) && (
            <p role="status">Office paused. New attempts are on hold.</p>
          )}
          <div className="usageNumbers">
            <div>
              <Activity />
              <strong>
                {c.enforced && c.used <= c.limit
                  ? c.used + " of " + c.limit
                  : c.used}{" "}
                runs
              </strong>
              <small>
                {c.enforced
                  ? c.used >= c.limit
                    ? "Local limit reached · " + c.limit
                    : "Local daily limit"
                  : "Local limit off"}{daily && " · Last 24 hours"}
              </small>
            </div>
            <div>
              <Sparkles />
              <strong>Provider quota</strong>
              <small>Remaining amount unknown</small>
            </div>
            <div>
              <FileCheck />
              <strong>{d.skipped} skipped</strong>
              <small>Report checks · 0 AI tokens</small>
            </div>
          </div>
          {(!!d.codexUntil || d.recovery.length > 0) && (
            <section className="usageRecovery" aria-label="Recovery">
              <h3>
                {d.recovery.length
                  ? "Needs review · " + d.recovery.length
                  : "Connection on hold"}
              </h3>
              {d.codexUntil > 0 && (
                <p>
                  Shared Codex cooldown until {stamp(d.codexUntil)}. Refresh
                  after this time to check availability.
                </p>
              )}
              {d.recovery.length > 0 && (
                <>
                  <p>
                    Includes earlier work. Opening a receipt won’t retry a task
                    or switch providers.
                  </p>
                  <div className="recoveryRows">
                    {d.recovery.map((item) => {
                      const person = d.employees.find(
                        (x) => x.id === item.employee,
                      );
                      const warning = Object.hasOwn(quotaHelp, item.status)
                        ? quotaHelp[item.status]
                        : undefined;
                      return (
                        <article key={item.id}>
                          <strong>
                            {person?.name ?? "Former or temporary employee"} ·{" "}
                            {item.state}
                          </strong>
                          <small>
                            {stamp(item.stamp)} · {item.id.slice(0, 7)}
                          </small>
                          {warning ? (
                            <p>
                              {warning} Check provider activity before preparing
                              a new request.
                            </p>
                          ) : (
                            item.state === "Waiting for quota" && (
                              <p>
                                {item.until > 0
                                  ? "Wait for the connection to recover."
                                  : "No current hold recorded for this route. Review the original request and limits."}
                              </p>
                            )
                          )}
                          {item.until > 0 && (
                            <small>
                              {item.estimated
                                ? "Connection held until"
                                : "Provider reset"}{" "}
                              · {stamp(item.until)}
                            </small>
                          )}
                          <button
                            disabled={busy || error}
                            onClick={() => viewReceipt(item.id)}
                          >
                            Review receipt · {item.id.slice(0, 7)}
                          </button>
                        </article>
                      );
                    })}
                  </div>
                </>
              )}
            </section>
          )}
          <section className="usagePlot" aria-label={plotTitle}>
            <h3>{plotTitle}</h3>
            {daily && <small>{stamp(d.since)} – {stamp(d.at)} · Rolling 24-hour intervals</small>}
            <p>
              {attempts === 0
                ? "No AI attempts in this window."
                : fmt(attempts) +
                  (attempts === 1 ? " attempt · " : " attempts · ") +
                  (attempts === unknown
                    ? "Token count unknown"
                    : fmt(d.bins.reduce((v, b) => v + total(b), 0)) +
                      " known tokens")}
            </p>
            <div className="usageLegend">
              {keys
                .filter(
                  (k) => k !== "practice" || d.bins.some((b) => b.practice > 0),
                )
                .map((k) => (
                  <span key={k}>
                    <i data-series={k} />
                    {sources[k]}
                  </span>
                ))}
            </div>
            <div className="scaledPlot">
              <div className="usageScale" aria-hidden="true">
                <span>{max > 1 ? fmt(max) : ""}</span>
                <span>{max > 1 && max % 2 === 0 ? fmt(max / 2) : ""}</span>
                <span>0</span>
              </div>
              <div ref={graph} className="barTrack" style={{gridTemplateColumns:"repeat("+d.bins.length+", minmax("+(d.days===7?46:24)+"px, 1fr))"}}>
                {d.bins.map((b, i) => (
                  <button
                    key={i}
                    aria-pressed={selectedBin === i}
                    onClick={() => inspect(i)}
                    title={
                      stamp(b.end) +
                      " · " +
                      fmt(total(b)) +
                      " known tokens · " +
                      b.unknown +
                      " unknown"
                    }
                    aria-label={
                      label(b.end) +
                      (b.unknown ? " ?" : "") +
                      " · " + ending +
                      stamp(b.end) +
                      ", " +
                      b.attempts +
                      " attempts, " +
                      fmt(total(b)) +
                      " known tokens, " +
                      b.unknown +
                      " unknown"
                    }
                  >
                    {(d.days===7 || (i+1) % (daily?5:4) === 0) && (
                      <span className="tickLabel" aria-hidden="true">
                        {label(b.end)}
                      </span>
                    )}
                    {b.unknown > 0 && <small>?</small>}
                    {keys.map((k) => (
                      <i
                        key={k}
                        data-series={k}
                        style={{ height: (b[k] / max) * 84 + "%" }}
                      />
                    ))}
                  </button>
                ))}
              </div>
            </div>
            <div aria-live="polite" className="hourRead">
              <b>{ending}{stamp(bin.end)}</b> · {bin.attempts}{" "}
              {bin.attempts === 1 ? "attempt" : "attempts"} · {bin.unknown}{" "}
              unknown
              <br />
              {breakdown}
            </div>
          </section>
          {!!(unknown + d.older) && (
            <p className="autoHint">
              {fmt((unknown + d.older) * d.perAttempt)} tokens reserved for{" "}
              {unknown + d.older} unreported{" "}
              {unknown + d.older === 1 ? "attempt" : "attempts"} · {d.older}{" "}
              outside this period. Reservations are excluded from the chart.
            </p>
          )}
          <div className="calendarHeading">
            <h3>Usage by task</h3>
            <small>{d.count} tasks · Newest created first</small>
          </div>
          {!d.tasks.length && (
            <p>
              {d.count
                ? "This page is empty. Refresh to see the latest tasks."
                : "Attempts will appear here when work starts."}
            </p>
          )}
          {!!d.tasks.length && (
            <div className="usageColumns" aria-hidden="true">
              <b>Task</b>
              <b>Employee</b>
              <b>Attempts</b>
              <b>Tokens</b>
              <b>Status</b>
            </div>
          )}
          {d.tasks.map((t) => {
            const worker = d.employees.find((x) => x.id === t.employee);
            const known = t.attempts.filter((a) => a.tokens !== null);
            return (
              <details className="usageTask" key={t.id}>
                <summary>
                  <b>
                    {t.title} · {t.id.slice(0, 7)}
                  </b>
                  <span className="usageName">
                    {worker && <Face index={worker.portrait} />}
                    {worker?.name ?? "Temporary or former employee"}
                  </span>
                  <span>
                    {t.attempts.length}{" "}
                    {t.attempts.length === 1 ? "attempt" : "attempts"}
                  </span>
                  <span>
                    {known.length
                      ? fmt(known.reduce((n, a) => n + (a.tokens ?? 0), 0)) +
                        " tokens"
                      : "Unknown"}
                    {known.length > 0 && known.length < t.attempts.length
                      ? " + unknown"
                      : ""}
                  </span>
                  <small>{t.state}</small>
                </summary>
                <div className="assignmentEvidence">
                  <b>
                    {t.alternate
                      ? "Approved alternative"
                      : "Assignment settings"}
                  </b>
                  {t.defaults ? (
                    <>
                      <p>
                        At assignment · {t.defaults.model} · {t.defaults.effort}{" "}
                        effort · {t.defaults.priority} priority
                      </p>
                      {worker &&
                        (["model", "effort", "priority"] as const).some(
                          (k) => worker.settings[k] !== t.defaults?.[k],
                        ) && (
                          <p>
                            Profile changed since assignment ·{" "}
                            {worker.settings.model} · {worker.settings.effort}{" "}
                            effort · {worker.settings.priority} priority
                          </p>
                        )}
                    </>
                  ) : (
                    <p>Original profile settings were not recorded.</p>
                  )}
                </div>
                {t.attempts.map((a) => (
                  <article key={a.number}>
                    <b>
                      {a.number > 1
                        ? "Retry " + (a.number - 1)
                        : "First attempt"}{" "}
                      · {a.engine} · {sources[a.channel]} · {a.status}
                    </b>
                    <p>
                      {stamp(a.at)} ·{" "}
                      {a.tokens === null
                        ? "Tokens unknown"
                        : fmt(a.tokens) +
                          " tokens" +
                          (a.verified ? " · Owner verified" : "")}
                    </p>
                    {a.input !== undefined && (
                      <p>
                        Input {fmt(a.input)} ·{" "}
                        {a.cached === undefined
                          ? "Cache unknown"
                          : fmt(a.cached) + " cached within input"}{" "}
                        · Output {fmt(a.output ?? 0)} · Additional cache{" "}
                        {fmt((a.cacheRead ?? 0) + (a.cacheCreation ?? 0))}
                      </p>
                    )}
                    <p>Host · {a.host}</p>
                    {t.defaults && a.channel !== "local" && (
                      <p>{settingsDifference(t.defaults, a)}</p>
                    )}
                    <small>
                      Requested model {a.requested ?? "unspecified"} · Effort{" "}
                      {a.effort ?? "unspecified"} · Priority{" "}
                      {a.priority ?? "unspecified"}
                    </small>
                    <p>
                      Reported model ·{" "}
                      {a.channel === "practice"
                        ? "Practice run"
                        : (a.reported ?? "Not reported")}
                    </p>
                    {a.reset && (
                      <p>
                        {a.estimated ? "Estimated retry" : "Reported reset"} ·{" "}
                        {stamp(a.reset)}
                      </p>
                    )}
                  </article>
                ))}
                <button
                  disabled={busy || error}
                  onClick={() => viewReceipt(t.id)}
                >
                  Open work receipt
                </button>
              </details>
            );
          })}
          {(d.count > 50 || d.page > 0) && (
            <div className="weekBar">
              <button
                disabled={!d.page || busy}
                onClick={() => load({ page: d.page - 1, days:d.days, end:d.at })}
              >
                Newer tasks
              </button>
              Page {d.page + 1}
              <button
                disabled={busy || (d.page + 1) * 50 >= d.count}
                onClick={() => load({ page: d.page + 1, days:d.days, end:d.at })}
              >
                Older tasks
              </button>
            </div>
          )}
        </div>
        {panels.second}
        <div className="autoDetail">
          {p && (
            <>
              <div className="autoArt" aria-hidden="true">
                <span
                  className="dutyPortrait"
                  style={{
                    backgroundPosition:
                      (p.portrait % 6) * 20 +
                      "% " +
                      (p.portrait >= 6 ? 100 : 0) +
                      "%",
                  }}
                />
              </div>
              <div className="autoPerson">
                <Face index={p.portrait} />
                <label>
                  Employee
                  <select value={p.id} onChange={(e) => select(e.target.value)}>
                    {team.map((q) => (
                      <option key={q.id} value={q.id}>
                        {q.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <h2>{p.role}</h2>
              <h3>Saved preferences</h3>
              <dl>
                {Object.entries(p.settings).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              <p>
                Task overrides can change these requests. A request alone cannot
                confirm the model used.
              </p>
              <button onClick={() => visitProfile(office, p.id)}>
                Open employee profile
              </button>
            </>
          )}
          <h3>When a limit is reached</h3>
          <p>
            Check the reason and saved progress before retrying. Changing a
            local limit cannot reset a provider quota.
          </p>
          <button className="hot" onClick={() => openSection("limits")}>
            Review limits and recovery
          </button>
        </div>
      </div>
    </div>
  );
}
