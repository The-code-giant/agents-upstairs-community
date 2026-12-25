import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Office } from "../contracts";
import type { RestoreOffice } from "../../server/workspace/restoreOffice";
import { api } from "../api";
import "./restore.css";

type RestorePlan = Extract<ReturnType<RestoreOffice["act"]>, { name: string }>;
async function encoded(file: File) {
  if (!file.size || file.size > 32 * 1024 * 1024 + 80)
    throw Error("Choose a recovery file up to 32 MB.");
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error("The file could not be read."));
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });
}

export function RestoreDialog({ finish }: { finish: (o: Office) => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<RestorePlan>();
  const [busy, setBusy] = useState(false),
    [approved, setApproved] = useState(false),
    [error, warn] = useState("");
  const [done, complete] = useState<Office>();
  const [unknown, uncertain] = useState(false);
  const generation = useRef(0);
  function reset() {
    setApproved(false);
    setPlan(undefined);
    warn("");
  }
  return (
    <>
      <button
        type="button"
        className="openRestore"
        onClick={() => modal.current?.showModal()}
      >
        Restore from an encrypted backup
      </button>
      {createPortal(
        <dialog
          ref={modal}
          className="restoreDialog"
          aria-labelledby="restoreTitle"
          onCancel={(e) => {
            if (busy || done || unknown) e.preventDefault();
          }}
          onClose={(e) => {
            generation.current++;
            reset();
            e.currentTarget.querySelector("form")?.reset();
          }}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              e.stopPropagation();
              if (busy || unknown || done || (plan && !approved)) return;
              const f = new FormData(e.currentTarget);
              const seq = ++generation.current;
              setBusy(true);
              warn("");
              let submitted = false;
              try {
                const key = f.get("key") as File;
                if (key.size > 256)
                  throw Error("Choose the original recovery key file.");
                const body = JSON.stringify({
                  office: String(f.get("office")).trim(),
                  fingerprint: String(f.get("fingerprint"))
                    .trim()
                    .toLowerCase(),
                  key: (await key.text()).trim(),
                  copy: await encoded(f.get("copy") as File),
                  history: await encoded(f.get("history") as File),
                  approval: plan
                    ? { id: plan.id, reconciled: approved }
                    : undefined,
                });
                if (seq !== generation.current || !modal.current?.open) return;
                submitted = !!plan;
                const res = await api("/api/restore-office", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body,
                });
                if (!res.ok) {
                  if (res.status === 409 || res.status === 403)
                    submitted = false;
                  throw Error(await res.text());
                }
                const result = await res.json();
                if (result.office) complete(result.office);
                else if (!plan) setPlan(result);
                else throw Error();
              } catch (err) {
                if (submitted) uncertain(true);
                else {
                  reset();
                  warn(
                    err instanceof Error
                      ? err.message
                      : "Check the selected files and try again.",
                  );
                }
              } finally {
                setBusy(false);
                const box = modal.current;
                if (box && seq === generation.current) {
                  box.querySelector("h2")?.focus({ preventScroll: true });
                  box.scrollTop = 0;
                }
              }
            }}
          >
            <h2 tabIndex={-1} id="restoreTitle">
              {unknown
                ? "Check your workspace"
                : done
                  ? "Your office is paused"
                  : plan
                    ? "Review your recovery"
                    : "Recover your office"}
            </h2>
            {error && <p role="alert">{error}</p>}
            {unknown ? (
              <>
                <p>
                  We lost contact during recovery. Reload to check whether your
                  office was created before trying again.
                </p>
                <button type="button" onClick={() => location.reload()}>
                  Reload workspace
                </button>
              </>
            ) : done ? (
              <>
                <p>
                  Your team is paused. In AI usage, open Backups to read the
                  recovered history with your original key. Review the team and
                  reconnect services separately before resuming.
                </p>
                <button
                  type="button"
                  className="primary"
                  onClick={() => finish(done)}
                >
                  Open paused office
                </button>
              </>
            ) : (
              <>
                <fieldset
                  hidden={!!plan}
                  disabled={busy}
                  onChange={() => {
                    if (plan) reset();
                  }}
                >
                  <legend>Use files from the same backup</legend>
                  <p>
                    Use an empty installation. The files are checked on this
                    device. Keep the original files safe.
                  </p>
                  <label>
                    Original company ID
                    <input
                      name="office"
                      required
                      autoComplete="off"
                      maxLength={80}
                    />
                  </label>
                  <label>
                    Encrypted backup
                    <input type="file" name="copy" required />
                  </label>
                  <label>
                    Recovery history
                    <input type="file" name="history" required />
                  </label>
                  <label>
                    Original recovery key
                    <input type="file" name="key" required />
                  </label>
                  <label>
                    Trusted history fingerprint
                    <input
                      name="fingerprint"
                      required
                      autoComplete="off"
                      placeholder="64 characters"
                      maxLength={64}
                    />
                  </label>
                  <small>
                    Use the fingerprint saved separately when you created this
                    history. Stop if you cannot verify it.
                  </small>
                </fieldset>
                {plan && (
                  <RestoreReview
                    plan={plan}
                    approved={approved}
                    setApproved={setApproved}
                  />
                )}

                <footer>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => (plan ? reset() : modal.current?.close())}
                  >
                    {plan ? "Change files" : "Cancel"}
                  </button>
                  <button
                    className="primary"
                    type="submit"
                    disabled={busy || (!!plan && !approved)}
                  >
                    {busy
                      ? "Checking…"
                      : plan
                        ? "Create paused office"
                        : "Check backup"}
                  </button>
                </footer>
              </>
            )}
          </form>
        </dialog>,
        document.body,
      )}
    </>
  );
}

const fmt = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
const iso = (ms: number) => new Date(ms).toISOString();

export function RestoreReview({
  plan,
  approved,
  setApproved,
}: {
  plan: RestorePlan;
  approved: boolean;
  setApproved: (v: boolean) => void;
}) {
  const total = plan.counts.reduce((sum, item) => sum + item.count, 0);
  return (
    <section
      className="restore-review"
      aria-label={`Restore review for ${plan.name}`}
    >
      <div className="restore-head">
        <h3 className="restore-title">{plan.name}</h3>
        <p className="restore-objective">{plan.objective}</p>
        <p className="restore-status">
          Restores paused with no live jobs, approvals, schedules, or grants.
        </p>
      </div>
      <dl className="restore-meta">
        <div className="restore-row">
          <dt>Backup checked in</dt>
          <dd>{plan.elapsed} ms</dd>
        </div>
        <div className="restore-row">
          <dt>Backup time</dt>
          <dd>
            <time dateTime={iso(plan.created)}>{fmt(plan.created)}</time>
          </dd>
        </div>
        <div className="restore-row">
          <dt>History cutoff</dt>
          <dd>
            <time dateTime={iso(plan.checked)}>{fmt(plan.checked)}</time>
          </dd>
        </div>
        <div className="restore-row">
          <dt>Omitted rows</dt>
          <dd>{plan.excluded}</dd>
        </div>
      </dl>
      <p className="restore-warning" role="note">
        Changes since the backup are lost, and any withdrawals after the history
        cutoff cannot be known here.
      </p>
      <div className="restore-section">
        <h4 className="restore-subhead">
          New paused team ({plan.people.length})
        </h4>
        <ul className="restore-roster">
          {plan.people.map((p, i) => (
            <li key={`${p.name}-${p.role}-${i}`} className="restore-person">
              <strong className="restore-name">{p.name}</strong>
              <span className="restore-role">
                {[p.specialty, p.department].filter(Boolean).join(" · ")}
              </span>
              <span className="restore-lead">
                {p.lead ? `Reports to ${p.lead}` : "Top-level lead"}
              </span>
            </li>
          ))}
        </ul>
      </div>
      {plan.departments.length > 0 && (
        <p>Departments · {plan.departments.join(", ")}</p>
      )}
      <details className="restore-history">
        <summary className="restore-summary">
          Retained in encrypted read-only history ({total} records)
        </summary>
        <ul className="restore-counts">
          {plan.counts.map((c) => (
            <li key={c.section} className="restore-count">
              <span>{c.section}</span>
              <span>{c.count}</span>
            </li>
          ))}
        </ul>
      </details>
      <label className="restore-attest">
        <input
          className="restore-check"
          type="checkbox"
          required
          checked={approved}
          onChange={(e) => setApproved(e.target.checked)}
        />
        <span>
          I checked later deletions and access changes. These records are safe
          to keep.
        </span>
      </label>
    </section>
  );
}
