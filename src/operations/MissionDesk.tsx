import { useState, useEffect, useRef } from "react";
import type { Host } from "../../server/operations/workflows";
import { ArrowRight, CheckCircle2, Circle, Clock3 } from "lucide-react";
type View = ReturnType<Host["view"]>;
type Proposal = Mission & {
  staffingReview?: { ticket: string; expires: number };
};
type Mission = View["missions"][number];
function MissionObjective({ m, name }: { m: Mission; name: (id: string) => string }) {
  const ev = m.grant.spec.event;
  if (m.grant.spec.trigger !== "event" || !ev) return <h3>{m.objective}</h3>;
  const nextId = m.state === "Queued" ? m.grant.employees[m.artifacts.length] : undefined;
  // Only display the fields declared by the signed workflow at intake.
  const metrics: [string, number][] = [];
  try {
    const record = JSON.parse(m.objective);
    if (record?.topic === ev.topic) {
      for (const field of ev.fields) {
        const value = record.metrics?.[field];
        if (Number.isFinite(value)) metrics.push([field, value]);
      }
    }
  } catch {
    // Keep the arrival visible if a historical objective cannot be read.
  }
  return (
    <>
      <h3 style={{ overflowWrap: "anywhere" }}>
        Signed event · {ev.topic}
      </h3>
      <p>
        Received {new Date(m.created).toLocaleString()}
        {nextId ? " · Next step · " + name(nextId) : ""}
      </p>
      {metrics.length > 0 && (
        <details>
          <summary>Accepted metrics ({metrics.length})</summary>
          {metrics.map(([field, value]) => (
            <p key={field} style={{ overflowWrap: "anywhere" }}>
              <strong>{field}</strong> · {value}
            </p>
          ))}
        </details>
      )}
    </>
  );
}

export function MissionDesk({
  office,
  v,
  call,
  load,
  warn,
}: {
  office: string;
  v: View;
  call: (body: object) => Promise<Proposal>;
  load: (body: object) => Promise<boolean>;
  warn: (s: string) => void;
}) {
  const [goal, setGoal] = useState(
      () => sessionStorage.getItem("draft-" + office) ?? "",
    ),
    [recall, remember] = useState(false),
    [permanentOnly, keepTeam] = useState(false),
    [plan, preview] = useState<Proposal>(),
    [stale, invalidate] = useState<Proposal>(),
    [working, busy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const expired =
    plan?.temporary &&
    (!plan.staffingReview ||
      stale === plan ||
      plan.staffingReview.expires <= Date.now());
  useEffect(() => {
    if (!plan?.staffingReview) return;
    const timer = setTimeout(
      () => invalidate(plan),
      Math.max(0, plan.staffingReview.expires - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [plan]);
  const name = (id: string) =>
    v.heldEmployees[id] ??
    v.people.find((p) => p.id === id)?.name ??
    "Former employee";
  const args = {
    generation: "manager",
    objective: goal,
    recall,
    allowTemporary: !permanentOnly,
  };
  const timeline = (m: Mission) => (
    <ol className="missionSteps">
      {m.grant.spec.steps.map((step, i) => {
        const a = m.artifacts[i];
        return (
          <li key={i}>
            {a ? (
              <CheckCircle2 />
            ) : m.artifacts.length === i ? (
              <Clock3 />
            ) : (
              <Circle />
            )}
            <div>
              <small>
                {m.temporary?.employee === m.grant.employees[i]
                  ? m.temporary.name + " · One job"
                  : name(m.grant.employees[i])}
              </small>
              <strong>{step.title}</strong>
              {a ? (
                <details open={i === m.grant.spec.steps.length - 1}>
                  <summary>Read work</summary>
                  <p>{a.answer.deliverable}</p>
                  <small>Uncertainty</small>
                  <p>{a.answer.uncertainty}</p>
                  <small>Next action</small>
                  <p>{a.answer.nextStep}</p>
                  {m.state === "Ready for owner" &&
                    (v.reviews[a.event] === "Awaiting review" ? (
                      <>
                        <p>Suggested lesson · {a.answer.lesson}</p>
                        <div className="missionActions">
                          {["Reject", "Accept only", "Accept and learn"].map(
                            (label, i) => (
                              <button
                                className="btn"
                                key={label}
                                disabled={i > 0 && m.memoryStale}
                                onClick={() =>
                                  void load({
                                    kind: "review",
                                    id: m.id,
                                    event: a.event,
                                    accept: i > 0,
                                    learn: i === 2,
                                  })
                                }
                              >
                                {label}
                              </button>
                            ),
                          )}
                        </div>
                      </>
                    ) : (
                      <strong>{v.reviews[a.event]}</strong>
                    ))}
                </details>
              ) : (
                <p>{step.instruction}</p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
  return (
    <>
      <article className="goalDesk">
        <div className="kicker accent">Delegate a goal</div>
        <h3>What outcome do you need?</h3>
        <form
          ref={form}
          onSubmit={async (e) => {
            e.preventDefault();
            busy(true);
            warn("");
            try {
              preview(await call({ ...args, kind: "plan" }));
            } catch (e) {
              warn(String(e));
            } finally {
              busy(false);
            }
          }}
        >
          <textarea
            aria-label="Manager goal"
            required
            minLength={8}
            maxLength={1200}
            rows={3}
            value={goal}
            disabled={working}
            onChange={(e) => {
              setGoal(e.target.value);
              if(e.target.value)sessionStorage.setItem("draft-"+office,e.target.value);
              else sessionStorage.removeItem("draft-"+office);
              preview(undefined);
            }}
            placeholder="Review this week’s stock levels and recommend what to reorder. Include constraints and risks."
          />
          {v.temporaryPolicy.limit > 0 && v.people.length === 1 && (
            <div className="tempOption">
              <label className="flag">
                <input
                  type="checkbox"
                  disabled={working || recall}
                  checked={permanentOnly || recall}
                  onChange={(e) => {
                    keepTeam(e.target.checked);
                    preview(undefined);
                  }}
                />{" "}
                Use permanent staff only
              </label>
              <small>
                {recall
                  ? "Memory stays with permanent staff."
                  : permanentOnly
                    ? "Your permanent specialist will handle both steps."
                    : v.temporaryPolicy.available
                      ? "If needed, the manager can suggest one temporary specialist."
                      : "Temporary seats are full. Select permanent staff only to continue."}
              </small>
            </div>
          )}
          <div className="missionActions">
            <label className="flag">
              <input
                type="checkbox"
                checked={recall}
                disabled={working}
                onChange={(e) => {
                  remember(e.target.checked);
                  preview(undefined);
                }}
              />{" "}
              Use relevant memory and approved lessons
            </label>
            <button className="primary" disabled={working || !v.people.length}>
              Preview plan <ArrowRight size={15} />
            </button>
          </div>
          <small>
            {v.people.length
              ? v.people.length +
                " eligible · " +
                v.capacity.used +
                (v.capacity.enforced ? " of " + v.capacity.limit : "") +
                " attempts used in 24h · Preview uses no tokens"
              : "Add a researcher in Team to begin."}
          </small>
        </form>
        {v.available.slots < 2 && (
          <p role="status">
            Shared budget · {v.available.remaining.toLocaleString()} tokens
            available after reserves.{" "}
            {v.available.slots === 0
              ? "Authorized work will wait for capacity."
              : "The second step may pause until capacity returns."}
          </p>
        )}
        {v.available.until > Date.now() && (
          <p>
            Codex is on hold until{" "}
            {new Date(v.available.until).toLocaleString()}.
          </p>
        )}
        {plan && (
          <section aria-label="Proposed work">
            <h3>{plan.grant.spec.title}</h3>
            {timeline(plan)}
            {plan.temporary && (
              <div className="tempOption">
                <strong>
                  One job · up to {plan.temporary.hours}{" "}
                  {plan.temporary.hours === 1 ? "hour" : "hours"}
                </strong>
                <p>
                  Only one permanent specialist is available. The temporary
                  specialist receives the goal and first draft, with no memory,
                  tools or hiring access. Access starts when this job enters the
                  queue.
                </p>
                <p role="status">
                  {expired
                    ? "Review ended. Your goal is saved. Review again before starting."
                    : "Review expires at " +
                      new Date(
                        plan.staffingReview!.expires,
                      ).toLocaleTimeString() +
                      "."}
                </p>
                <small>{plan.temporary.skills.join(" · ")}</small>
                <small>
                  {plan.temporary.settings.model === "default"
                    ? "Codex default"
                    : plan.temporary.settings.model}{" "}
                  · {plan.temporary.settings.effort} effort ·{" "}
                  {plan.temporary.settings.priority} priority
                </small>
              </div>
            )}
            {plan.refs.map((x) => (
              <p key={x.id}>
                <strong>{x.source}</strong> · {x.text}
              </p>
            ))}
            {plan.lesson && <p>Lesson · {plan.lesson.text}</p>}
            <p>
              Two internal Codex steps. The second receives the first result.
              Quota retries count toward shared limits. No external actions.
            </p>
            <div className="missionActions">
              <button className="btn" onClick={() => preview(undefined)}>
                Dismiss
              </button>
              <button
                className="primary"
                disabled={working || (!expired && v.paused)}
                onClick={async () => {
                  if (expired) {
                    form.current?.requestSubmit();
                    return;
                  }
                  busy(true);
                  try {
                    const queued = await load({
                      ...args,
                      kind: "queue",
                      digest: plan.id,
                      reviewTicket: plan.staffingReview?.ticket,
                      confirm: true,
                    });
                    if (!queued) {
                      invalidate(plan);
                      return;
                    }
                    if(sessionStorage.getItem("draft-"+office)===goal)
                      sessionStorage.removeItem("draft-"+office);
                    preview(undefined);
                  } finally {
                    busy(false);
                  }
                }}
              >
                {expired ? "Review again" : "Authorize and start"}
              </button>
            </div>
          </section>
        )}
      </article>
      <article>
        <div className="kicker">Work board · {v.missions.length}</div>
        {!v.missions.length && (
          <p>Assignments, handoffs and results will appear here.</p>
        )}
        {v.missions.map((m) => (
          <section key={m.id} className="missionCard">
            <div className="missionActions">
              <strong>{m.grant.spec.title}</strong>
              <span className="tag">
                {m.memoryStale
                  ? "Check sources"
                  : m.state === "Ready for owner" &&
                      m.artifacts.some((a) => v.reviews[a.event] === "Rejected")
                    ? "Needs revision"
                    : m.state === "Ready for owner" &&
                        m.artifacts.every(
                          (a) => v.reviews[a.event] === "Accepted",
                        )
                      ? "Completed"
                      : m.state}
              </span>
            </div>
            <MissionObjective m={m} name={name} />
            {m.memoryStale && (
              <p role="status" className="notice">
                A source changed or a lesson was withdrawn. Review the current
                notes and prepare a new assignment. Earlier work stays here for
                reference.
              </p>
            )}
            {v.hours.quiet &&
              m.grant.spec.trigger !== "manual" &&
              ["Queued", "Waiting for quota", "Budget paused"].includes(
                m.state,
              ) && (
                <p>
                  Quiet hours · Automatic starts can resume at {v.hours.end} (
                  {v.hours.zone}) if access and capacity allow.
                </p>
              )}
            {[
              "Queued",
              "Running",
              "Budget paused",
              "Waiting for quota",
            ].includes(m.state) &&
              v.heldEmployees[m.grant.employees[m.artifacts.length]] && (
                <p role="status">
                  {name(m.grant.employees[m.artifacts.length])} is paused.
                  Resume in Team to continue.
                </p>
              )}
            {timeline(m)}
            {m.temporary && (
              <p className="tempOption">
                One-job specialist · {m.temporary.name} ·{" "}
                {m.temporary.ended ??
                  ([
                    "Running",
                    "Queued",
                    "Waiting for quota",
                    "Budget paused",
                  ].includes(m.state) && m.temporary.expires > Date.now()
                    ? "Access ends " +
                      new Date(m.temporary.expires).toLocaleString()
                    : "Access ended")}
              </p>
            )}
            {m.state==="Needs reassignment"&&<a href={"/workspace/"+office+"/decisions?review=staffing"}>Review staffing and remaining steps ↗</a>}
            {[
              "Queued",
              "Running",
              "Waiting for quota",
              "Budget paused",
            ].includes(m.state) && (
              <button
                className="btn"
                onClick={() =>
                  void load({ kind: "cancel", id: m.id, confirm: true })
                }
              >
                Stop assignment
              </button>
            )}
            {!m.memoryStale && m.state === "Ready for owner" && (
              <small>
                Open each result to review its evidence and suggested lesson.
              </small>
            )}
          </section>
        ))}
      </article>
    </>
  );
}
