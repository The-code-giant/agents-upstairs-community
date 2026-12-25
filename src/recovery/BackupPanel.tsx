import { RecoveredHistory, type SavedHistory } from "./RecoveredHistory";
import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Archive } from "lucide-react";
import { api } from "../api";
import "./backup.css";

type Status = {
  recovered?: SavedHistory;
  gap?: { due: number; resumed: number; missed: number };
  plan?: { keyLabel: string; due: number; failed: number | null; last: number | null };
  drill?: { keyLabel: string | null; verified: number; created: number };
  copies: {
    keyLabel: string | null;
    id: string;
    created: number;
    verified: number | null;
    size: number;
  }[];
};
type Report = {
  keyLabel: string;
  elapsed: number;
  created: number;
  excluded: number;
  counts: { section: string; count: number }[];
};
const date = (n: number) => new Date(n).toLocaleString();
function encoded(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(Error());
    reader.readAsDataURL(file);
  });
}
export function BackupPanel({ office }: { office: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const key = useRef<HTMLInputElement>(null),
    archive = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const [busy, working] = useState(false),
    [status, update] = useState<Status>(),
    [report, show] = useState<Report>(),
    [proof, remember] = useState<{ fingerprint: string; checked: number }>(),
    [error, warn] = useState(""),
    [message, say] = useState("");
  function reset() {
    show(undefined);
    remember(undefined);
    warn("");
    say("");
  }
  async function run(op: string, id?: string) {
    const current = ++generation.current;
    const active = () => current === generation.current && dialog.current?.open;
    const path = "/api/" + office + "/backups";
    working(true);
    warn("");
    say("");
    if (op === "check") show(undefined);
    if (op === "check" || op === "history") remember(undefined);
    try {
      if (op !== "status") {
        const input: Record<string, string> = { op };
        if (id) input.id = id;
        if (["enable", "history", "check", "review", "export"].includes(op)) {
          const k = key.current?.files?.[0];
          if (!k || k.size > 256) {
            warn("Choose the recovery key file first.");
            return;
          }
          input.key = (await k.text()).trim();
        }
        if (op === "check" || op === "review" || op === "history") {
          const file = archive.current?.files?.[0];
          if (!file || file.size > 32 * 1024 * 1024 + 80) {
            warn("Choose an Agents Upstairs encrypted archive up to 32 MB.");
            return;
          }
          input.file = await encoded(file);
        }
        if (!active()) return;
        const res = await api(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        });
        if (!res.ok) throw Error();
        const bytes = res.headers.get("content-type")?.includes("octet-stream");
        const result = bytes ? await res.blob() : await res.json();
        if (!active()) return;
        if (result.reason) {
          show(undefined);
          warn(result.reason);
          return;
        }
        if (op === "check") show(result);
        if (op === "history")
          remember({
            fingerprint: result.fingerprint,
            checked: result.checked,
          });
        if (bytes || op === "history" || op === "key" || op === "review") {
          const blob = bytes
            ? result
            : op === "history"
              ? new Blob([
                  Uint8Array.from(atob(result.history), (c) => c.charCodeAt(0)),
                ])
              : new Blob([op === "key" ? result.key : JSON.stringify(result)]);
          const link = document.createElement("a");
          link.href = URL.createObjectURL(blob);
          const label = bytes ? res.headers.get("X-Backup-Key-Label") : result.keyLabel;
          link.download =
            office +
            "-" +
            (label && /^[a-f0-9]{16}$/.test(label) ? label + "-" : "") +
            Date.now() +
            (bytes
              ? ".cosbak"
              : op === "history"
                ? ".coshistory"
                : op === "key"
                  ? ".coskey"
                  : ".review.json");
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 30000);
          say(
            op === "key"
              ? "Key downloaded. Store it separately and select it below."
              : "Download requested. Check your downloads.",
          );
        }
      }
      const r = await api(path);
      if (!r.ok) throw Error();
      const data = await r.json();
      if (active()) update(data);
    } catch {
      if (active()) {
        show(undefined);
        update(undefined);
        warn(
          "Unable to finish. Check the company, key, archive and office pause status, then refresh.",
        );
      }
    } finally {
      if (active()) working(false);
    }
  }
  return (
    <>
      <button
        onClick={() => {
          dialog.current?.showModal();
          void run("status");
        }}
      >
        <Archive />
        Backups
      </button>
      {createPortal(
        <dialog
          className="backupSheet"
          aria-label="Company backups"
          ref={dialog}
          onClose={() => {
            generation.current++;
            reset();
            update(undefined);
            working(false);
            if (key.current) key.current.value = "";
            if (archive.current) archive.current.value = "";
          }}
        >
          <header>
            <h2>Company backups</h2>
            <button onClick={() => dialog.current?.close()}>Close</button>
          </header>
          {status?.recovered && <RecoveredHistory key={office} office={office} saved={status.recovered}/>}
          <p>
            For <b>{office}</b> only. Save team records, goals, conversations,
            notes and project evidence. Tools, approvals and credentials stay
            out.
          </p>
          <p>
            Test your copy while this office is available. Save its history
            below to review records offline if you lose this installation.
          </p>
          <fieldset disabled={busy}>
            <legend>1 · Keep your key safe</legend>
            <p>Match the key label in the filenames. Keep keys separate from copies. Test a restore to confirm the match.</p>
            <button onClick={() => run("key")}>Download new key</button>
            <label>
              Recovery key
              <input type="file" ref={key} onChange={reset} />
            </label>
            <button className="seal" onClick={() => run("export")}>
              Save encrypted copy
            </button>
          </fieldset>
          <fieldset disabled={busy}>
            <legend>2 · Test your copy</legend>
            <label>
              Encrypted archive
              <input type="file" ref={archive} onChange={reset} />
            </label>
            <button onClick={() => run("check")}>Check isolated restore</button>
            {report && (
              <div role="status">
                <h3>Verified in {report.elapsed} ms</h3>
                <span className="keyHint">Key {report.keyLabel}</span>
                <p>{date(report.created)} · Paused · 0 permissions granted</p>
                <p>
                  {report.counts
                    .map((r) => r.count + " " + r.section)
                    .join(" · ")}
                </p>
                <p>
                  {report.excluded} records excluded after checking current
                  changes and deletions.
                </p>
                <div className="historyProof">
                  <h3>Prepare for device loss</h3>
                  <p>
                    Save a separate history file for this copy. Refresh it after
                    deletions or team changes. It cannot check later changes
                    once the office is lost.
                  </p>
                  <button onClick={() => run("history")}>
                    Save recovery history
                  </button>
                  {proof && (
                    <div role="status">
                      <p>
                        Checked through {date(proof.checked)}. Keep this
                        fingerprint in a trusted place separate from the files.
                      </p>
                      <code>{proof.fingerprint}</code>
                      <details>
                        <summary>How to check offline</summary>
                        <p>
                          In an installed Community folder, substitute your file
                          paths and saved fingerprint. This shows counts only.
                        </p>
                        <code>
                          npm run recover:offline -- {office} copy.cosbak
                          history.coshistory key.coskey FINGERPRINT
                        </code>
                      </details>
                    </div>
                  )}
                </div>
                <button
                  onClick={() => {
                    if (
                      confirm(
                        "Download an unencrypted copy containing private records for manual review?",
                      )
                    )
                      void run("review");
                  }}
                >
                  Download plaintext for review
                </button>
              </div>
            )}
          </fieldset>
          <div role="alert">{error}</div>
          <div role="status">{busy ? "Working…" : message}</div>
          <fieldset disabled={busy}>
            <legend>Daily copies · optional</legend>
            <p>
              Stored in this same database. Keep seven recent copies and up to
              four older weekly copies. Download copies to another device.
            </p>
            {status?.gap && <Coverage gap={status.gap} date={date} />}
            {(status?.plan || status?.drill) && (
              <dl className="backupCheck">
                <dt>{status.plan ? "Daily recovery key" : "Last key tested"}</dt>
                <dd><span className="keyHint">{status.plan?.keyLabel || status.drill?.keyLabel ? "Key " + (status.plan?.keyLabel ?? status.drill?.keyLabel) : "Key label unavailable"}</span></dd>
                {status.drill ? (
                  <>
                    <dt>Last restore test</dt>
                    <dd>{date(status.drill.verified)}</dd>
                    <dt>Copy tested</dt>
                    <dd>{date(status.drill.created)}</dd>
                  </>
                ) : (
                  <>
                    <dt>Last restore test</dt>
                    <dd role="alert">No check on file. Test a copy above.</dd>
                  </>
                )}
              </dl>
            )}
            {status &&
              (status.plan ? (
                <>
                  <p>
                    {status.plan.failed
                      ? "Last copy failed. Retrying hourly."
                      : status.plan.due <= Date.now()
                        ? "Due when the office can run."
                        : "Next copy " + date(status.plan.due)}
                  </p>
                  <button onClick={() => run("disable")}>
                    Stop daily copies
                  </button>
                </>
              ) : report ? (
                <button onClick={() => run("enable")}>
                  Enable daily copies
                </button>
              ) : (
                <p>Off. Verify a copy above to enable.</p>
              ))}
            <button onClick={() => run("status")}>Refresh</button>
            {status?.copies.map((c) => (
              <div key={c.id} className="backupCopy">
                <span className="keyHint">{c.keyLabel ? "Key " + c.keyLabel : "Key label unavailable"}</span>
                <small>
                  {c.verified
                    ? "Restore checked " + date(c.verified)
                    : "Restore not checked"}
                </small>
                <button onClick={() => run("download", c.id)}>
                  Download {date(c.created)} · {Math.ceil(c.size / 1024)} KB
                </button>
              </div>
            ))}
          </fieldset>
        </dialog>,
        document.body,
      )}
    </>
  );
}

function Coverage({
  gap,
  date,
}: {
  gap: { due: number; resumed: number; missed: number };
  date: (n: number) => string;
}) {
  const headingId = useId();

  if (gap.missed <= 0) {
    return null;
  }

  const copyWord = gap.missed === 1 ? "copy was" : "copies were";

  return (
    <section className="backupGap" aria-labelledby={headingId}>
      <h3 id={headingId}>Last backup gap</h3>
      <p>
        {gap.missed} daily {copyWord} missed before backups caught up. A later
        copy cannot recreate earlier versions.
      </p>
      <dl>
        <div>
          <dt>First missed daily copy</dt>
          <dd>{date(gap.due)}</dd>
        </div>
        <div>
          <dt>Catch-up completed</dt>
          <dd>{date(gap.resumed)}</dd>
        </div>
      </dl>
      <p>
        Download the latest copy and check its restore before relying on it.
      </p>
    </section>
  );
}
