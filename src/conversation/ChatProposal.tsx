import {assignmentCapacity} from "../projects/assignmentCapacity";
import {CapacityGuide} from "../team/CapacityGuide";
import { EvidencePicker } from "../research/EvidencePicker";
import { sharedPageLines } from "../research/researchLink";
import { DocumentPicker, type Selection } from "../research/PrivateDocument";
import type { Office } from "../contracts";
import { useState, useRef, useEffect } from "react";
import { ClipboardList, ArrowRight } from "lucide-react";
import { needsOutcome } from "../team/specialties";
import type { OfficeService } from "../../server/operations/officeService";
import "./chatProposal.css";
type Desk = ReturnType<OfficeService["view"]>;
export type Brief = {
  goal: string;
  employee: string;
  success: string;
  due: string;
  limit: number;
};
export function ChatProposal({
  office,
  desk,
  person,
  message,
  draft,
  candidate,
  busy,
  send,
  advanced,
  close,
  hire,
}: {
  office: Office;
  desk: Desk;
  person: Desk["people"][number];
  message?: string;
  draft: string;
  candidate?: string;
  busy: boolean;
  send: (action: object) => Promise<Desk | undefined>;
  advanced: (b: Brief) => void;
  close: (project?: string) => void;
  hire: () => void;
}) {
  const source = message
    ? person.history.find((m) => m.id === message)
    : { question: draft };
  const researchGoal =
    "Draft a one-page brief from the public research. Cite the source lines and flag unverified claims.";
  const research = message
    ? person.history.find((m) => m.id === message && m.research)
    : undefined;
  const [ids, choose] = useState<number[]>([]);
  const share = (selection: number[]) =>
    research && sharedPageLines(research, selection, desk.publicPages.urls);
  const attachment = share(ids);
  const [request] = useState(() => crypto.randomUUID());
  const manager = desk.people.find((p) => p.role === "Manager");
  const team = desk.people.filter(
    (p) => p.role === "Researcher" && !p.availability.held,
  );
  const [revision, review] = useState(desk.teamRevision);
  const ranking = message
    ? person.history.find((m) => m.id === message)?.ranking
    : undefined;
  const [goal, write] = useState(
    candidate && ranking
      ? ranking.topic === "Web analytics"
        ? "Review website traffic and summarize the main changes, likely causes and next steps."
        : ""
      : research
        ? researchGoal
        : (source?.question ?? ""),
  );
  const [employee, pick] = useState(
    candidate ?? (person.role === "Manager" ? "" : person.id),
  );
  const [success, define] = useState(
    "Show supporting evidence and flag anything that still needs checking.",
  );
  const [due, date] = useState("");
  const [limit, cap] = useState(5);
  const [planFirst, setPlanFirst] = useState(false);
  const [autonomousMode, setAutonomousMode] = useState(
    () =>
      person.role === "Manager" &&
      !candidate &&
      !research &&
      desk.budget.unlimited &&
      desk.ongoingGoal?.status !== "Active",
  );
  const [pending, mark] = useState(false);
  const [failed, warn] = useState(false);
  const submitting = useRef(false);
  const first = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    first.current?.focus({ preventScroll: true });
  }, []);
  const [excerpt, selectExcerpt] = useState<Selection | null>();
  const [approvedFor, bind] = useState<string>();
  const recipient = team.find((t) => t.id === employee);
  const pinned = excerpt !== undefined;
  const settings = desk.defaults[employee];
  const processor = desk.excerptSimulation
    ? "Offline simulation"
    : "Codex · " +
      (settings?.model ?? "default") +
      " · " +
      desk.connectionLabel;
  const stale =
    pinned && (approvedFor !== desk.excerptRevisions[employee] || !recipient);
  const changed = revision !== desk.teamRevision;
  const missingResearch =
    !!research && !ids.length && goal.trim() === researchGoal;
  const invalid =
    missingResearch ||
    (ids.length > 0 && (!attachment || pinned)) ||
    stale ||
    excerpt === null ||
    (!!excerpt && excerpt.employee !== employee) ||
    needsOutcome(goal) ||
    goal.length > 1500 ||
    !success.trim() ||
    !team.length ||
    !manager ||
    changed ||
    !source ||
    (!!employee && !team.some((x) => x.id === employee));
  const locked = pending || busy;
  const brief = { goal, employee, success, due, limit };
  const existing = desk.projects.find((p) =>
    message ? p.origin?.message === message : p.id === request,
  );
  const { reason: blocked, nextCheck, slots, unlimited } = desk.budget;
  const canLaunchAutonomous =
    person.role === "Manager" &&
    unlimited &&
    !employee &&
    !planFirst &&
    !pinned &&
    !attachment &&
    !ids.length &&
    !missingResearch &&
    desk.ongoingGoal?.status !== "Active";
  const autonomousGoal = canLaunchAutonomous && autonomousMode;
  const firstWorker = recipient ?? manager;
  const defaults = firstWorker && desk.defaults[firstWorker.id];
  const estimate=changed?undefined:assignmentCapacity(desk.seats,desk.people,employee,{planFirst,privateFile:pinned});
  const stages = planFirst || pinned ? 1 : estimate?.firstPass ?? (recipient ? 2 : 3);
  const route = autonomousGoal
    ? (manager?.name ?? "CEO") + " leads → All staffed departments → Phased QA & verification"
    : planFirst
    ? manager?.name + " plans → You approve"
    : pinned
      ? recipient?.name + " drafts → You review privately"
      : recipient
        ? recipient.name + " drafts → " + manager?.name + " reviews"
        : manager?.name + " plans → Specialist drafts → Manager reviews";
  async function start() {
    if (locked || invalid || submitting.current || existing) return;
    submitting.current = true;
    mark(true);
    try {
      if (autonomousGoal) {
        const result = await send({
          kind: "ongoingGoal",
          op: "start",
          id: request,
          goal: goal.trim(),
          ...(success.trim() ? { success: success.trim() } : {}),
          cadence: "sequential",
          assignmentCount: 3,
          managerRuns: true,
          coverDepartments: true,
          localCrm: true,
          managerContinuation: true,
          confirm: true,
        });
        const startedProject =
          result?.ongoingGoal?.id === request
            ? result.ongoingGoal.projects?.[0]
            : undefined;
        if (result?.ongoingGoal?.id === request) close(startedProject);
        else warn(true);
        return;
      }
      const result = await send({
        kind: "start",
        inline: message ? true : "draft",
        ...(excerpt ? { document: excerpt, excerptRevision: approvedFor } : {}),
        ...(attachment ? { sharedLines: ids, attachment } : {}),
        teamRevision: revision,
        id: request,
        origin: { person: person.id, message },
        ...brief,
        planFirst,
        recall: false,
      });
      const project = result?.projects.find((p) =>
        message ? p.origin?.message === message : p.id === request,
      );
      if (project) close(project.id);
      else warn(true);
    } catch {
      warn(true);
    } finally {
      mark(false);
      submitting.current = false;
    }
  }
  return (
    <section
      className="chatProposal"
      aria-label="Review assignment"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !locked) {
          e.stopPropagation();
          close();
        }
      }}
    >
      <div className="briefTop">
        <strong>
          <ClipboardList size={17} />
          Review assignment
        </strong>
        <button disabled={locked} type="button" onClick={() => close()}>
          Cancel
        </button>
      </div>
      <div className="briefContent">
        {existing ? (
          <button type="button" onClick={() => close(existing.id)}>
            Show existing project
          </button>
        ) : !source ? (
          <p role="alert">
            This message is no longer available. Go back to chat.
          </p>
        ) : (
          <>
            <label>
              What should the team deliver?
              <textarea
                placeholder="Draft a one-page launch plan"
                ref={first}
                rows={2}
                value={goal}
                maxLength={1500}
                disabled={locked}
                onChange={(e) => write(e.target.value)}
              />
            </label>
            {candidate && (
              <small>
                Review the recipient and scope. No checklist, file or saved note
                is shared by this suggestion.
              </small>
            )}
            {needsOutcome(goal) && (
              <p role="status">
                Describe the result instead of asking who can do it. Try “Draft
                a one-page audit plan.”
              </p>
            )}
            {goal.length > 1500 && (
              <p role="alert">Shorten this request to 1,500 characters.</p>
            )}
            <label>
              What counts as done?
              <textarea
                rows={2}
                value={success}
                disabled={locked}
                maxLength={1500}
                onChange={(e) => define(e.target.value)}
              />
            </label>
            {!success.trim() && (
              <p role="status">Add a check for the reviewer.</p>
            )}
            {!team.length ? (
              <p>
                Hire a specialist before starting.{" "}
                <button type="button" onClick={hire}>
                  Open Team
                </button>
              </p>
            ) : (
              <label>
                First assignment
                <select
                  value={employee}
                  disabled={locked || planFirst || pinned}
                  onChange={(e) => pick(e.target.value)}
                >
                  {employee && !recipient && (
                    <option disabled value={employee}>
                      Unavailable specialist
                    </option>
                  )}
                  <option value="">Let {manager?.name} choose</option>
                  {team.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} · {t.specialty || t.role}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {missingResearch && (
              <p role="status">
                Choose public excerpts below or write a different task. The
                private reply stays in chat.
              </p>
            )}
            {research?.research && !pinned && (
              <EvidencePicker
                lines={research.research.evidence}
                selected={ids}
                change={choose}
                disabled={locked || changed}
                fits={(selection) => !!share(selection)}
              />
            )}
            {!planFirst &&
              !ids.length &&
              !missingResearch &&
              employee &&
              (person.role === "Manager" || employee === person.id) &&
              (recipient || pinned) && (
                <fieldset className="inlineExcerpt" disabled={locked}>
                  <DocumentPicker
                    key={employee}
                    office={office}
                    pages={desk.publicPages}
                    localOnly
                    processor={processor}
                    name={recipient?.name ?? "Unavailable specialist"}
                    employee={employee}
                    change={(value) => {
                      selectExcerpt(value);
                      bind(
                        value === undefined
                          ? undefined
                          : desk.excerptRevisions[employee],
                      );
                    }}
                  />
                  {pinned && (
                    <small>
                      Remove the document before switching recipients or opening
                      Work. Cancel discards the selection.
                    </small>
                  )}
                  {stale && (
                    <p role="alert">
                      The recipient or processing settings changed. Remove the
                      document and review access again.
                    </p>
                  )}
                </fieldset>
              )}
            {changed && (
              <p role="alert">
                The team changed.{" "}
                <button
                  type="button"
                  onClick={() => {
                    selectExcerpt(undefined);
                    bind(undefined);
                    choose([]);
                    pick("");
                    review(desk.teamRevision);
                  }}
                >
                  Reset assignment
                </button>
              </p>
            )}
            {canLaunchAutonomous && (
              <label className="planChoice autonomousChoice">
                <input
                  type="checkbox"
                  checked={autonomousMode}
                  disabled={locked}
                  onChange={(e) => setAutonomousMode(e.target.checked)}
                />
                <span>
                  <strong>Run as autonomous company goal</strong>
                  <small>
                    {manager?.name} organizes all staffed departments in
                    parallel, runs phased QA + automated verification, manages
                    revisions without a 5-run cap, and can update Local CRM (no
                    outbound email).
                  </small>
                </span>
              </label>
            )}
            {!autonomousGoal && (
              <>
                <div className="briefPair">
                  <label>
                    Target date (optional)
                    <input
                      type="date"
                      disabled={locked}
                      value={due}
                      onChange={(e) => date(e.target.value)}
                    />
                  </label>
                  <label>
                    Max Codex runs
                    <select
                      value={limit}
                      disabled={locked}
                      onChange={(e) => cap(Number(e.target.value))}
                    >
                      {[...new Set([3, 5, 8, 12, 20,limit])].sort((a,b)=>a-b).map((n) => (
                        <option key={n} value={n}>
                          {n} runs
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {!employee && (
                  <label className="planChoice">
                    <input
                      type="checkbox"
                      checked={planFirst}
                      disabled={locked || pinned}
                      onChange={(e) => setPlanFirst(e.target.checked)}
                    />
                    Review the plan first
                  </label>
                )}
                <CapacityGuide estimate={estimate} limit={limit} choose={cap} disabled={locked}/>
              </>
            )}
            <div className="briefScope">
              {planFirst && (
                <p>
                  Only the manager starts. Review the specialist and task in
                  Work or Decisions before anyone drafts.
                </p>
              )}
              {attachment ? (
                <>
                  <strong>
                    {ids.length} public{" "}
                    {ids.length === 1 ? "excerpt" : "excerpts"} · Shared with
                    the project team
                  </strong>
                  <details>
                    <summary>Preview shared evidence</summary>
                    <p
                      style={{
                        whiteSpace: "pre-wrap",
                        overflowWrap: "anywhere",
                      }}
                    >
                      {attachment}
                    </p>
                  </details>
                  <p>
                    {planFirst
                      ? "Requesting a plan adds these lines to the project now. The manager reads them first. The specialist waits for your approval."
                      : "Clear the selection to change source type or open advanced settings."}{" "}
                    Your private reply and saved notes stay out of the project.
                  </p>
                </>
              ) : pinned ? (
                <>
                  <strong>
                    Private draft · {recipient?.name ?? "Unavailable"}
                  </strong>
                  <p>
                    {excerpt
                      ? excerpt.name +
                        " · Lines " +
                        excerpt.first +
                        "–" +
                        excerpt.last +
                        " · " +
                        processor
                      : "Approve the selected lines or remove the document."}
                  </p>
                  <p>
                    The team can see the task and its status. Only the approved
                    specialist receives these lines. Review the private draft
                    before releasing any text.
                  </p>
                </>
              ) : autonomousGoal ? (
                <>
                  <strong>
                    Autonomous company goal · Multi-department + Phased QA
                  </strong>
                  <p>
                    {manager?.name} delegates across Delivery, Growth, Client
                    Services, and Phase 2 Quality, verifies code &amp; tests
                    automatically, and keeps outbound email, spending, and
                    external actions owner-gated.
                  </p>
                </>
              ) : (
                <>
                  <strong>Internal draft · No prerequisites</strong>
                  <p>
                    {manager?.name} reviews before you accept. Planning, drafts
                    and reviews share the run limit. For a separate follow-up,
                    open Work. No files, saved notes or chat history are
                    attached. Nothing is sent externally.
                  </p>
                </>
              )}
              <button
                type="button"
                disabled={
                  missingResearch ||
                  !!ids.length ||
                  pinned ||
                  planFirst ||
                  locked ||
                  changed ||
                  needsOutcome(goal) ||
                  goal.length > 1500
                }
                onClick={() => advanced(brief)}
              >
                Add sources or edit in Work ↗
              </button>
            </div>
            {!changed && manager && team.length > 0 && (!employee || recipient) && !stale && (
              <div className="briefRoute" role="status">
                <strong>{route}</strong>
                {defaults && (
                  <small>
                    {firstWorker?.name}’s defaults · {defaults.model === "default" ? "Codex default" : defaults.model}
                    {" · "}{defaults.effort} effort · {defaults.priority} priority
                  </small>
                )}
                <p>
                  {blocked ? (
                    <>
                      {blocked}{" "}
                      {nextCheck > 0
                        ? "Next capacity check " + new Date(nextCheck).toLocaleString() + ". "
                        : "No restart time confirmed. "}
                      Queued work may start automatically when capacity returns.
                    </>
                  ) : unlimited ? (
                    "Office limits off. Provider limits still apply."
                  ) : (
                    <>
                      {slots} {slots === 1 ? "run fits" : "runs fit"} now.{" "}
                      {slots < stages && "The handoff may have to wait. "}
                    </>
                  )}
                </p>
                <small>
                  {autonomousGoal
                    ? "Manager-controlled runs · No 5-run cap while office limits are off."
                    : `Up to ${limit} runs across the project. Previewing reserves nothing.`}
                </small>
              </div>
            )}
            {failed && (
              <p role="alert">
                Couldn’t confirm this assignment. Check Work before retrying.
              </p>
            )}
            <button
              className="briefGo"
              type="button"
              disabled={locked || invalid}
              onClick={start}
            >
              {pending
                ? "Submitting…"
                : autonomousGoal
                  ? "Launch autonomous company goal"
                  : planFirst
                    ? blocked
                      ? "Queue plan only"
                      : "Request plan only"
                    : blocked
                      ? "Approve and queue"
                      : "Approve and start"}
              <ArrowRight size={16} />
            </button>
          </>
        )}
      </div>
    </section>
  );
}
