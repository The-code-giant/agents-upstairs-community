import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, ArrowUpRight } from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import type { WorkProject } from "../projects/taskHandoff";
import { ResearchReply } from "../research/ResearchReply";
import { ReplyText } from "../research/ReplyMarkdown";
import { workTitle } from "../projects/WorkReview";
import { draftBody } from "../projects/draftBody";
import { ReviewDecision } from "../projects/WorkIndex";
import { managerOwnsProject } from "../projects/taskScope";
import { SharedEvidence } from "../research/SharedEvidence";
import "./chatResult.css";

type Desk = ReturnType<OfficeService["view"]>;

function ReviewBody({
  p,
  name,
}: {
  p: WorkProject;
  name: (id: string) => string;
}) {
  const [original, setOriginal] = useState(false);
  const receipt = p.websiteSelection;
  const renderText = (text: string) =>
    original ? (
      <pre className="resultOriginal">{text}</pre>
    ) : receipt ? (
      <ResearchReply reply={text} evidence={receipt.lines} />
    ) : (
      <ReplyText text={text} />
    );
  return (
    <>
      <div className="resultTools">
        {workTitle(p.goal) !== p.goal && (
          <details>
            <summary>Full brief</summary>
            <p>{p.goal}</p>
          </details>
        )}
        <button
          type="button"
          aria-pressed={original}
          onClick={() => setOriginal(!original)}
        >
          Original text
        </button>
      </div>
      {p.summary && (
        <section aria-label="Manager summary" className="resultSummary">
          <h3>Manager summary</h3>
          {renderText(p.summary)}
        </section>
      )}
      {p.tickets.map((t, i) => (
        <article key={t.id} className="resultDraft">
          <h3>
            {name(t.employee)}{" "}
            <span>Draft {p.comparisons[i].versions.length}</span>
          </h3>
          {(t.task !== p.goal || t.criteria) && (
            <details>
              <summary>
                {t.task === p.goal
                  ? "Review criteria"
                  : t.criteria
                    ? "Assignment and review criteria"
                    : "Assignment"}
              </summary>
              {t.task !== p.goal && <p>{t.task}</p>}
              {t.criteria && (
                <p>
                  <b>Done when</b>
                  <br />
                  {t.criteria}
                </p>
              )}
            </details>
          )}
          {t.output && renderText(original ? t.output : draftBody(t.output))}
        </article>
      ))}
      {receipt && <SharedEvidence receipt={receipt} />}
    </>
  );
}

// Owner-only projection of the same Work revision. Never copy drafts into conversation state.
export function ChatResult({
  p,
  desk,
  busy,
  send,
  go,
}: {
  p: WorkProject;
  desk: Desk;
  busy: boolean;
  send: (action?: object) => Promise<Desk | undefined>;
  go: () => void;
}) {
  const title = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const [review, show] = useState<string>();
  const [pending, lock] = useState(false);
  const [unknown, flag] = useState(false);
  const submitting = useRef(false);
  const eligible =
    !managerOwnsProject(p) && p.state === "Ready" &&
    !p.running &&
    !p.memory.stale &&
    !p.recoveryHeld &&
    !!p.reviewDigest;
  const current = eligible && review === p.reviewDigest;
  const accepted = p.state === "Complete" && p.acceptedInternally;
  useLayoutEffect(() => {
    if (!review) {
      if (restore.current) (trigger.current ?? restore.current).focus();
      restore.current = null;
      return;
    }
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, [review]);

  async function accept() {
    if (!current || busy || submitting.current || unknown) return;
    submitting.current = true;
    lock(true);
    try {
      const next = await send({
        kind: "change",
        op: "accept",
        id: p.id,
        revision: p.revision,
        digest: review,
      });
      if (!next?.projects.some((x) => x.id === p.id && x.acceptedInternally))
        flag(true);
    } catch {
      flag(true);
    } finally {
      lock(false);
      submitting.current = false;
    }
  }
  async function refresh() {
    if (pending || submitting.current) return;
    lock(true);
    try {
      const latest = await send();
      if (latest?.projects.some((x) => x.id === p.id)) flag(false);
    } finally {
      lock(false);
    }
  }
  function close() {
    modal.current?.close();
    show(undefined);
  }
  return (
    <>
      {eligible && (
        <button
          type="button"
          aria-haspopup="dialog"
          className="readResult"
          ref={trigger}
          onClick={(e) => {
            restore.current = e.currentTarget.closest("article");
            show(p.reviewDigest);
          }}
        >
          Review here
        </button>
      )}
      {review &&
        createPortal(
          <dialog
            ref={modal}
            className="chatResult"
            aria-labelledby={title}
            onCancel={(e) => {
              e.preventDefault();
              close();
            }}
          >
            <div className="resultBar">
              <h2 id={title}>Project review</h2>
              <button
                aria-label="Close project review"
                type="button"
                onClick={close}
              >
                <X size={18} />
              </button>
            </div>
            <div className="resultContent workOutput">
              <strong>{workTitle(p.goal)}</strong>
              {accepted ? (
                <p role="status">
                  Accepted for internal use. Nothing was sent or published.
                </p>
              ) : unknown ? (
                <>
                  <p role="alert">
                    We couldn’t confirm your decision. Check the project before
                    trying again.
                  </p>
                  <button
                    type="button"
                    disabled={pending || busy}
                    onClick={refresh}
                  >
                    Check status
                  </button>
                </>
              ) : !current ? (
                <p role="alert">
                  This review is no longer current. Check the latest project in
                  Work.
                </p>
              ) : (
                <>
                  <ReviewBody
                    p={p}
                    name={(id) =>
                      desk.people.find((x) => x.id === id)?.name ??
                      "Former teammate"
                    }
                  />
                  <ReviewDecision
                    key={review}
                    p={p}
                    busy={busy || pending}
                    accept={accept}
                  />
                </>
              )}
              <button
                type="button"
                className="resultLink"
                onClick={() => {
                  close();
                  go();
                }}
              >
                {current && !unknown
                  ? "Feedback and details in Work"
                  : "Open in Work"}{" "}
                <ArrowUpRight size={16} />
              </button>
            </div>
          </dialog>,
          document.body,
        )}
    </>
  );
}
