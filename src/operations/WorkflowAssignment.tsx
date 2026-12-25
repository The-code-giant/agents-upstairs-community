import { useEffect, useRef, useState } from "react";
import type { Host } from "../../server/operations/workflows";
import type { Office } from "../contracts";
import "./workflowAssignment.css";

type View = ReturnType<Host["view"]>;
type Mission = View["missions"][number];
type Grant = View["grants"][number];

export function WorkflowAssignment({
  office,
  v,
  grant,
  call,
  load,
}: {
  office: Office;
  v: View;
  grant: Grant;
  call: (body: object) => Promise<Mission>;
  load: (body: object) => Promise<boolean>;
}) {
  const key = "workflow-text:" + office + ":" + grant.generation;
  const [goal, edit] = useState(() => sessionStorage.getItem(key) ?? "");
  const [recall, include] = useState(false);
  const [error, warn] = useState("");
  const [notice, notify] = useState("");
  const [plan, review] = useState<Mission>();
  const [busy, wait] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const generation = grant.generation;
  const args = { generation, objective: goal, recall };
  const unavailable = grant.employees.some(
    (id) => !v.people.some((x) => x.id === id),
  );
  const existing = plan && v.missions.some((m) => m.id === plan.id);
  useEffect(() => {
    if (plan) dialog.current?.showModal();
  }, [plan]);
  function back() {
    if (pending.current) return;
    dialog.current?.close();
    review(undefined);
    field.current?.focus();
  }
  async function inspectPlan() {
    if (pending.current) return;
    pending.current = true;
    wait(true);
    warn("");
    notify("");
    try {
      const m = await call({ ...args, kind: "plan" });
      if (!field.current?.isConnected) return;
      if (
        m.office !== office ||
        m.grant.generation !== generation ||
        m.objective !== goal.trim() ||
        m.grant.hash !== grant.hash ||
        JSON.stringify(m.grant.employees) !== JSON.stringify(grant.employees) ||
        (!recall && (m.refs.length || m.lesson))
      )
        throw Error();
      review(m);
    } catch {
      warn(
        "Couldn’t prepare the review. Check the assigned employees and your connection, then try again.",
      );
    } finally {
      pending.current = false;
      wait(false);
    }
  }
  async function approve() {
    if (!plan || pending.current || unavailable || existing || v.paused) return;
    pending.current = true;
    wait(true);
    const accepted = await load({
      ...args,
      kind: "queue",
      digest: plan.id,
      confirm: true,
    });
    pending.current = false;
    wait(false);
    if (accepted && sessionStorage.getItem(key) === goal)
      sessionStorage.removeItem(key);
    if (!field.current?.isConnected) return;
    back();
    if (!accepted) {
      warn(
        "Start wasn’t confirmed. Check the work board before reviewing this goal again.",
      );
      return;
    }
    edit("");
    include(false);
    notify("Assignment submitted. Follow its progress on the work board.");
  }
  return (
    <form
      className="workflowAssignment"
      onSubmit={(e) => {
        e.preventDefault();
        void inspectPlan();
      }}
    >
      <label>
        What should this team deliver?
        <textarea
          ref={field}
          required
          minLength={8}
          maxLength={1200}
          rows={3}
          value={goal}
          readOnly={busy}
          onChange={(e) => {
            const text = e.currentTarget.value;
            edit(text);
            warn("");
            notify("");
            if (text) sessionStorage.setItem(key, text);
            else sessionStorage.removeItem(key);
          }}
        />
      </label>
      <label className="flag">
        <input
          type="checkbox"
          checked={recall}
          disabled={busy}
          onChange={(e) => include(e.currentTarget.checked)}
        />{" "}
        Include approved workflow lessons and matching company notes
      </label>
      <div className="missionActions">
        <button
          className="primary"
          disabled={busy || unavailable || goal.trim().length < 8}
        >
          Review assignment
        </button>
        <small>
          {unavailable
            ? "An assigned employee is unavailable. Check Team before starting."
            : "Preview uses no tokens. Only the draft text stays in this tab."}
        </small>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {plan && (
        <dialog
          ref={dialog}
          className="flowApproval"
          aria-label="Review workflow assignment"
          onCancel={(e) => {
            e.preventDefault();
            back();
          }}
        >
          <section tabIndex={0} aria-label="Assignment details">
            <div className="flowIntro">
              <small>Review assignment · {plan.grant.spec.title}</small>
              <h2>Who will do the work?</h2>
              <p>{plan.objective}</p>
            </div>
            <ol>
              {plan.grant.spec.steps.map((s, i) => (
                <li key={i}>
                  <strong>
                    {v.people.find((p) => p.id === plan.grant.employees[i])
                      ?.name ?? "Unavailable"}{" "}
                    · {s.title}
                  </strong>
                  <p>{s.instruction}</p>
                  <small>Must include {s.required.join(", ")}</small>
                </li>
              ))}
            </ol>
            <h3>Shared with the team</h3>
            <p>
              {plan.grant.spec.steps.length > 1
                ? "Each employee receives the goal and earlier results."
                : "The employee receives the goal."}{" "}
              {!recall
                ? "No company memory included."
                : !plan.refs.length && !plan.lesson
                  ? "No matching memory found."
                  : ""}
            </p>
            {plan.refs.map((x) => (
              <blockquote key={x.id}>
                <strong>{x.source || "Company note"}</strong>
                <p>{x.text}</p>
              </blockquote>
            ))}
            {plan.lesson && (
              <blockquote>
                <strong>Approved lesson</strong>
                <p>{plan.lesson.text}</p>
              </blockquote>
            )}
            <p>
              Starting uses your shared Codex allowance. Retries count too. This
              workflow prepares internal work only.
            </p>
            {(existing || v.paused || unavailable) && (
              <p role="alert">
                {existing
                  ? "Already on the work board."
                  : v.paused
                    ? "This office is paused."
                    : "An employee is unavailable. Check Team."}
              </p>
            )}
          </section>
          <footer>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={back}
            >
              Edit goal
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy || v.paused || unavailable || !!existing}
              onClick={approve}
            >
              {busy ? "Starting…" : "Authorize workflow"}
            </button>
          </footer>
        </dialog>
      )}
    </form>
  );
}
