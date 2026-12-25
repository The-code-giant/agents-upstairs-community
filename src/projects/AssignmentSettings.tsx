import { usageGroups } from "../execution/tokenBreakdown";
import { useEffect, useState } from "react";
import { api } from "../api";
import { TokenDetails } from "../execution/TokenDetails";
import type { projectAttempts } from "../../server/projects/projectAttempts";
import { RunOptions, choices } from "../execution/RunOptions";
import type { OfficeService } from "../../server/operations/officeService";
import type { Project } from "../../server/projects/projects";
type View = ReturnType<OfficeService["view"]>;
const stages = ["Planning", "Assigned", "Review"] as const;
const label = { Planning: "Plan", Assigned: "Draft", Review: "Review" };
export function readStages(form: HTMLFormElement) {
  return Object.fromEntries(stages.map((s) => [s, choices(form, s)]));
}
export function AssignmentSettings({
  data,
  project,
}: {
  data: View;
  project?: Project;
}) {
  return (
    <>
      <RunOptions data={data} value={project?.settings} />
      <details className="stageChooser">
        <summary>Choose separately for planning, drafting and review</summary>
        <small>
          Each step inherits the project choice, then the employee’s defaults. A
          change here applies to that step only. A locked employee needs a
          matching choice or Employee default.
        </small>
        {stages.map((s, i) => (
          <div key={s}>
            <strong>
              {i + 1} · {label[s]}
            </strong>
            <RunOptions data={data} prefix={s} value={project?.routing?.[s]} />
          </div>
        ))}
      </details>
    </>
  );
}
type Report = ReturnType<typeof projectAttempts>;
function Attempts({ items }: { items: Report["steps"][number] }) {
  if (!items.length) return <small>No attempt details recorded.</small>;
  return (
    <details className="modelAttempts">
      <summary>
        {items.length} model {items.length === 1 ? "attempt" : "attempts"}
      </summary>
      <ol>
        {items.map((a, index) => (
          <li key={index}>
            <strong>
              {a.provider}
              {a.simulated ? " · Simulation" : ""}
            </strong>
            <p>{a.outcome}</p>
            <small>
              {a.tokens === undefined
                ? "Usage unknown"
                : a.tokens.toLocaleString() + " tokens"}
              {a.verified ? " · Verified by owner" : ""}
            </small>
            <TokenDetails usage={a.usage} />
            <small>
              {a.at === undefined
                ? "Time unknown"
                : new Date(a.at).toLocaleString()}
              {a.duration !== undefined
                ? " · " +
                  (a.duration < 1000
                    ? a.duration + " ms"
                    : (a.duration / 1000).toFixed(1) + " s")
                : ""}
            </small>
          </li>
        ))}
      </ol>
    </details>
  );
}

export function RunTrail({
  project: p,
  name,
  office,
}: {
  project: View["projects"][number];
  name: (s: string) => string;
  office: string;
}) {
  const [open, expand] = useState(false);
  const receipts = p.receipts ?? [];
  const missing = receipts.filter((r) => r.tokens === undefined).length;
  const total = receipts.reduce((n, r) => n + BigInt(Number.isSafeInteger(r.tokens) ? r.tokens! : 0), 0n);
  return (
    <details className="trail" onToggle={(e) => expand(e.currentTarget.open)}>
      <summary>
        Run history ·{" "}
        {!receipts.length
          ? "Check attempts"
          : missing === receipts.length
            ? "Usage unknown"
            : total.toLocaleString() + " reported tokens"}
        {missing > 0 && missing < receipts.length
          ? " · " + missing + " unknown"
          : ""}
      </summary>
      {open && (
        <RunReport
          key={JSON.stringify([
            office,
            p.id,
            p.revision,
            p.running,
            total.toString(),
            missing,
          ])}
          project={p}
          name={name}
          office={office}
        />
      )}
    </details>
  );
}

function RunReport({
  project: p,
  name,
  office,
}: {
  project: Project;
  name: (s: string) => string;
  office: string;
}) {
  const [report, set] = useState<Report>(),
    [failed, fail] = useState(false),
    [refresh, again] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    fail(false);
    set(undefined);
    void (async () => {
      try {
        const response = await api("/api/" + office + "/desk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "projectAttempts",
            project: p.id,
            revision: p.revision,
          }),
          signal: c.signal,
        });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (!c.signal.aborted) set(data);
      } catch {
        if (!c.signal.aborted) fail(true);
      }
    })();
    return () => c.abort();
  }, [office, p.id, p.revision, refresh]);
  return (
    <>
      {failed ? (
        <p role="alert">
          Couldn’t load attempts. Check that Work is up to date.
        </p>
      ) : !report ? (
        <p role="status">Loading attempts…</p>
      ) : !p.receipts?.length && !report.pending.length ? (
        <p>No model attempts recorded yet.</p>
      ) : (
        <section className="tokenSummary" aria-label="Token breakdown">
          {usageGroups(report.steps.flat()).map(g => <p key={g.label}><strong>{g.label}</strong><br/>{g.detail}</p>)}
          {report.steps.some(s => !s.length) && <p>Some steps have no attempt details.</p>}
          {report.pending.length > 0 && <p>Attempts awaiting a result are separate.</p>}
          <small>Input includes instructions and context. Output is what the model generated. These counts don’t measure subscription charges.</small>
        </section>
      )}
      <button
        type="button"
        className="btn"
        disabled={!report && !failed}
        onClick={() => again((n) => n + 1)}
      >
        {failed ? "Try again" : "Refresh attempts"}
      </button>
      {report?.pending.map((x) => (
        <div key={x.title}>
          <div>
            <strong>{x.title} · Awaiting final result</strong>
            <Attempts items={x.attempts} />
          </div>
        </div>
      ))}
      {p.receipts?.map((r, i) => (
        <div key={r.event}>
          <span>{i + 1}</span>
          <div>
            <strong>
              {r.stage === "Research"
                ? "Research"
                : label[r.stage as keyof typeof label]}{" "}
              · {name(r.actor)}
            </strong>
            <p>{r.result}</p>
            {r.webSearchCount !== undefined && <small>{r.webSearchCount} completed web {r.webSearchCount === 1 ? "lookup" : "lookups"}</small>}
            <small>
              {r.settings?.model === "default"
                ? "Codex default"
                : r.settings?.model}{" "}
              · {r.settings?.effort} effort · {r.settings?.priority} priority
            </small>
            <small>
              {r.tokens === undefined
                ? "Usage unknown"
                : r.tokens.toLocaleString() + " tokens"}{" "}
              · {new Date(r.at).toLocaleString()}
            </small>
            {report && <Attempts items={report.steps[i] ?? []} />}
          </div>
        </div>
      ))}
    </>
  );
}
