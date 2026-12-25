import { useId, useRef, useState } from "react";
import { Columns3, X, FileText, ClipboardCheck, BookOpen } from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import { DraftText } from "./DraftText";
import "./draftComparison.css";
type Project = ReturnType<OfficeService["view"]>["projects"][number];
export function DraftComparison({
  project: p,
  index,
  name,
}: {
  project: Project;
  index: number;
  name: (id: string) => string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [selected, select] = useState<number>();
  const ticket = p.tickets[index],
    audit = p.comparisons[index];
  const versions = audit.versions;
  const version = versions.find((v) => v.entry === selected);
  const draft = version && p.log[version.entry];
  const findings = version?.findings.map((i) => p.log[i]) ?? [];
  const current = version === versions.at(-1) && audit.current;
  const historic =
    (p.state === "Ready" && !p.reviewDigest) ||
    !current ||
    !audit.bound ||
    !audit.chainCurrent ||
    (ticket.accepted && !audit.valid);
  const returned = findings.some((f) => f.returned);
  const doc = p.document?.state === "Released" ? p.document : undefined;
  const phase = historic
    ? "Outdated review"
    : returned
      ? "Changes requested"
      : audit.valid
        ? p.state === "Complete"
          ? "Completed review"
          : "Reviewed draft"
        : findings.length
          ? "Review in progress"
          : "Awaiting review";
  return (
    <>
      <button
        type="button"
        onClick={() => {
          select(versions.at(-1)!.entry);
          dialog.current?.showModal();
        }}
      >
        <Columns3 size={15} />
        Compare drafts
      </button>
      <dialog
        className="draftComparison"
        ref={dialog}
        aria-labelledby={heading}
        onClose={() => select(undefined)}
      >
        <div className="compareHead">
          <div>
            <small>Task {index + 1} · Internal work</small>
            <h2 id={heading}>Compare drafts</h2>
          </div>
          <button
            type="button"
            aria-label="Close comparison"
            onClick={() => dialog.current?.close()}
          >
            <X size={18} />
          </button>
        </div>
        {version && draft && (
          <>
            <div className="comparePick">
              <label>
                Draft version
                <select
                  value={selected}
                  onChange={(e) => select(Number(e.target.value))}
                >
                  {versions.map((v, i) => (
                    <option key={v.entry} value={v.entry}>
                      Version {i + 1} ·{" "}
                      {new Date(p.log[v.entry].at).toLocaleString()}
                    </option>
                  ))}
                </select>
              </label>
              <div role="status" data-current={!historic && audit.valid}>
                {phase}
              </div>
            </div>
            {historic && (
              <p className="compareWarning">
                History only. These findings cannot approve the current work.{" "}
                {version !== versions.at(-1)
                  ? "A newer draft exists."
                  : !current
                    ? "The saved draft no longer matches."
                    : !audit.bound
                      ? "Check the findings below."
                      : !audit.chainCurrent
                        ? "The reporting chain or an earlier task requires review."
                        : p.reviewUntil && p.reviewUntil <= Date.now()
                          ? "The review expired."
                          : "Request a new review."}
              </p>
            )}
            <div className="compareGrid" key={version.entry}>
              <div tabIndex={0} role="region" aria-label="Source and criteria">
                <h3>
                  <BookOpen size={17} />
                  Source
                </h3>
                <small>Current brief</small>
                {historic && (
                  <p>
                    This is the current project context. The original source for
                    this version may differ.
                  </p>
                )}
                <strong>{p.goal}</strong>
                {p.followUp && <p>{p.followUp}</p>}
                {ticket.task !== p.goal && <p>{ticket.task}</p>}
                <p>{ticket.criteria}</p>
                {p.success && (
                  <>
                    <small>Project criteria</small>
                    <p>{p.success}</p>
                  </>
                )}
                {p.attachment && (
                  <>
                    <small>Reference material</small>
                    <p>{p.attachment}</p>
                  </>
                )}
                {p.reads?.map((r) => (
                  <div key={r.step}>
                    <small>
                      {name(r.employee)} · {r.question}
                    </small>
                    <p>{r.result}</p>
                  </div>
                ))}
                {p.tickets.slice(0, index).map((prior, j) => (
                  <details key={prior.id}>
                    <summary>Previous task · {j + 1}</summary>
                    <strong>{prior.task}</strong>
                    {prior.output && <DraftText raw={prior.output} />}
                  </details>
                ))}
                {doc && (
                  <>
                    <small>Document record · {doc.state}</small>
                    <p>
                      {doc.page?.url ?? doc.name} · Lines {doc.first}–{doc.last}
                    </p>
                    <small>
                      Private excerpts stay outside this comparison.
                    </small>
                    <details>
                      <summary>Source fingerprints</summary>
                      <p>File · {doc.fileHash}</p>
                      <p>Excerpt · {doc.excerptHash}</p>
                      <p>Release · {doc.releasedHash}</p>
                      {doc.page && (
                        <p>
                          {doc.page.sample ? "Sample" : "Page"} ·{" "}
                          {new Date(doc.page.at).toLocaleString()} ·{" "}
                          {doc.page.hash}
                        </p>
                      )}
                    </details>
                  </>
                )}
              </div>
              <div tabIndex={0} role="region" aria-label="Saved draft">
                <h3>
                  <FileText size={17} />
                  Draft {versions.indexOf(version) + 1}
                </h3>
                <small>
                  {draft.actorName || name(draft.person)} ·{" "}
                  {draft.revision !== undefined &&
                    "Revision " + draft.revision + " · "}
                  {new Date(draft.at).toLocaleString()}
                </small>
                <DraftText key={version.entry} raw={draft.text} />
                <details>
                  <summary>Draft fingerprint</summary>
                  <p>SHA-256 · {version.hash}</p>
                </details>
              </div>
              <div tabIndex={0} role="region" aria-label="Reviewer findings">
                <h3>
                  <ClipboardCheck size={17} />
                  Findings
                </h3>
                {!findings.length && (
                  <p>No review recorded for this version.</p>
                )}
                {findings.map((f, i) => (
                  <div key={i} className="finding">
                    <strong>{f.actorName || name(f.person)}</strong>
                    <small>
                      {f.returned ? "Requested changes" : "Review"} ·{" "}
                      {new Date(f.at).toLocaleString()}
                    </small>
                    <p>{f.text}</p>
                    <small>
                      {audit.issues[version.findings[i]] ??
                        "Draft · " + version.hash.slice(0, 12)}
                    </small>
                  </div>
                ))}
              </div>
            </div>
            <small>
              Read-only comparison. Use the project controls for corrections and
              internal acceptance.
            </small>
          </>
        )}
      </dialog>
    </>
  );
}
