import { useEffect, useState, useRef } from "react";
import { PauseCircle } from "lucide-react";
import { api } from "../api";
type StopRow = {
  officeName: string;
  kind: string;
  reference: string;
  state: string;
};
const stopNotes: Record<string, string> = {
  "Signed stop":
    "This verifier acknowledged the stop. Other tools are outside this check.",
  "Access revoked":
    "Future results are blocked. Device shutdown is unconfirmed.",
  "Result closed":
    "The local run ended. Check the provider for any external activity.",
  "Newer stop pending": "A later pause needs a signed response.",
  Unconfirmed:
    "No verified stop. Check the device or provider before resuming.",
};
function StopEvidence({ rows }: { rows: StopRow[] }) {
  if (!rows.length) return null;
  return (
    <div className="stopEvidence">
      <strong>Stop confirmations</strong>
      <ul aria-label="Stop confirmations">
        {rows.map((r, i) => (
          <li key={r.reference + i}>
            <span>
              {r.officeName} · {r.kind} <code>{r.reference}</code>
            </span>
            <strong>{r.state}</strong>
            <span>
              {stopNotes[r.state] ??
                (r.kind === "Verifier"
                  ? "Waiting for a signed response."
                  : "Waiting for the local run to close.")}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
type Control = {
  stopEvidence?: StopRow[];
  scope: string;
  held: boolean;
  running: number;
  incident?: { stopRevision: number; reviewed: boolean };
  recovery?: {
    receipt?: { token: string; at: number };
    items: { key: string; office: string; officeName?: string; kind: string; label: string }[];
  };
  pendingDevices?: number;
  pendingRequests?: number;
  pendingReads?: number;
  pendingPatches?: number;
  overdueRequests?: number;
  deviceOffices?: string[];
  revision: number;
  changed: number;
  queue?: { projects: number; workflows: number };
};
const workType: Record<string,string> = {
  project: "Project", workflow: "Workflow", report: "Scheduled report",
  heartbeat: "Employee check", backup: "Backup", monitor: "Pipeline monitor",
  journal: "Local journal",
};
type RecoveryAction = "emergency" | "review" | "check" | "release";
function Recovery({
  row,
  scope,
  busy,
  submit,
}: {
  row: Control;
  scope: string;
  busy: boolean;
  submit: (action: RecoveryAction, selected?: string[]) => void;
}) {
  const [checked, acknowledge] = useState(false);
  const [selection, choose] = useState<string[]>([]);
  const { incident, recovery } = row;
  const receipt = recovery?.receipt;
  const counts = new Map<string, number>();
  for (const {officeName, office, kind, label} of recovery?.items ?? []) {
    const id = JSON.stringify([officeName ?? office, kind, label]);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const waiting = !!(
    row.pendingRequests ||
    row.pendingDevices ||
    (row.held && row.running)
  );
  return (
    <div className="recovery">
      <button
        type="button"
        className="btn stopNow"
        disabled={busy}
        onClick={() => {
          if (
            confirm(
              "Emergency stop for " +
                scope +
                "? This interrupts supervised work and requires a recovery review.",
            )
          )
            submit("emergency");
        }}
      >
        Emergency stop · {scope}
      </button>
      {incident && (
        <strong role="status">
          Emergency pause · #{incident.stopRevision}
        </strong>
      )}
      {incident && !incident.reviewed && (
        <>
          <p>
            Check any actions already sent to external services. Resolve unknown
            results and revoke compromised access before continuing.
          </p>
          <label>
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => acknowledge(e.currentTarget.checked)}
            />
            I reviewed external effects and access for {scope}.
          </label>
          <button
            className="btn"
            disabled={busy || waiting || !checked}
            onClick={() => submit("review")}
          >
            Record review and stay paused
          </button>
        </>
      )}
      {(incident?.reviewed || recovery) && (
        <>
          {!incident && (
            <strong>Held separately · {recovery?.items.length}</strong>
          )}
          {waiting && <p>Wait for outstanding checks before continuing.</p>}
          {!receipt ? (
            <>
              <p>
                Check that this host can save and read the queue. No AI calls,
                external tools or queued work will start.
              </p>
              <button
                className="btn"
                disabled={busy || waiting}
                onClick={() => submit("check")}
              >
                Run local check
              </button>
            </>
          ) : (
            <>
              <div className="checkReceipt" role="status">
                <strong>Local check passed</strong>
                <small>
                  {new Date(receipt.at).toLocaleTimeString()} · Storage and
                  queue verified for {scope}. Valid for five minutes.
                </small>
              </div>
              <p>
                Choose what can run. Unchecked items stay on hold after restart.
                Other pauses and approvals still apply.
              </p>
              {recovery.items.length === 0 && (
                <p>No queued items to release.</p>
              )}
              {recovery.items.map((item) => (
                <label className="recoveryChoice" key={item.key}>
                  <input
                    type="checkbox"
                    checked={selection.includes(item.key)}
                    onChange={(e) =>
                      choose(
                        e.currentTarget.checked
                          ? [...selection, item.key]
                          : selection.filter((k) => k !== item.key),
                      )
                    }
                  />
                  <span>
                    <strong>{item.label}</strong>
                    <small>
                      {item.officeName ?? item.office} · {workType[item.kind] ?? item.kind}
                      {(counts.get(JSON.stringify([item.officeName ?? item.office, item.kind, item.label])) ?? 0) > 1 &&
                        " · Ref " + item.key.slice(0, 8)}
                    </small>
                  </span>
                </label>
              ))}
              <button
                className="btn"
                disabled={busy || waiting || (!incident && !selection.length)}
                onClick={() => {
                  if (
                    confirm(
                      (incident
                        ? "Lift emergency pause for "
                        : "Release held items for ") +
                        scope +
                        "? " +
                        selection.length +
                        " selected. Eligible work may start immediately.",
                    )
                  )
                    submit("release", selection);
                }}
              >
                {incident ? "Lift pause" : "Release held work"} ·{" "}
                {selection.length} selected
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}
export function RunControls({
  office,
  name,
}: {
  office: string;
  name: string;
}) {
  const [rows, set] = useState<Control[]>([]),
    [error, warn] = useState(""),
    [conflict, report] = useState(""),
    [busy, lock] = useState(false);
  const modal = useRef<HTMLDialogElement>(null),
    seq = useRef(0);
  async function load(
    row?: Control,
    action?: RecoveryAction,
    selected?: string[],
  ) {
    const stamp = ++seq.current;
    if (row) {
      lock(true);
      report("");
    }
    try {
      const r = await api(
        "/api/holds",
        row
          ? {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Queue-Summary": "1",
              },
              body: JSON.stringify({
                scope: row.scope,
                revision: row.revision,
                held:
                  action === "check"
                    ? row.held
                    : action
                      ? action !== "release"
                      : !row.held,
                action,
                selected,
                receipt:
                  action === "release"
                    ? row.recovery?.receipt?.token
                    : undefined,
              }),
            }
          : modal.current?.open
            ? { headers: { "X-Queue-Summary": "1" } }
            : {},
      );
      if (!r.ok)
        throw Error(
          r.status === 409
            ? await r.text()
            : "Run controls unavailable. Check the host.",
        );
      const data = await r.json();
      if (stamp === seq.current) {
        set(data);
        const count = (data as Control[]).find(
          (row) => row.scope === office,
        )?.running;
        window.dispatchEvent(
          new CustomEvent("worker-count", { detail: { office, count } }),
        );
        warn("");
      }
    } catch (e) {
      if (stamp === seq.current) (row ? report : warn)((e as Error).message);
    } finally {
      if (row) lock(false);
    }
  }
  useEffect(() => {
    if (busy) return;
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, 5000);
    return () => clearInterval(t);
  }, [busy]);
  useEffect(() => {
    function inspect(event: Event) {
      if ((event as CustomEvent).detail !== office || modal.current?.open || busy) return;
      modal.current?.showModal();
      void load();
    }
    if (history.state?.inspectRunControls === office && !busy && modal.current) {
      history.replaceState(null, "", location.href);
      if (!modal.current.open) modal.current.showModal();
    }
    window.addEventListener("companyos:inspect-controls", inspect);
    return () => window.removeEventListener("companyos:inspect-controls", inspect);
  }, [office, busy]);
  const entries = rows.filter((r) => r.scope === "*" || r.scope === office);
  return (
    <div className="holdBar">
      <button
        className="btn"
        title={
          error
            ? "Check run controls"
            : entries.some((r) => r.held)
              ? "AI runs paused"
              : "Run controls"
        }
        data-held={!!error || entries.some((r) => r.held)}
        data-problem={!!error}
        aria-label={
          error
            ? "Check run controls"
            : entries.some((r) => r.held)
              ? "AI runs paused"
              : "Run controls"
        }
        onClick={() => {
          modal.current?.showModal();
          void load();
        }}
      >
        {error || entries.some((r) => r.held) ? (
          <span className="holdStatus">{error ? "Check" : "Paused"}</span>
        ) : (
          <PauseCircle size={16} />
        )}
        {error
          ? "Check run controls"
          : entries.some((r) => r.held)
            ? "AI runs paused"
            : "Run controls"}
      </button>
      <dialog onClose={() => report("")} aria-label="Run controls" ref={modal}>
        <h2>AI run controls</h2>
        <p>
          Pause blocks new AI runs and requests cancellation of running jobs on
          this host. Separate services and external tools may keep running.
        </p>
        {entries.map((r) => (
          <section key={r.scope}>
            <strong>{r.scope === "*" ? "All companies" : name}</strong>
            <p>
              {r.held
                ? r.running || r.pendingRequests
                  ? r.running
                    ? "Stopping · " + r.running + " jobs outstanding"
                    : "Waiting for requests to finish"
                  : r.pendingDevices
                    ? "Paused · waiting for a device"
                    : "Paused · no running jobs on this host"
                : r.running + " running jobs"}
            </p>
            {!!r.pendingRequests && (
              <p role="status">
                {r.pendingRequests} pending{" "}
                {r.pendingRequests === 1 ? "request" : "requests"}
                {r.pendingReads
                  ? " · " +
                    r.pendingReads +
                    (r.pendingReads === 1 ? " tool read" : " tool reads")
                  : ""}
                {r.pendingPatches
                  ? " · " +
                    r.pendingPatches +
                    (r.pendingPatches === 1 ? " file check" : " file checks")
                  : ""}
                {r.pendingRequests >
                (r.pendingReads ?? 0) + (r.pendingPatches ?? 0)
                  ? " · " +
                    (r.pendingRequests -
                      (r.pendingReads ?? 0) -
                      (r.pendingPatches ?? 0)) +
                    " for AI"
                  : ""}
                .
                {!!r.overdueRequests &&
                  " Cancellation is taking longer than expected. Check the affected service before resuming."}
              </p>
            )}
            {r.held && r.stopEvidence && <StopEvidence rows={r.stopEvidence} />}
            {r.held && !!r.pendingDevices && (
              <p>
                Waiting for device confirmation in {r.deviceOffices?.join(", ")}
                . Open Runner → Verify a file on another device, refresh, then
                confirm the stop or revoke access.
              </p>
            )}
            {r.held && r.queue && (
              <div className="resumeImpact">
                <strong>
                  In queue · {r.queue.projects}{" "}
                  {r.queue.projects === 1 ? "project" : "projects"} ·{" "}
                  {r.queue.workflows}{" "}
                  {r.queue.workflows === 1 ? "workflow" : "workflows"}
                </strong>
                <span>
                  {r.incident
                    ? "Recovery requires a review and local check. Nothing resumes automatically."
                    : r.scope !== "*" &&
                        entries.some((x) => x.scope === "*" && x.held)
                      ? "The global pause will still apply."
                      : r.scope === "*"
                        ? "Eligible work can start immediately. Separately paused companies stay on hold."
                        : "Eligible work can start immediately. Run limits and approvals still apply."}
                </span>
              </div>
            )}
            {r.changed > 0 && (
              <small>Changed {new Date(r.changed).toLocaleString()}</small>
            )}
            {!r.incident && (
              <button
                className="btn"
                disabled={
                  busy ||
                  !!(
                    r.held &&
                    (r.running || r.pendingDevices || r.pendingRequests)
                  )
                }
                onClick={() => {
                  if (
                    !r.held ||
                    confirm(
                      "Resume queued AI work for " +
                        (r.scope === "*"
                          ? "all companies without a separate pause"
                          : name) +
                        "?",
                    )
                  )
                    void load(r);
                }}
              >
                {r.held ? "Resume" : "Pause"}{" "}
                {r.scope === "*" ? "all companies" : "this company"}
              </button>
            )}
            <Recovery
              key={[r.scope, r.revision, r.recovery?.receipt?.token].join("-")}
              row={r}
              scope={r.scope === "*" ? "all companies" : name}
              busy={busy || !!error}
              submit={(action, selection) => void load(r, action, selection)}
            />
          </section>
        ))}
        {(conflict || error) && <p role="alert">{conflict || error}</p>}
        <button className="btn" onClick={() => modal.current?.close()}>
          Close
        </button>
      </dialog>
    </div>
  );
}
