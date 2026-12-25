import { useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, CirclePause, ListChecks, Settings2 } from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import type { Choices } from "../../server/runtime/runSettings";
import { reportingPaths } from "../team/reportingPaths";
import { workTitle } from "../projects/WorkReview";
import "./impactReview.css";

type Desk = ReturnType<OfficeService["view"]>;
type Project = Desk["projects"][number];
type Action = {
  op: string;
  id: string;
  revision: number;
  employee?: unknown;
  text?: string;
  extraRuns?: number;
  finding?: string;
  ticket?: string;
  correction?: { runs: number; extra: number };
  settings?: Choices;
  routing?: Record<string, Choices>;
};
const titles: Record<string, string> = {
  pause: "Pause this project?",
  replace: "Restart this step?",
  queue: "Queue these instructions?",
  settings: "Update remaining steps?",
  revise: "Request a new draft?",
  delegate: "Change the writer?",
  cancel: "Cancel this project?",
};
const confirmLabel: Record<string, string> = {
  pause: "Confirm pause",
  replace: "Restart step",
  queue: "Queue instructions",
  settings: "Apply settings",
  revise: "Confirm revision",
  delegate: "Confirm handoff",
  cancel: "Confirm cancellation",
};
function setting(c: Choices | undefined, inherit: string) {
  return [
    c?.model || inherit,
    c?.effort,
    c?.priority ? c.priority + " priority" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
function Consequences({ p, a, data }: { p: Project; a: Action; data: Desk }) {
  const name = (id: string) =>
    data.people.find((e) => e.id === id)?.name ??
    data.former.find((e) => e.id === id)?.name ??
    "Former employee";
  const current = name(p.actor);
  const op = a.op;
  const reads = p.reads?.filter((r) => !r.result) ?? [];
  const index = a.correction
    ? p.tickets.findIndex((t) => t.id === a.ticket)
    : p.revisionStart;
  const target = p.tickets[index];
  const revising = op === "revise" || op === "delegate";
  const writer =
    typeof a.employee === "string"
      ? name(a.employee)
      : target
        ? name(target.employee)
        : current;
  const reviewers = revising
    ? reportingPaths(data.seats, name(p.manager)).paths.get(writer)
    : undefined;
  const later = [...p.tickets.slice(index + 1), ...(p.queuedRevisions ?? [])];
  const stopping = ["pause", "replace", "cancel"].includes(op);
  const extra = a.correction?.extra ?? a.extraRuns ?? 0;
  const recorded = p.used + (p.quotaWait?.attempts ?? 0);
  return (
    <>
      <div className="impactProject">
        <b>{workTitle(p.goal)}</b>
        <small>
          Revision {p.revision} · {p.state}
        </small>
      </div>
      {revising && target ? (
        <>
          <h4>
            Task {index + 1} · {target.task}
          </h4>
          <p className="impactPeople">
            {op === "delegate" && (
              <>
                {name(target.employee)} <ArrowRight size={16} />
              </>
            )}
            <b>{writer}</b>
          </p>
          <p>
            Review by {reviewers?.join(" → ") || name(p.manager)}.{" "}
            {target.output
              ? "The current draft stays in history and needs a fresh review."
              : "The writer will receive your instructions."}
          </p>
          {p.handoffRequired && a.employee && a.employee !== target.employee ? (
            <section className="handoverBrief" aria-label="Handover summary">
              <strong>What {writer} receives</strong>
              <p>Completion criteria · {target.criteria}</p>
              {p.success && <p>Project requirements · {p.success}</p>}
              {p.due && <p>Due · {p.due}</p>}
              <p>
                Your handover replaces earlier project comments and answers for
                all remaining steps. Include any directions that still apply.
              </p>
              <details>
                <summary>What carries forward</summary>
                <p>
                  The project goal, task and your instructions below. Private
                  chats and the previous writer’s private notes stay separate.
                </p>
                {p.attachment && <p>Shared reference · {p.attachment}</p>}
                {p.reads?.map((t) => (
                  <p key={t.step}>
                    {t.question} · {t.result || "Pending"}
                  </p>
                ))}
                {p.tickets.slice(Math.max(0, index - 3), index).map((t) => (
                  <p key={t.id}>
                    {t.task} · {t.output?.slice(0, 1200)}
                  </p>
                ))}
                {(p.recall || p.lessonIds?.length) && (
                  <p>
                    Saved knowledge is checked against the recipient’s current
                    access.
                  </p>
                )}
              </details>
            </section>
          ) : null}
          {later.length > 0 && (
            <details open>
              <summary>Later tasks to repeat · {later.length}</summary>
              <ol>
                {later.map((t) => (
                  <li key={t.id}>{t.task}</li>
                ))}
              </ol>
            </details>
          )}
          {p.document?.state === "Approved" && (
            <p>
              Changing the writer or review path ends private document access.
            </p>
          )}
        </>
      ) : (
        <p className="impactPeople">
          <b>
            {reads.length
              ? reads.map((r) => name(r.employee)).join(", ")
              : current}
          </b>{" "}
          · {p.running ? "In progress" : "Current assignment"}
        </p>
      )}
      {op === "pause" && (
        <p>
          Work waits for you to resume it. Finished drafts remain available.
        </p>
      )}
      {op === "cancel" && (
        <p>
          Remaining tasks stop permanently. Earlier drafts stay visible.
          Project-only access ends.
        </p>
      )}
      {op === "replace" && (
        <p>
          {reads.length
            ? "Unfinished reads restart with their original questions. Only the writer’s instructions change."
            : "The same person restarts this step with the new instructions."}{" "}
          Earlier owner directions are replaced. Completed drafts stay in
          history.
        </p>
      )}
      {op === "queue" && (
        <p>
          {reads.length
            ? "The writer receives this after all reads."
            : p.state === "Assigned"
              ? "The next reviewer receives this with the draft."
              : "The current decision is set aside and reconsidered with this note."}{" "}
          The running step continues.
        </p>
      )}
      {op === "settings" && (
        <>
          <p>
            Current assignment · {p.effective.model} · {p.effective.effort} ·{" "}
            {p.effective.priority} priority
          </p>
          <h4>New choices</h4>
          <dl>
            {[["Project", a.settings], ...Object.entries(a.routing ?? {})].map(
              ([stage, c]) => (
                <div key={String(stage)}>
                  <dt>{String(stage)}</dt>
                  <dd>
                    {setting(
                      c as Choices,
                      stage === "Project"
                        ? "Employee default"
                        : "Project default",
                    )}
                  </dd>
                </div>
              ),
            )}
          </dl>
          <p>
            Priority orders eligible work. It cannot interrupt a running task.
            Employee defaults and completed work stay unchanged.
          </p>
        </>
      )}
      {a.finding && p.managerCorrection?.proof===a.finding && <>
        <strong>{name(p.manager)}’s feedback for {writer}</strong>
        <blockquote>{p.managerCorrection.feedback}</blockquote>
        <p>{writer} receives these instructions and their current draft. This correction and review need {p.managerCorrection.runs} runs. Unused extra runs expire at the next stop.</p>
      </>}
      {a.text && <blockquote>{a.text}</blockquote>}
      {stopping && <p>Started runs still count. Late results are discarded.</p>}
      {stopping && p.afterStep && (
        <div className="impactWarning">
          This queued instruction will be withdrawn.
          <blockquote>{p.afterStep.text}</blockquote>
        </div>
      )}
      {op === "pause" && p.document?.state === "Approved" && (
        <p className="impactWarning">
          Private access ends. Resuming omits the excerpt.
        </p>
      )}
      {stopping && p.managerPermission && (
        <p className="impactWarning">
          The pending checklist installation will be canceled.
        </p>
      )}
      {a.correction && (
        <p>
          {a.correction.runs} runs for the new drafts and their reviews. Daily
          limits still apply.
        </p>
      )}
      <div className="impactBudget">
        <b>
          Project limit · {p.limit} runs
          {extra > 0 ? " → " + (p.limit + extra) + " runs" : ""}
        </b>
        <small>
          {recorded} recorded so far.{" "}
          {op === "pause" || op === "cancel"
            ? "No new runs for this project."
            : recorded >= p.limit + extra
              ? "No runs left. More work needs approval."
              : "Eligible work may start immediately within your limits."}
        </small>
      </div>
    </>
  );
}

export function useImpactReview(
  p: Project | undefined,
  data: Desk,
  send: (action: object) => Promise<Desk | undefined>,
  busy: boolean,
) {
  const [preview, set] = useState<{
    project: Project;
    action: Action;
    desk: Desk;
  }>();
  const ref = useRef<HTMLDialogElement>(null);
  const pending = useRef<((ok: boolean) => void) | null>(null);
  function finish(ok: boolean) {
    const resolve = pending.current;
    pending.current = null;
    ref.current?.close();
    set(undefined);
    resolve?.(ok);
  }
  useLayoutEffect(() => {
    if (preview && ref.current && !ref.current.open) ref.current.showModal();
  }, [preview]);
  useLayoutEffect(
    () => () => {
      pending.current?.(false);
      pending.current = null;
    },
    [],
  );
  useLayoutEffect(() => {
    if (preview && preview.project.id !== p?.id) finish(false);
  }, [p?.id, preview]);
  async function apply(raw: object) {
    const action = raw as Action;
    if (!Object.hasOwn(titles, action.op)) return send(raw);
    if (
      !p ||
      busy ||
      pending.current ||
      p.id !== action.id ||
      action.revision !== p.revision
    )
      return;
    const ok = await new Promise<boolean>((resolve) => {
      pending.current = resolve;
      approve(false);
      set({ project: p, desk: data, action });
    });
    if (ok) return send({ ...raw, impactKey: p.impactKey });
  }
  const [approved, approve] = useState(false);
  const increase = preview?.action.correction?.extra ?? (preview?.action.finding ? preview.action.extraRuns ?? 0 : 0);
  const finding = preview?.action.finding;
  const stale = preview?.project.impactKey !== p?.impactKey || !!(finding && (
    preview?.project.managerCorrection?.proof !== finding ||
    p?.managerCorrection?.proof !== finding ||
    p.managerCorrection.writer !== preview.action.employee ||
    p.managerCorrection.extra !== preview.action.extraRuns ||
    p.managerCorrection.feedback !== preview.project.managerCorrection.feedback
  ));
  const op = preview?.action.op ?? "";
  const Icon =
    op === "pause" ? CirclePause : op === "settings" ? Settings2 : ListChecks;
  const dialog = preview && (
    <dialog
      ref={ref}
      className="impactReview"
      aria-labelledby="impact-title"
      onCancel={(e) => {
        e.preventDefault();
        finish(false);
      }}
    >
      <header>
        <Icon size={22} />
        <h3 id="impact-title">{titles[op]}</h3>
      </header>
      <div className="impactBody">
        <Consequences
          p={preview.project}
          a={preview.action}
          data={preview.desk}
        />
      </div>
      {increase > 0 && (
        <label className="impactWarning">
          <input
            type="checkbox"
            checked={approved}
            onChange={(e) => approve(e.target.checked)}
          />{" "}
          Allow {increase} extra {increase === 1 ? "run" : "runs"} for this
          revision
        </label>
      )}
      {stale && (
        <p className="impactWarning" role="alert">
          Work changed. Go back and review the latest step.
        </p>
      )}
      <footer>
        <button type="button" autoFocus onClick={() => finish(false)}>
          Go back
        </button>
        <button
          className="btn"
          type="button"
          disabled={busy || stale || (increase > 0 && !approved)}
          onClick={() => finish(true)}
        >
          {confirmLabel[op]}
        </button>
      </footer>
    </dialog>
  );
  return { apply, dialog };
}
