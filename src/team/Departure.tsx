import { useState } from "react";
import { api } from "../api";
import type { Office } from "../contracts";
import type { OfficeService } from "../../server/operations/officeService";
type Impact = ReturnType<OfficeService["departure"]>;
export function Departure({
  office,
  id,
  done,
  disabled,
}: {
  office: Office;
  id: string;
  done: () => void;
  disabled: boolean;
}) {
  const [review, show] = useState<Impact>(),
    [successor, select] = useState(""),
    [writing, compose] = useState(false),
    [text, write] = useState(""),
    [recipient, choose] = useState(""),
    [days, retain] = useState(30),
    [busy, lock] = useState(false),
    [error, warn] = useState("");
  const ready = !writing || (review?.handover && review.handover.recipient === recipient &&
    review.handover.text === text.trim() && review.handover.days === days);
  function reset() {
    compose(false);
    write("");
    choose("");
    retain(30);
    select("");
    show(undefined);
  }
  async function request(confirm = false, preview = false) {
    if (confirm && !ready) return;
    lock(true);
    warn("");
    try {
      const response = await api("/api/" + office + "/desk", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: confirm ? "retire" : "departure",
          employee: id,
          handover: preview ? {recipient, text, days} : confirm && writing ? review?.handover : undefined,
          digest: review?.digest,
          successor: confirm && successor ? successor : undefined,
        }),
      });
      if (!response.ok) throw Error(await response.text());
      if (confirm) {
        reset();
        done();
      } else {
        const impact: Impact = await response.json();
        const d = impact?.duties;
        const k = impact?.knowledge;
        if (!k || ![k.personal, k.lessons, k.open, k.accepted].every(Number.isSafeInteger) ||
            !Array.isArray(impact.recipients) || (preview && !impact.handover) || !d || ![d.minutes, d.proposed, d.pending].every(Number.isFinite) ||
            ![d.departments, impact.successors, impact.reports, impact.goals, impact.projects, impact.missions].every(Array.isArray) ||
            !impact.name || !impact.digest)
          throw Error("The office server returned an incomplete review. No one was retired. Restart the office server with the latest version, then retry.");
        if (!impact.successors.some(p => p.id === successor)) select("");
        show(impact);
      }
    } catch (e) {
      if (!preview) reset();
      warn(e instanceof Error ? e.message : "Reload Team to check the roster.");
    } finally {
      lock(false);
    }
  }
  return (
    <div className="departure">
      {error && <p role="alert">{error}</p>}
      {!review ? (
        <button
          type="button"
          className="btn"
          disabled={busy || disabled}
          onClick={() => request()}
        >
          {busy ? "Checking…" : "Retire"}
        </button>
      ) : (
        <section aria-label="Review departure">
          <h3>Retire {review.name}?</h3>
          <p>
            Access ends immediately. Past work stays on record. This cannot be
            undone.
          </p>
          <DepartureDuties duties={review.duties} />
          <fieldset className="departureKnowledge" disabled={busy || disabled}>
            <legend>Knowledge handover</legend>
            <dl>
              <dt>Personal notes kept separate</dt><dd>{review.knowledge.personal}</dd>
              <dt>Lessons that stop applying</dt><dd>{review.knowledge.lessons}</dd>
              <dt>Open projects losing evidence</dt><dd>{review.knowledge.open}</dd>
              <dt>Accepted projects losing evidence</dt><dd>{review.knowledge.accepted}</dd>
            </dl>
            <p>Past decisions stay in history. Shared procedures keep their existing access. Private notes and chats stay separate.</p>
            {review.recipients.length > 0 && <label className="briefOptIn">
              <input type="checkbox" checked={writing} onChange={e=>{
                  compose(e.target.checked);
                  if (!e.target.checked && review.handover) void request();
                }}/>
              Leave a new handover note
            </label>}
            {writing && <>
              <label>Who should receive it?
                <select value={recipient} onChange={e=>choose(e.target.value)}>
                  <option value="">Choose a teammate</option>
                  {review.recipients.map(e=><option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
              </label>
              <label>Handover note
                <textarea rows={4} value={text} maxLength={800} onChange={e=>write(e.target.value)}
                  placeholder="Describe the next step and any limits. Leave out private details."/>
              </label>
              <label>Keep for
                <select value={days} onChange={e=>retain(Number(e.target.value))}>
                  {[7,30,90].map(d=><option key={d} value={d}>{d} days</option>)}
                </select>
              </label>
              <p>The recipient can use this note in AI work. You can edit or remove it in Memory. It grants no new access.</p>
              {ready ? <div className="briefPreview" role="status">
                <strong>For {review.recipients.find(e=>e.id===recipient)?.name} · {days} days</strong>
                <span>{review.handover?.text}</span>
                <small>Saved only when you confirm retirement.</small>
              </div> : <button type="button" disabled={!recipient || text.trim().length<2}
                onClick={()=>request(false,true)}>Preview handover</button>}
            </>}
          </fieldset>
          {review.reports.length > 0 && (
            <fieldset className="reportTransfer">
              <legend>Direct reports</legend>
              <p>{review.reports.join(", ")}</p>
              {review.successors.length ? (
                <label>
                  Who will they report to?
                  <select value={successor} disabled={busy || disabled}
                    onChange={event => select(event.target.value)}>
                    <option value="">Office manager</option>
                    {review.successors.map(person =>
                      <option key={person.id} value={person.id}>{person.name}</option>)}
                  </select>
                </label>
              ) : <p>Reports will move to the office manager. No other supervisor is available in this department.</p>}
              <small>Only reporting lines change. Department leadership is separate. Private notes stay private.</small>
            </fieldset>
          )}
          {!!review.goals.length && (
            <>
              <strong>Goals that need another manager</strong>
              <ul>
                {review.goals.map((g) => (
                  <li key={g.id}>{g.title}</li>
                ))}
              </ul>
              <p>
                Choose a new owner under Work → Company goals. Measurement
                history stays intact.
              </p>
            </>
          )}
          {!!review.projects.length && (
            <>
              <strong>Projects that will pause</strong>
              <ul>
                {review.projects.map((p) => (
                  <li key={p.id}>{p.goal}</li>
                ))}
              </ul>
              <p>
                Open Work to choose the next specialist or resume planning.
                Access stays with each person.
              </p>
            </>
          )}
          {!!review.missions.length && (
            <>
              <strong>Workflow runs that will pause</strong>
              <ul>
                {review.missions.map((m) => (
                  <li key={m.id}>{m.goal}</li>
                ))}
              </ul>
              <p>
                Review these in Manager. Installed workflows may need to be
                installed again with a new specialist.
              </p>
            </>
          )}
          {!review.projects.length && !review.missions.length && (
            <p>No active projects or workflow runs will pause.</p>
          )}
          <div>
            <button
              type="button"
              disabled={busy}
              onClick={reset}
            >
              Keep employee
            </button>
            <button
              type="button"
              className="confirmDeparture"
              disabled={busy || disabled || !ready}
              onClick={() => request(true)}
            >
              {busy ? "Retiring…" : "Confirm retirement"}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

export function DepartureDuties({
  duties,
}: {
  duties: {
    minutes: number;
    report?: { status: string; due: number };
    departments: string[];
    pending: number;
    proposed: number;
  };
}) {
  const { minutes, report, departments, pending, proposed } = duties;
  const dueDate =
    report?.status === "Scheduled" &&
    Number.isFinite(report.due) &&
    report.due > 0
      ? new Date(report.due)
      : null;
  const hasAffected =
    minutes > 0 ||
    proposed > 0 ||
    Boolean(report) ||
    departments.length > 0 ||
    pending > 0;

  return (
    <>
      <p>
        <strong>Duties and access</strong>
      </p>
      {hasAffected ? (
        <ul>
          {minutes > 0 && (
            <li>Automatic check-ins stop (now every {minutes} min).</li>
          )}
          {proposed > 0 && (
            <li>
              Proposed check-in schedule (every {proposed} min) will be
              discarded.
            </li>
          )}
          {report && (
            <li>
              Report schedule ends · {report.status}
              {dueDate && (
                <>
                  {" "}
                  (next due{" "}
                  <time dateTime={dueDate.toISOString()}>
                    {dueDate.toLocaleString(undefined, {
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </time>
                  )
                </>
              )}
              .
            </li>
          )}
          {departments.length > 0 && (
            <li>Choose a new lead for {departments.join(", ")}.</li>
          )}
          {pending > 0 && (
            <li>
              {pending} pending{" "}
              {pending === 1 ? "report stays" : "reports stay"} with you to
              review.
            </li>
          )}
        </ul>
      ) : (
        <p>No scheduled duties or lead roles will change.</p>
      )}
      <p>
        <small>No one inherits these schedules or permissions.</small>
      </p>
    </>
  );
}
