import { guidance } from "../knowledge/guidance.ts";
import { projectTitle, workTitle, ScopeLabel } from "./WorkReview";
import { displayTime } from "./TaskDeadline";
import { Fragment, useState, useEffect, useId, useRef } from "react";
import {
  ChevronDown,
  List,
  Columns3,
  History,
  ArrowLeft,
  Search,
  SlidersHorizontal,
  Folders,
  CircleCheck,
  CircleAlert,
  PauseCircle,
  Clock3,
  Archive,
} from "lucide-react";
import { Face } from "../office/Face";
import { handoff, managerReviewed, type WorkProject } from "./taskHandoff";
import { managerOwnsProject } from "./taskScope";
import { activityLabels } from "./ProjectActivity";
import type { OfficeService } from "../../server/operations/officeService";
import "./workIndex.css";

type Desk = ReturnType<OfficeService["view"]>;
export function ProjectList({
  projects,
  selected,
  choose,
}: {
  projects: WorkProject[];
  selected: string;
  choose: (id: string) => void;
}) {
  const [filter, set] = useState("");
  const [bucket, selectBucket] = useState("All projects");
  const [goalDisclosure, setGoalDisclosure] = useState<Record<string, boolean>>({});
  const listId = useId();
  const sections = [
    { label: "All projects", icon: Folders, items: projects },
    {
      label: "For review",
      icon: CircleCheck,
      items: projects.filter(
        (p) =>
          !managerOwnsProject(p) && p.state === "Ready" &&
          !!p.reviewDigest &&
          !p.running &&
          !p.memory.stale,
      ),
    },
    {
      label: "Overdue",
      icon: Clock3,
      items: projects.filter((p) => p.lateTasks > 0),
    },
    {
      label: "Closed",
      icon: Archive,
      items: projects.filter((p) => ["Complete", "Canceled"].includes(p.state)),
    },
  ];
  const query = filter.trim().toLowerCase();
  const matches = sections
    .find((s) => s.label === bucket)!
    .items.filter((p) =>
      [p.goal, projectTitle(p)].some((text) => text.toLowerCase().includes(query)),
    );
  const goalAssignments = new Map<string, WorkProject[]>();
  for (const project of matches) {
    if (!project.ongoing) continue;
    const { goalId } = project.ongoing;
    const assignments = goalAssignments.get(goalId);
    if (assignments) assignments.push(project);
    else goalAssignments.set(goalId, [project]);
  }

  function row(project: WorkProject) {
    const title = projectTitle(project);
    return (
      <button
        key={project.id}
        type="button"
        title={title}
        aria-pressed={project.id === selected}
        onClick={() => choose(project.id)}
      >
        {project.ongoing
          ? <span className="assignmentTitle">{workTitle(title)}</span>
          : workTitle(title)}
        {project.lateTasks > 0 && (
          <small className="deadlineAlert">
            {project.lateTasks} overdue {project.lateTasks === 1 ? "task" : "tasks"}
          </small>
        )}
        <small>
          {project.ongoing
            ? `${project.ongoing.department ? `${project.ongoing.department} · ` : ""}Assignment ${project.ongoing.slot}`
            : `${project.effective.priority} priority`} ·{" "}
          {project.recoveryHeld ? "Recovery hold" : project.memory.stale
            ? "Check saved notes"
            : project.checkpointWaiting
              ? "Checkpoint missed"
              : project.waitingFor
                ? "Paused"
                : project.quotaWait && project.state !== "Ready"
                  ? "Waiting for capacity"
                  : managerReviewed(project) ? "CEO reviewed"
                    : guidance(project)?.label ?? project.state}{" "}
          · {project.used}{project.ongoing?.managerRuns ? " runs · CEO controlled" : "/"+project.limit+" runs"}
        </small>
      </button>
    );
  }
  return (
    <div
      role="navigation"
      className="wsList projectPicker"
      aria-label="Project navigation"
    >
      <div className="projectBuckets" role="group" aria-label="Show projects">
        {sections.map(({ label, icon: Icon, items }) => (
          <button
            key={label}
            type="button"
            aria-current={bucket === label ? "true" : undefined}
            onClick={() => selectBucket(label)}
          >
            <Icon size={17} />
            {label}
            <span>{items.length}</span>
          </button>
        ))}
      </div>
      <h3>Projects</h3>
      <label>
        <Search size={16} />
        <input
          type="search"
          aria-label="Find a project"
          placeholder="Find a project"
          value={filter}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      {!matches.length && (
        <div role="status">
          No matching projects.{" "}
          <button
            onClick={() => {
              set("");
              selectBucket("All projects");
            }}
          >
            Clear search
          </button>
        </div>
      )}
      {matches.length > 0 && !matches.some((p) => p.id === selected) && (
        <small role="status">Open project is outside this list.</small>
      )}
      {matches.map((project) => {
        if (!project.ongoing) return row(project);
        const { goalId } = project.ongoing;
        const assignments = goalAssignments.get(goalId)!;
        if (assignments[0] !== project) return null;
        const goal = project.goal.trim().split(/\n|(?<=[.!?])\s+/)[0];
        const disclosureKey = query ? "search:" + goalId : goalId;
        const expanded = goalDisclosure[disclosureKey] ??
          (query !== "" || assignments.some((item) => item.id === selected));
        const assignmentsId = listId + "-" + goalId;
        return (
          <div className="projectGoalGroup" key={goalId} role="group" aria-label={goal}>
            <h4>
              <button
                className="projectGoalToggle"
                type="button"
                title={goal}
                aria-expanded={expanded}
                aria-controls={assignmentsId}
                onClick={() => setGoalDisclosure((current) => ({
                  ...current,
                  [disclosureKey]: !expanded,
                }))}
              >
                <span>{goal}</span>
                <ChevronDown size={15} aria-hidden="true" />
              </button>
            </h4>
            <div className="projectGoalAssignments" id={assignmentsId} hidden={!expanded}>
              {[...assignments]
                .sort((a, b) => a.ongoing!.slot - b.ongoing!.slot)
                .map(row)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

type Props = {
  p: WorkProject;
  data: Pick<Desk, "seats" | "people" | "budget">;
  practice?: boolean;
  addTask?: React.ReactNode;
  name: (id: string) => string;
  active: string;
  select: (id: string) => void;
};
export function WorkIndex({ p, data, name, active, select, practice, addTask }: Props) {
  const [view, setView] = useState("List");
  const [filter, setFilter] = useState("");
  const [showFilters, toggleFilters] = useState(false);
  const [order, sort] = useState("Sequence");
  const [group, groupBy] = useState(() => {
    try {
      if (practice) return "Department";
      const stored = localStorage.getItem("work-group-v1");
      if (stored && ["None", "Owner", "Department", "Status"].includes(stored))
        return stored;
    } catch {}
    return data.seats.some((s) => s.department) ? "Department" : "None";
  });
  const [collapsed, collapse] = useState<string[]>([]);
  const [searchFolds, setSearchFolds] = useState<string[]>([]);
  const departments = new Map(
    data.seats.map((seat) => [seat.name, seat.department]),
  );
  const relay = guidance(p);
  const tasks = p.tickets
    .map((t, i) => {
      const person = data.people.find((e) => e.id === t.employee);
      const info = handoff(p, i, name, data.budget.reason || "");
      const proof = p.comparisons[i];
      const state = p.memory.stale
        ? "Check notes"
        : t.accepted
          ? proof.valid && proof.chainCurrent
            ? "Reviewed"
            : "Check review"
          : p.state === "Canceled"
            ? "Canceled"
            : p.recoveryHeld || p.waitingFor ||
                p.ownerPause ||
                (!p.running &&
                  data.budget.reason &&
                  ["Assigned", "Review", "Planning"].includes(p.state))
              ? "Paused"
              : p.state === "Needs input"
                ? "Needs input"
                : p.state === "Review"
                  ? "In review"
                  : relay?.ticket === t.id ? relay.label
                  : p.running
                    ? "Working"
                    : "Queued";
      return {
        t,
        i,
        person,
        state,
        info,
        owner: name(t.employee),
        department: (person && departments.get(person.name)) || "No department",
        deadline: p.deadlines[t.id],
      };
    })
    .filter(({ t, state, owner, deadline, department }) =>
      [t.task, owner, state, department, deadline?.late ? "overdue" : ""]
        .join(" ")
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
    );
  if (order === "Owner") tasks.sort((a, b) => a.owner.localeCompare(b.owner));
  if (order === "Deadline")
    tasks.sort(
      (a, b) => (a.deadline?.due ?? Infinity) - (b.deadline?.due ?? Infinity),
    );
  const groups = new Map<string, typeof tasks>();
  for (const task of tasks) {
    const key =
      group === "Department"
        ? task.department
        : group === "Owner"
          ? task.owner
          : task.state;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(task);
  }
  const row = ({
    deadline,
    t,
    person,
    state,
    info,
    owner,
    i,
  }: (typeof tasks)[number]) => (
    <button
      type="button"
      className="workRow"
      key={t.id}
      aria-description={[
        workTitle(t.task) !== t.task ? t.task : "",
        deadline?.due != null ? (deadline.late ? "Overdue " : "Due ") + displayTime(deadline.due) : "No deadline"
      ].filter(Boolean).join(" · ")}
      aria-pressed={active === t.id}
      onClick={() => select(t.id)}
    >
      <span>
        <span className="workSr">Inspect task {i+1} · </span>
        <b title={t.task}>{workTitle(t.task)}</b>
        <small className={state === "Reviewed" && info.evidence === "Draft 1 · Reviewed" ? "workSr" : undefined}>{info.evidence.replace(/ · Reviewed$/, "")}</small>
      </span>
      <span>
        {person && <Face index={person.portrait} />}
        {owner}
      </span>
      <span>
        <em data-state={state}>
          {state === "Reviewed" ? <CircleCheck aria-hidden size={14}/> :
            state === "Paused" ? <PauseCircle aria-hidden size={14}/> :
            state.startsWith("Check") || state === "Needs input" ? <CircleAlert aria-hidden size={14}/> :
            state !== "Canceled" && <Clock3 aria-hidden size={14}/>}
          {state}
        </em>
      </span>
      <span className="workDate">
        {deadline?.due != null ? (
          <time
            title={displayTime(deadline.due)}
            data-late={deadline.late}
            dateTime={new Date(deadline.due).toISOString()}
          >
            <span>
              {deadline.late ? "Overdue" : "Due"} · {displayTime(deadline.due)}
            </span>
            <span>
              {new Date(deadline.due).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
              })}
              {deadline.late && <strong> · Late</strong>}
            </span>
          </time>
        ) : (
          <span aria-label="No deadline">—</span>
        )}
      </span>
    </button>
  );
  const applied = [
    filter.trim() && "“" + filter.trim() + "”",
    order !== "Sequence" && "Sorted by " + order.toLowerCase(),
    view === "List" &&
      p.tickets.length > 1 &&
      group !== "None" &&
      "By " + group.toLowerCase(),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="workIndex" id="workIndex" tabIndex={-1}>
      <div className="workTabs" role="group" aria-label="Task view">
        {(
          [
            ["List", List],
            ["Board", Columns3],
            ["Timeline", History],
          ] as const
        ).map(([label, Icon]) => (
          <button
            key={label}
            aria-pressed={view === label}
            onClick={() => setView(label)}
          >
            <Icon size={15} />
            {label}
          </button>
        ))}
        {addTask}
        {view !== "Timeline" && p.tickets.length > 0 && (
          <button
            type="button"
            className="filterToggle"
            aria-expanded={showFilters}
            aria-controls="workFilters"
            onClick={() => toggleFilters(!showFilters)}
          >
            <SlidersHorizontal size={15} /> Filter &amp; sort
          </button>
        )}
      </div>
      {view === "Timeline" ? (
        <ol className="eventRail">
          {p.log.map((e, i) => {
            const task = p.tickets.find((t) => t.id === e.ticket);
            const line = (
              <>
                <time>{new Date(e.at).toLocaleString()}</time>
                <b>
                  {e.kind ? activityLabels[e.kind] : "Project update"}
                </b> · {e.person === "Owner" ? "You" : name(e.person)}
                {task && <small>{task.task} ↗</small>}
              </>
            );
            return (
              <li key={i}>
                {task ? (
                  <button onClick={() => select(task.id)}>{line}</button>
                ) : (
                  line
                )}
              </li>
            );
          })}
          {!p.log.length && <li>No recorded activity yet.</li>}
        </ol>
      ) : !p.tickets.length ? (
        <p>No tasks assigned yet.</p>
      ) : (
        <>
          {!showFilters && applied && (
            <div className="appliedFilters">
              <span>{applied}</span>
              {(filter.trim() || order !== "Sequence") && (
                <button
                  type="button"
                  onClick={() => {
                    setFilter("");
                    sort("Sequence");
                    setSearchFolds([]);
                  }}
                >
                  Reset filter and sort
                </button>
              )}
            </div>
          )}
          <div id="workFilters" className="workFilters" hidden={!showFilters}>
            <input
              type="search"
              aria-label="Filter tasks"
              placeholder="Filter tasks"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setSearchFolds([]);
              }}
            />
            <select
              aria-label="Sort tasks"
              value={order}
              onChange={(e) => sort(e.target.value)}
            >
              <option value="Sequence">Task order</option>
              <option>Owner</option>
              <option>Deadline</option>
            </select>
            {view === "List" && p.tickets.length > 1 && (
              <select
                aria-label="Group tasks"
                value={group}
                onChange={(e) => {
                  groupBy(e.target.value);
                  try {
                    if (!practice)
                      localStorage.setItem("work-group-v1", e.target.value);
                  } catch {}
                  collapse([]);
                  setSearchFolds([]);
                }}
              >
                <option value="None">Group by</option>
                <option>Department</option>
                <option>Owner</option>
                <option>Status</option>
              </select>
            )}
          </div>
          {!tasks.length ? (
            <p role="status">
              No matching tasks.{" "}
              <button onClick={() => setFilter("")}>Clear filter</button>
            </p>
          ) : view === "List" ? (
            <>
              <div className="workColumns">
                <span>Task</span>
                <span>Owner</span>
                <span>Status</span>
                <span>Due</span>
              </div>
              {group === "None" || p.tickets.length < 2
                ? tasks.map(row)
                : [...groups].map(([label, members]) => {
                    const folded = (
                      filter.trim() ? searchFolds : collapsed
                    ).includes(label);
                    const toggle = filter.trim() ? setSearchFolds : collapse;
                    const selected = members.some((m) => m.t.id === active);
                    return (
                      <Fragment key={label}>
                        <button
                          type="button"
                          className="taskGroup"
                          aria-expanded={!folded}

                          onClick={() =>
                            toggle((old) =>
                              folded
                                ? old.filter((x) => x !== label)
                                : [...old, label],
                            )
                          }
                        >
                          <ChevronDown size={16} />
                          <span>
                            {label} ({members.length})
                          </span>
                          {selected && folded && <small>Selected task</small>}
                        </button>
                        {!folded && members.map(row)}
                      </Fragment>
                    );
                  })}
            </>
          ) : (
            <div className="workLanes">
              {[...new Set(tasks.map((x) => x.state))].map((state) => (
                <div key={state}>
                  <strong>{state}</strong>
                  {tasks.filter((x) => x.state === state).map(row)}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
export function BackToTasks() {
  return (
    <button
      className="backToTasks"
      onClick={() => {
        const list = document.getElementById("workIndex");
        const target = list?.querySelector<HTMLElement>('.workRow[aria-pressed="true"]') ??
          list?.querySelector<HTMLElement>('.workTabs button[aria-pressed="true"]') ?? list;
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: "center" });
      }}
    >
      <ArrowLeft size={14} /> Back to tasks
    </button>
  );
}

export function BriefPreview({
  data,
  employee,
  goal,
  limit,
  planFirst,
  parallel,
  followUp,
}: {
  data: Desk;
  employee: string;
  goal: string;
  limit: number;
  planFirst: boolean;
  parallel: boolean;
  followUp: string;
}) {
  const manager = data.people.find((p) => p.role === "Manager");
  const starter = employee
    ? data.people.find((p) => p.id === employee)
    : manager;
  return (
    <div
      role="complementary"
      className="briefPreview"
      aria-label="Assignment preview"
    >
      <div className="briefOwner">
        {starter && <Face index={starter.portrait} />}
        <div>
          <small>
            {parallel
              ? "Final writer"
              : employee
                ? "First assignment"
                : "Proposed CEO"}
          </small>
          <strong>{starter?.name ?? "Choose a teammate"}</strong>
          <small>
            {starter?.specialty ||
              (starter?.role === "Manager" ? "CEO" : starter?.role)}
          </small>
        </div>
      </div>
      <h3>{planFirst ? "Plan for review" : "What happens next"}</h3>
      {goal.trim() && <p>{goal.trim()}</p>}
      <ol>
        <li>
          {planFirst
            ? "Review the proposed steps before work begins."
            : parallel
              ? "Two teammates read the reference independently."
              : employee
                ? "Your chosen specialist prepares the draft."
                : "Your CEO chooses a specialist."}
        </li>
        {!planFirst && (
          <li>
            {followUp.trim()
              ? "Review the draft and the requested follow-up."
              : "Review the draft and its evidence."}
          </li>
        )}
        <li>Up to {limit} runs within your daily limits.</li>
      </ol>
      <strong>Internal work only</strong>
      <small>No email, publishing or spending.</small>
      {data.localChatOnly && <small>Sample office · AI chat is off.</small>}
    </div>
  );
}

export function ReviewShortcuts({ project: p }: { project: WorkProject }) {
  if (managerOwnsProject(p) || p.state !== "Ready" || p.running || p.memory.stale) return null;
  function jump(review: boolean) {
    const scope = document.querySelector<HTMLElement>("#goalProject .projectDecision");
    const trigger = scope?.querySelector<HTMLButtonElement>(".reviewStart");
    if (review && trigger && !trigger.disabled) {
      trigger.click();
      return;
    }
    const target = review
      ? scope?.querySelector<HTMLElement>('[tabindex="-1"]')
      : document.querySelector<HTMLTextAreaElement>(
          '#goalProject textarea[name="feedback"]',
        );
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center" });
  }
  return (
    <div className="reviewShortcuts">
      <ScopeLabel p={p} />
      <button type="button" onClick={() => jump(false)}>
        Write feedback
      </button>
      <button type="button" className="btn" onClick={() => jump(true)}>
        Review decision
      </button>
    </div>
  );
}

export function ReviewDecision({ p, busy, accept }: { p: WorkProject; busy: boolean; accept: () => void }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const triggerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef(false);
  const until = p.reviewUntil ?? 0;
  const ready = !!p.reviewDigest && now < until;
  const confirming = open && ready;

  useEffect(() => {
    if (!ready) return;
    const id = window.setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, until - Date.now()), 2147483647));
    return () => window.clearTimeout(id);
  }, [ready, until, now]);

  useEffect(() => {
    if (confirming) {
      confirmRef.current?.focus({preventScroll:true});
      confirmRef.current?.scrollIntoView({block:"center"});
    } else if (restoreFocusRef.current) {
      restoreFocusRef.current = false;
      triggerRef.current?.focus();
    }
  }, [confirming]);

  function closeConfirm() {
    if (busy) return;
    restoreFocusRef.current = true;
    setOpen(false);
  }
  function confirmAccept() {
    if (busy || !confirming) return;
    if (Date.now() >= until) return setNow(Date.now());
    accept();
  }
  if (managerOwnsProject(p)) return null;
  return (
    <section className="reviewScope projectDecision" aria-label="Project decision">
      <strong>Entire project · Revision {p.revision}</strong>
      <ol>{p.tickets.map((t,i)=><li key={t.id}>{workTitle(t.task)} · Draft {p.comparisons[i].versions.length}</li>)}</ol>
      <p>Accepting marks the whole project complete. Nothing is sent or published.</p>
      {!ready ? (
        <p role="alert" tabIndex={-1}>
          {until && now >= until ? "This review expired." : "The team or drafts may have changed."} Request a revision below before accepting.
        </p>
      ) : confirming ? (
        <div ref={confirmRef} tabIndex={-1} role="group" aria-label="Confirm internal acceptance"
          onKeyDown={e=>{
            if(e.key==="Escape") {e.preventDefault();e.stopPropagation();closeConfirm();}
            if(e.key==="Enter" && e.target===confirmRef.current) e.preventDefault();
          }}>
          <p>Accept revision {p.revision} with {p.tickets.length} {p.tickets.length===1?"draft":"drafts"}? This review expires {new Date(until).toLocaleString()}.</p>
          <button type="button" disabled={busy} onClick={closeConfirm}>Back</button>
          <button type="button" className="btn" disabled={busy} onClick={confirmAccept}>Accept internal result</button>
        </div>
      ) : (
        <button className="btn reviewStart" ref={triggerRef} type="button" disabled={busy}
          onClick={()=>{setNow(Date.now());setOpen(true)}}>Review and accept</button>
      )}
    </section>
  );
}
