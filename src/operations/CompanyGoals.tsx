import { goalDue } from "./reviewRules";
import { useState, useRef, type FormEvent } from "react";
import { Target, ArrowUpRight, ChevronDown, Plus } from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import "./companyGoals.css";
type Desk = ReturnType<OfficeService["view"]>;
type Goal = Desk["outcomes"]["goals"][number];
type Props = {
  data: Desk;
  busy: boolean;
  send: (a: object) => Promise<Desk | undefined>;
  selected: string;
  select: (id: string) => void;
  project: (id: string, ticket?: string) => void;
};
export function GoalLinks({
  goals,
  project,
  show,
}: {
  goals: Goal[];
  project: string;
  show: (id: string) => void;
}) {
  return (
    <>
      {goals
        .filter((g) => g.linked.includes(project))
        .map((g) => (
          <button
            className="goalTrace"
            key={g.id}
            type="button"
            onClick={() => show(g.id)}
          >
            <Target size={14} />
            {g.title}
            <ArrowUpRight size={14} />
          </button>
        ))}
    </>
  );
}
export function CompanyGoals({
  data,
  busy,
  send,
  selected,
  select,
  project,
}: Props) {
  const { goals, owners, today, tomorrow, approved } = data.outcomes;
  const g = goals.find((x) => x.id === selected);
  const [failed, error] = useState(false);
  const [tab, pick] = useState("Projects");
  const [decision, decide] = useState(
    g?.status === "Active" ? "Continue" : "Reopen",
  );
  const [correction, correct] = useState(false);
  const [base, edit] = useState<number>();
  const lock = useRef(false);
  const due = goals.filter(
    (x) => goalDue(x, today),
  );
  const linked = data.projects.filter((p) => g?.linked.includes(p.id));
  const available = data.projects.filter((p) => !g?.linked.includes(p.id));
  const artifacts = linked
    .filter((p) => approved.includes(p.id))
    .flatMap((p) =>
      p.tickets.map((t, i) => ({
        label: p.goal + " · Task " + (i + 1) + " · " + t.task,
        ref: { project: p.id, ticket: t.id, digest: p.approval!.digest },
      })),
    );
  function show(id: string, next = "Projects") {
    select(id);
    pick(next);
    correct(false);
    error(false);
    edit(undefined);
    decide(
      goals.find((x) => x.id === id)?.status === "Active"
        ? "Continue"
        : "Reopen",
    );
  }
  const stale = base !== undefined && base !== g?.version;
  async function save(a: Record<string, unknown>) {
    if (busy || lock.current || stale) return;
    lock.current = true;
    try {
      const id = g?.id ?? crypto.randomUUID();
      const result = await send({
        kind: "companyGoal",
        change: { ...a, id, version: g?.version },
      });
      if (result) {
        show(id, "Projects");
        document
          .getElementById("companyGoals")
          ?.scrollIntoView({ block: "nearest" });
      } else error(true);
    } finally {
      lock.current = false;
    }
  }
  function form(
    fn: (value: (key: string) => string) => Record<string, unknown>,
  ) {
    return (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      void save(fn((k) => String(fd.get(k) ?? "")));
    };
  }
  const options = owners.map((p) => (
    <option key={p.id} value={p.id}>
      {p.name}
    </option>
  ));
  const active = g?.status === "Active";
  const latest = g?.latest;
  const lastMeasure = g?.events.map((e) => e.op).lastIndexOf("measure");
  const invalidEvidence =
    lastMeasure !== undefined && g?.stale.includes(lastMeasure);
  const hit =
    g &&
    !invalidEvidence &&
    latest &&
    (g.target > g.baseline
      ? latest.value >= g.target
      : latest.value <= g.target);
  const tabs = g?.missing
    ? ["Projects", "Owner", "History"]
    : active
      ? ["Projects", "Measure", "Review", "Owner", "History"]
      : ["Projects", "Review", "History"];
  const current = tabs.includes(tab) ? tab : "Projects";
  const choice = active
    ? decision === "Reopen" || (decision === "Achieved" && !hit)
      ? "Continue"
      : decision
    : "Reopen";
  return (
    <div className="companyGoals" id="companyGoals">
      <button
        className="goalToggle"
        aria-expanded={!!selected}
        onClick={() =>
          show(selected ? "" : due[0]?.id || goals[0]?.id || "new")
        }
      >
        <Target size={19} />
        Company goals · {goals.length}
        <span>
          {due.length
            ? due.length + (due.length === 1 ? " needs review" : " need review")
            : goals.length
              ? "See outcomes"
              : "Set a measurable target"}
        </span>
        <ChevronDown size={16} />
      </button>
      {!!selected && (
        <div className="goalBody">
          {goals.length > 0 && (
            <div className="goalChooser">
              <select
                aria-label="Company goal"
                value={selected}
                onChange={(e) => show(e.target.value)}
              >
                {goals.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.title} ·{" "}
                    {x.status === "Active" && x.review <= today
                      ? "Review due"
                      : x.status}
                  </option>
                ))}
                {!g && <option value="new">New goal</option>}
              </select>
              <button onClick={() => show("new")}>
                <Plus size={15} />
                New goal
              </button>
            </div>
          )}
          {failed && (
            <p role="alert">
              Couldn’t save. Check the message above and reload if another
              person changed this goal.
            </p>
          )}
          {stale && (
            <p role="alert">
              This goal changed while you were editing.{" "}
              <button onClick={() => show(selected)}>Review changes</button>
            </p>
          )}
          {!g ? (
            <form
              key="new"
              onSubmit={form((v) => ({
                op: "create",
                title: v("title"),
                unit: v("unit"),
                baseline: Number(v("baseline")),
                target: Number(v("target")),
                owner: v("owner"),
                review: v("review"),
              }))}
            >
              <h3>What should change?</h3>
              <p>
                Track a business result across projects. Only you record results
                and decide when the goal is achieved.
              </p>
              <label>
                Goal name
                <input
                  required
                  name="title"
                  maxLength={120}
                  placeholder="Reduce response time"
                />
              </label>
              <div className="goalFields">
                <label>
                  Metric and unit
                  <input
                    required
                    name="unit"
                    maxLength={50}
                    placeholder="Median hours to reply"
                  />
                </label>
                <label>
                  Starting value
                  <input
                    name="baseline"
                    type="number"
                    step="any"
                    required
                    placeholder="24"
                  />
                </label>
                <label>
                  Target value
                  <input
                    name="target"
                    type="number"
                    step="any"
                    required
                    placeholder="6"
                  />
                </label>
              </div>
              <div className="goalFields">
                <label>
                  Accountable manager<select name="owner">{options}</select>
                </label>
                <label>
                  Review date
                  <input name="review" type="date" required min={today} />
                </label>
              </div>
              <button className="btn" disabled={busy}>
                Save goal
              </button>
            </form>
          ) : (
            <div key={g.id}>
              <div className="goalSummary">
                <div>
                  <small>
                    {g.status}
                    {active && g.review <= today ? " · Review due" : ""}
                  </small>
                  <h3>{g.title}</h3>
                  <p>
                    {g.missing ? "Reassign · Former lead " : ""}
                    {g.owner.name}
                    {active ? " · Review " + g.review : ""}
                  </p>
                </div>
                <div>
                  <small>{g.unit}</small>
                  <div className="goalNumbers">
                    <span>
                      Start<b>{g.baseline}</b>
                    </span>
                    <span>
                      Latest<b>{latest?.value ?? "—"}</b>
                    </span>
                    <span>
                      Target<b>{g.target}</b>
                    </span>
                  </div>
                </div>
              </div>
              {g.missing && (
                <p role="alert">
                  Choose an active manager in Owner to continue.
                </p>
              )}
              {g.stale.length > 0 && (
                <p role="alert">
                  A cited draft changed or is unavailable. Check History before
                  relying on the result.
                </p>
              )}
              <p>
                {latest
                  ? "Owner measurement · " + latest.day + " · " + latest.source
                  : "No measurements yet. Completing a project won’t change this result."}
              </p>
              <div className="goalTabs">
                {tabs.map((t) => (
                  <button
                    key={t}
                    aria-pressed={current === t}
                    onClick={() => show(g.id, t)}
                  >
                    {t}
                    {t === "Projects" ? " · " + linked.length : ""}
                  </button>
                ))}
              </div>
              <div
                key={current + "-" + (base ?? g.version)}
                onChangeCapture={() => edit((x) => x ?? g.version)}
              >
                {current === "Projects" && (
                  <>
                    {linked.map((p) => (
                      <div className="goalProject" key={p.id}>
                        <button onClick={() => project(p.id)}>
                          {p.goal} ↗
                          <small>
                            {p.state} · {p.tickets.length} tasks
                            {approved.includes(p.id)
                              ? " · Accepted internally"
                              : ""}
                          </small>
                        </button>
                        {active && !g.missing && (
                          <button
                            disabled={busy || stale}
                            onClick={() =>
                              save({ op: "link", project: p.id, attach: false })
                            }
                          >
                            Unlink
                          </button>
                        )}
                      </div>
                    ))}
                    {active &&
                      !g.missing &&
                      (available.length ? (
                        <form
                          onSubmit={form((v) => ({
                            op: "link",
                            project: v("project"),
                            attach: true,
                          }))}
                        >
                          <label>
                            Existing project
                            <select required name="project" defaultValue="">
                              <option value="">Choose a project</option>
                              {available.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.goal} · {p.state}
                                </option>
                              ))}
                            </select>
                          </label>
                          <button disabled={busy || stale}>Link project</button>
                        </form>
                      ) : (
                        !linked.length && (
                          <p>Choose this goal in the project form below.</p>
                        )
                      ))}
                    <small>
                      Linking keeps instructions and approvals unchanged. Goal
                      details stay out of AI prompts.
                    </small>
                  </>
                )}
                {current === "Measure" && (
                  <form
                    onSubmit={form((v) => ({
                      op: "measure",
                      value: Number(v("value")),
                      day: v("day"),
                      source: v("source"),
                      artifact: v("artifact")
                        ? JSON.parse(v("artifact"))
                        : undefined,
                      correction,
                    }))}
                  >
                    {latest && (
                      <label>
                        <input
                          type="checkbox"
                          checked={correction}
                          onChange={(e) => correct(e.target.checked)}
                        />{" "}
                        Correct the latest measurement and preserve its history
                      </label>
                    )}
                    <div className="goalFields">
                      <label>
                        Observation date
                        <input
                          key={String(correction)}
                          name="day"
                          type="date"
                          min={latest?.day}
                          max={correction ? latest?.day : today}
                          defaultValue={correction ? latest?.day : today}
                          required
                        />
                      </label>
                      <label>
                        Observed value · {g.unit}
                        <input type="number" step="any" name="value" required />
                      </label>
                    </div>
                    <label>
                      Evidence and source
                      <textarea
                        maxLength={500}
                        name="source"
                        required
                        placeholder="Weekly support report, 42 resolved requests. Include limitations."
                      />
                    </label>
                    {artifacts.length > 0 && (
                      <label>
                        Related accepted draft (optional)
                        <select name="artifact">
                          <option value="">No draft citation</option>
                          {artifacts.map((a) => (
                            <option
                              key={a.ref.ticket}
                              value={JSON.stringify(a.ref)}
                            >
                              {a.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <small>
                      Record the source you checked. A draft alone cannot prove
                      impact.
                    </small>
                    {latest?.day === today && !correction && (
                      <small>
                        Today already has a reading. Choose correction above to
                        update it.
                      </small>
                    )}
                    <button
                      className="btn"
                      disabled={
                        busy || stale || (latest?.day === today && !correction)
                      }
                    >
                      {correction ? "Save correction" : "Record measurement"}
                    </button>
                  </form>
                )}
                {current === "Review" && (
                  <form
                    onSubmit={form((v) => ({
                      op: "review",
                      note: v("note"),
                      decision: choice,
                      next: v("next") || undefined,
                    }))}
                  >
                    <label>
                      Founder decision
                      <select
                        value={choice}
                        onChange={(e) => decide(e.target.value)}
                      >
                        {active ? (
                          <>
                            <option>Continue</option>
                            <option disabled={!hit}>Achieved</option>
                            <option>Stopped</option>
                          </>
                        ) : (
                          <option>Reopen</option>
                        )}
                      </select>
                    </label>
                    {active && !hit && (
                      <small>
                        Record a measurement meeting the target before choosing
                        Achieved.
                      </small>
                    )}
                    {(choice === "Continue" || choice === "Reopen") && (
                      <label>
                        Next review date
                        <input
                          type="date"
                          name="next"
                          min={tomorrow}
                          required
                        />
                      </label>
                    )}
                    <label>
                      Decision reason
                      <textarea name="note" required maxLength={500} />
                    </label>
                    <button className="btn" disabled={busy || stale}>
                      Save decision
                    </button>
                  </form>
                )}
                {current === "Owner" && (
                  <form
                    onSubmit={form((v) => ({ op: "owner", owner: v("owner") }))}
                  >
                    <label>
                      New accountable manager
                      <select name="owner" required defaultValue="">
                        <option value="">Choose a manager or lead</option>
                        {owners
                          .filter((p) => p.id !== g.owner.id)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <small>
                      Eligible managers have direct reports or run the office.
                      This grants no extra permissions.
                    </small>
                    <button disabled={busy || stale}>Reassign goal</button>
                  </form>
                )}
                {current === "History" && (
                  <>
                    {g.events
                      .map((e, i) => (
                        <div className="goalEvent" key={i}>
                          <small>
                            {new Date(e.at).toLocaleString()} · Accountable at
                            the time · {e.accountable.name}
                          </small>
                          {e.op === "owner" ? (
                            "Reassigned to " + e.person.name
                          ) : e.op === "link" ? (
                            (e.attach ? "Linked · " : "Unlinked · ") + e.title
                          ) : e.op === "review" ? (
                            e.decision +
                            " · " +
                            e.note +
                            (e.next ? " · Review " + e.next : "")
                          ) : (
                            <>
                              <strong>
                                {e.correction ? "Correction" : "Measurement"} ·{" "}
                                {e.day} · {e.value} {g.unit}
                              </strong>
                              <p>{e.source}</p>
                              {e.artifact && (
                                <>
                                  {g.stale.includes(i) ? (
                                    <strong>
                                      Draft unavailable or changed
                                    </strong>
                                  ) : (
                                    <button
                                      onClick={() =>
                                        project(
                                          e.artifact!.project,
                                          e.artifact!.ticket,
                                        )
                                      }
                                    >
                                      View accepted task · {e.label} ↗
                                    </button>
                                  )}
                                  <small>
                                    Approval · {e.artifact.digest.slice(0, 12)}{" "}
                                    · Draft record · {e.pin?.slice(0, 12)}
                                  </small>
                                </>
                              )}
                            </>
                          )}
                        </div>
                      ))
                      .reverse()}
                    <small>
                      Created {new Date(g.created).toLocaleString()} ·{" "}
                      {g.initial.name} · Starting value {g.baseline}
                    </small>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
