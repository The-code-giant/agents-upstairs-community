import { useState, useRef, type FormEvent } from "react";
import { ArrowUpRight, ChevronDown, CircleCheck } from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import { managerReviewed } from "../projects/taskHandoff";
import { MANAGER_CONTINUATION_RUN_CAP, ONGOING_RUN_CAP } from "./ongoingRunCaps";
import "./ongoingGoal.css";

type Desk = ReturnType<OfficeService["view"]>;

type Props = {
  data: Desk;
  busy: boolean;
  send: (a: object) => Promise<Desk | undefined>;
  openProject: (id: string) => void;
};

export function OngoingGoalPanel({ data, busy, send, openProject }: Props) {
  const current = data.ongoingGoal;
  const [open, setOpen] = useState(!!current && current.status === "Active");
  const [goal, setGoal] = useState("");
  const [cadence, setCadence] = useState<"sequential" | "hourly">("sequential");
  const [optIn, setOptIn] = useState(false);
  const [managerContinuation, setManagerContinuation] = useState(!!data.budget.unlimited);
  const managerRuns = managerContinuation && data.budget.unlimited;
  const [coverDepartments, setCoverDepartments] = useState(true);
  const [localCrm, setLocalCrm] = useState(true);
  const [assignmentCount, setAssignmentCount] = useState(3);
  const [sharePrevious, setSharePrevious] = useState(false);
  const canCoverDepartments =
    managerRuns && !(sharePrevious && current?.status === "Completed");
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [error, setError] = useState(false);
  const lock = useRef(false);

  const workers = data.people.filter(
    (e) => e.role === "Researcher" && !e.availability.held,
  );
  const managerReady = data.people.some(
    (e) => e.role === "Manager" && !e.availability.held,
  );
  const blockReason = data.localChatOnly
    ? "AI work is off in this sample."
    : data.schedulerPaused
      ? "Resume this company before starting an ongoing goal."
      : !managerReady
        ? "Resume the manager in Team first."
        : !workers.length && !managerContinuation
          ? "Add or resume an active specialist in Team first."
          : data.budget.reason
            ? data.budget.reason
            : "";

  async function start(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || lock.current || !optIn || !goal.trim() || blockReason) return;
    lock.current = true;
    setError(false);
    try {
      const result = await send({
        kind: "ongoingGoal",
        op: "start",
        id: crypto.randomUUID(),
        goal: goal.trim(),
        cadence,
        assignmentCount,
        ...(managerRuns ? {managerRuns:true} : {}),
        ...(canCoverDepartments && coverDepartments
          ? { coverDepartments: true }
          : {}),
        ...(managerRuns && localCrm ? { localCrm: true } : {}),
        ...(managerContinuation ? { managerContinuation: true } : {}),
        ...(sharePrevious && current?.status === "Completed"
          ? { previousGoalId: current.id }
          : {}),
        confirm: true,
      });
      if (result) {
        setGoal("");
        setCadence("sequential");
        setOptIn(false);
        setManagerContinuation(false);
        setCoverDepartments(true);
        setLocalCrm(true);
        setAssignmentCount(3);
        setSharePrevious(false);
        setReplaceOpen(false);
        setOpen(true);
      } else {
        setError(true);
      }
    } finally {
      lock.current = false;
    }
  }

  const canStop = current?.status==="Active" || (current?.managerRuns && current.status==="Paused");
  async function stop() {
    if (!current || !canStop || busy || lock.current) return;
    lock.current = true;
    setError(false);
    try {
      const result = await send({
        kind: "ongoingGoal",
        op: "stop",
        id: current.id,
        version: current.version,
      });
      if (!result) setError(true);
    } finally {
      lock.current = false;
    }
  }

  const showForm = !current || (current.status !== "Active" && replaceOpen);

  return (
    <section className="ongoingGoal" id="ongoingGoal" aria-label="Ongoing goal">
      <button
        type="button"
        className="ongoingToggle"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setError(false);
        }}
      >
        <CircleCheck size={18} />
        Ongoing goal · {current ? current.status : "Off"}
        <span>
          {current
            ? `${current.assignedCount} of ${current.maxAssignments} assigned`
            : "Default off · Opt in for up to 3 sequential assignments"}
        </span>
        <ChevronDown size={16} />
      </button>
      {open && (
        <div className="ongoingBody">
          {error && (
            <p role="alert">
              Couldn’t update the ongoing goal. Check the message above and
              refresh Work.
            </p>
          )}
          {current && (
            <>
              <div className="ongoingSummary">
                <small>
                  {current.status} · {current.assignedCount} of{" "}
                  {current.maxAssignments} assigned · {current.managerRuns && data.budget.unlimited ? "Manager controls runs" : `Up to ${current.runCap} runs each`} · Internal only
                </small>
                {current.managerContinuation && (
                  <small>Manager authority · One hire within existing seats · One follow-up goal</small>
                )}
                <h3>{current.goal}</h3>
                {!!current.previousGoalDrafts?.length && (
                  <small>
                    {current.previousGoalDrafts.length} reviewed assignment
                    {current.previousGoalDrafts.length === 1 ? "" : "s"} from the
                    previous goal shared as draft excerpts
                  </small>
                )}
                <p>
                  {current.status === "Completed"
                    ? "Your manager reviewed every assignment. The results are available in Work."
                    : current.reason ??
                    (current.departmentCards?.length ? "Departments work independently. Each draft needs all required reviews." : current.assignedCount < current.maxAssignments
                      ? `Your manager will review assignment ${current.assignedCount} and start assignment ${current.assignedCount + 1}.`
                      : `Assignment ${current.assignedCount} of ${current.maxAssignments} is in progress. No further assignment will start automatically.`)}
                </p>
                {current.status === "Active" &&
                  current.nextAssignmentAt !== undefined &&
                  current.assignedCount < current.maxAssignments && (
                    <p>
                      Next assignment can start after the current review and{" "}
                      {new Date(current.nextAssignmentAt).toLocaleString()}.
                    </p>
                  )}
              </div>
              {canStop && (
                <div className="ongoingActions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void stop()}
                  >
                    Stop ongoing goal
                  </button>
                  <small>
                    Stopping prevents any new automatic assignment from
                    starting.
                    {current.managerRuns ? " No further manager-controlled calls will start." : current.inFlight
                      ? " The assignment currently in flight continues under its own Work controls (Pause or Cancel)."
                      : " Completed assignments remain available in Work."}
                  </small>
                </div>
              )}
              {current.items.length > 0 && (
                <div className="ongoingItems">
                  <small>Assignments in Work</small>
                  {current.items.map((item) => {
                    const project = data.projects.find((p) => p.id === item.id);
                    const status = project && managerReviewed(project) ? "CEO reviewed" : item.state;
                    return (
                      <div className="ongoingItem" key={item.id}>
                        <button
                          type="button"
                          onClick={() => openProject(item.id)}
                        >
                          <span>
                            Assignment {item.slot} of {current.maxAssignments}
                            {item.task ? " · " + item.task : ""}
                          </span>
                          <small>
                            {item.running ? "Working · " + status : status}{" "}
                            · {item.used}{!project?.ongoing?.managerRuns || !data.budget.unlimited ? "/"+item.limit : ""} runs
                            {item.acceptedInternally ? " · Accepted internally" : ""}
                          </small>
                        </button>
                        <ArrowUpRight size={15} aria-hidden="true" />
                      </div>
                    );
                  })}
                </div>
              )}
              {current.status !== "Active" && (
                <div className="ongoingActions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setReplaceOpen(!replaceOpen)}
                  >
                    {replaceOpen
                      ? "Hide new ongoing goal"
                      : "Set a new ongoing goal"}
                  </button>
                  <small>
                    Earlier assignments stay in Work. Only one ongoing goal can
                    be active per company.
                  </small>
                </div>
              )}
            </>
          )}
          {showForm && (
            <form onSubmit={(e) => void start(e)}>
              <p>
                Opt in to one internal ongoing goal. Your manager runs up to 3
                sequential assignments. Your manager reviews each draft
                and starts the next assignment when it is ready. Results stay
                internal and are available in Work.
              </p>
              <label>
                Ongoing internal goal
                <textarea
                  required
                  maxLength={1500}
                  rows={3}
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  placeholder="Improve customer onboarding documentation with concrete internal guides."
                />
              </label>
              <label>
                Start the next assignment
                <select value={cadence} onChange={e => setCadence(
                  e.target.value === "hourly" ? "hourly" : "sequential",
                )}>
                  <option value="sequential">As soon as the previous review is ready</option>
                  <option value="hourly">At least one hour between starts</option>
                </select>
              </label>
              {current?.status === "Completed" && (
                <label className="ongoingOptIn">
                  <input
                    type="checkbox"
                    checked={sharePrevious}
                    onChange={(e) => setSharePrevious(e.target.checked)}
                  />
                  Share reviewed draft excerpts from the previous goal with this goal’s team
                </label>
              )}
              <label className="ongoingOptIn">
                <input
                  type="checkbox"
                  checked={optIn}
                  onChange={(e) => setOptIn(e.target.checked)}
                />
                Opt in to up to {assignmentCount} sequential internal {assignmentCount === 1 ? "assignment" : "assignments"} with {managerRuns ? "manager-controlled runs" : `up to ${managerContinuation ? MANAGER_CONTINUATION_RUN_CAP : ONGOING_RUN_CAP} runs each`} for planning, drafting, reviews and corrections. Provider quotas still apply. No connectors,
                external sends, publishing, or spending.
              </label>
              <label>
                Assignments in the initial goal
                <select value={assignmentCount} onChange={(e) => setAssignmentCount(Number(e.target.value))}>
                  <option value={1}>1 assignment</option>
                  <option value={2}>2 assignments</option>
                  <option value={3}>3 assignments</option>
                </select>
              </label>
              <label className="ongoingOptIn">
                <input
                  type="checkbox"
                  checked={managerContinuation}
                  onChange={(e) => setManagerContinuation(e.target.checked)}
                />
                Let the manager hire one specialist during initial planning if
                an approved seat is free. {data.budget.unlimited ? "Let the manager choose the runs" : `Allow up to ${MANAGER_CONTINUATION_RUN_CAP} runs`}
                per assignment in this goal and for one internal follow-up assignment
                after the manager reviews this goal. The follow-up can reuse reviewed
                internal drafts from this goal.
              </label>
              {canCoverDepartments && (
                <label className="ongoingOptIn">
                  <input
                    type="checkbox"
                    checked={coverDepartments}
                    onChange={(e) => setCoverDepartments(e.target.checked)}
                  />
                  Cover staffed departments with phased QA
                </label>
              )}
              {managerRuns && (
                <label className="ongoingOptIn">
                  <input
                    type="checkbox"
                    checked={localCrm}
                    onChange={(e) => setLocalCrm(e.target.checked)}
                  />
                  Allow CEO to create &amp; update the Local CRM (no outbound email)
                </label>
              )}
              <div className="ongoingActions">
                <button
                  type="submit"
                  className="btn"
                  disabled={busy || !optIn || !goal.trim() || !!blockReason}
                >
                  Start ongoing goal
                </button>
                {blockReason && <small role="status">{blockReason}</small>}
              </div>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
