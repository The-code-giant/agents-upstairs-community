import { quotaWaitText } from "../execution/quotaWait";
import { DraftText } from "./DraftText";
import { Face } from "../office/Face";
import { TokenDetails } from "../execution/TokenDetails";
import { managerReviewed } from "./taskHandoff";
import { managerOwnsProject } from "./taskScope";
import { useState } from "react";
import {
  History,
  ChevronRight,
  CheckCircle2,
  CirclePause,
  ArrowRight,
  FileText,
} from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import "./projectActivity.css";
type Desk = ReturnType<OfficeService["view"]>;
type Project = Desk["projects"][number];
type Event = Project["log"][number];
type Props = { project: Project; name: (id: string) => string };
export const activityLabels: Record<NonNullable<Event["kind"]>, string> = {
  revisePlan: "New plan requested",
  pause: "Paused",
  replace: "Instructions replaced",
  queued: "Queued instructions",
  research: "Independent read",
  goal: "Goal",
  assignment: "Assignment",
  planning: "Plan",
  draft: "Draft",
  review: "Review",
  blocked: "Needs attention",
  settings: "Settings",
  comment: "Note",
  continue: "Resumed",
  accept: "Internal acceptance",
  cancel: "Canceled",
  delegate: "Reassigned",
  revise: "Revision requested",
};
function Step({
  event: e,
  project: p,
  name,
  version,
}: Props & { event: Event; version: number }) {
  const receipt = e.event && p.receipts?.find((r) => r.event === e.event);
  const task = p.tickets.findIndex((t) => t.id === e.ticket);
  return (
    <details className="historyStep">
      <summary>
        <ChevronRight size={16} aria-hidden />
        <span>
          <strong>{e.actorName || name(e.person)}</strong> ·{" "}
          {e.returned
            ? "Changes requested"
            : e.kind
              ? activityLabels[e.kind]
              : "Earlier entry"}
          {e.kind === "draft" && " " + version}
          <small>
            {new Date(e.at).toLocaleString()}
            {task >= 0 && " · Task " + (task + 1)}
            {e.revision !== undefined && " · Revision " + e.revision}
          </small>
        </span>
      </summary>
      <div className="stepBody">
        {e.kind === "draft" && <small>Read-only snapshot</small>}
        {e.replyTo && <blockquote>{e.replyTo.text}</blockquote>}
        {e.kind === "draft" ? <DraftText raw={e.text} /> : <p>{e.text}</p>}
        {receipt && (
          <small>
            {receipt.result} ·{" "}
            {receipt.settings?.model === "default"
              ? "Codex default"
              : receipt.settings?.model || "Model unrecorded"}{" "}
            · {receipt.settings?.effort || "Unrecorded"} effort ·{" "}
            {receipt.tokens === undefined
              ? "Usage unknown"
              : receipt.tokens.toLocaleString() + " tokens"}
          </small>
        )}
        {receipt && <TokenDetails usage={receipt.usage} />}
        {(e.digest || e.event) && (
          <details className="technical">
            <summary>Technical details</summary>
            {e.digest && (
              <small>
                Draft SHA-256 · <code>{e.digest}</code>
              </small>
            )}
            {e.event && (
              <small>
                Run · <code>{e.event}</code>
              </small>
            )}
          </details>
        )}
      </div>
    </details>
  );
}
export function TicketThread({
  project,
  name,
  ticket,
  selected,
}: Props & { ticket: string; selected: boolean }) {
  const [shown, toggle] = useState(selected);
  const events = project.log
    .map((event, index) => ({ event, index }))
    .filter((x) => x.event.ticket === ticket);
  let version = 0;
  return (
    <details
      className="taskThread"
      open={shown}
      onToggle={(e) => toggle(e.currentTarget.open)}
    >
      <summary>
        Task thread · {events.length}{" "}
        {events.length === 1 ? "entry" : "entries"}
      </summary>
      {!events.length && <p>No recorded activity for this task yet.</p>}
      {shown &&
        events.map(({ event, index }) => {
          if (event.kind === "draft") version++;
          return (
            <Step
              key={index}
              event={event}
              project={project}
              name={name}
              version={version}
            />
          );
        })}
    </details>
  );
}
export function ProjectActivity({
  project: p,
  name,
  budget,
  people,
}: Props & { budget: Desk["budget"]; people?: Desk["people"] }) {
  const [expanded, expand] = useState(false);
  const [draftsOnly, filter] = useState(false);
  const active = ["Planning", "Assigned", "Review"].includes(p.state);
  const paused = active && !p.running && !!budget.reason;
  const researching = active && p.reads?.some((t) => !t.result);
  const reviewedByManager = managerReviewed(p);
  const managerOwns = managerOwnsProject(p);
  const managerHandlesPause = managerOwns && p.state === "Needs input" && !p.ownerPause && !p.question;
  const who = p.checkpointWaiting
    ? "You"
    : researching
      ? undefined
      : active
        ? name(p.actor)
        : reviewedByManager || managerHandlesPause
          ? name(p.manager)
          : p.state === "Needs input" || (p.state === "Ready" && !managerOwns)
          ? "You"
          : undefined;
  const action = p.checkpointWaiting
    ? "Review the missed checkpoint"
    : researching
      ? "Independent reads · " +
        p.readStatus?.filter((x) => x.state === "Collected").length +
        " of " + p.reads!.length + " collected"
      : p.state === "Ready"
        ? reviewedByManager ? "Reviewed the assignment" : managerOwns ? "Check review evidence" : "Review the result"
        : p.state === "Needs input"
          ? p.ownerPause
            ? "Paused by you"
            : managerHandlesPause ? "Assignment paused" : "Give the team instructions"
          : p.state === "Complete"
            ? "Accepted internally"
            : p.state === "Canceled"
              ? "Work canceled"
              : paused
                ? "Waiting for capacity"
                : (p.running ? "Working" : "Queued") +
                  " · " +
                  (p.state === "Planning"
                    ? "Plan the next step"
                    : p.state === "Assigned"
                      ? "Prepare a draft"
                      : "Check the draft");
  const Icon =
    paused || p.state === "Needs input"
      ? CirclePause
      : p.state === "Complete"
        ? CheckCircle2
        : ArrowRight;
  const versions = new Map<string | undefined, number>();
  const steps = p.log.map((event, index) => {
    const version = (versions.get(event.ticket) || 0) + 1;
    if (event.kind === "draft") versions.set(event.ticket, version);
    return { event, index, version };
  });
  const drafts = steps.filter((x) => x.event.kind === "draft");
  const latest = p.log.at(-1);
  return (
    <div className="projectActivity">
      {(!p.memory.stale || p.approval) && (
        <div
          className="nextAction"
          data-waiting={paused || p.state === "Needs input"}
        >
          <Icon size={18} aria-hidden />
          <div>
            <strong>
              {who && !p.ownerPause && who + " · "}
              {action}
            </strong>
            {p.checkpointWaiting ? (
              <small>
                {p.running
                  ? "A step is finishing."
                  : "Check delivery before continuing."}
              </small>
            ) : p.quotaWait && !p.running && !p.recoveryHeld && !p.waitingFor && budget.reason!=="AI runs paused by owner." ? (
              <small role="status">{quotaWaitText(p,budget)}</small>
            ) : paused ? (
              <small>
                {budget.reason}{" "}
                {budget.nextCheck > 0 &&
                  "Next check " + new Date(budget.nextCheck).toLocaleString()}
              </small>
            ) : active ? (
              <small>
                {researching
                  ? "Then " + name(p.actor) + " writes the draft"
                  : p.state === "Planning"
                    ? p.briefing?.at(-1)?.to === p.actor
                      ? p.briefing.at(-1)?.task
                      : "Choose who should take the brief"
                    : p.tickets.at(-1)?.task}{" "}
                · {p.used} {p.ongoing?.managerRuns ? "" : "of "+p.limit} runs used
              </small>
            ) : p.state === "Needs input" ? (
              <p role="status">
                {p.question
                  ? "Waiting for your answer"
                  : p.ownerPause
                    ? p.reason?.replace(/^Paused by you\. /, "")
                    : p.reason}
              </p>
            ) : p.state === "Ready" ? (
              <small>
                {reviewedByManager
                  ? "The manager’s findings and draft are available here."
                  : managerOwns
                    ? "Check the current assignment evidence."
                    : "Check each draft and its evidence. Acceptance applies to internal work only."}
              </small>
            ) : null}
            {p.overdue && (
              <small role="alert">
                Past target date · Review the assignee or revise the task.
              </small>
            )}
            {p.approval && (
              <details>
                <summary>Acceptance record</summary>
                <small>
                  Revision {p.approval.revision} ·{" "}
                  {new Date(p.approval.at).toLocaleString()} · Internal only
                </small>
                <code>{p.approval.digest}</code>
              </details>
            )}
          </div>
        </div>
      )}
      <details
        className="projectHistory"
        onToggle={(e) => expand(e.currentTarget.open)}
      >
        <summary>
          <History size={16} /> Activity · {steps.length}{" "}
          <span>
            {latest && (latest.actorName || name(latest.person))} ·{" "}
            {latest?.kind ? activityLabels[latest.kind] : "Earlier entry"}
          </span>
        </summary>
        {expanded && (
          <>
            <div className="historyOptions">
              <button
                type="button"
                aria-pressed={!draftsOnly}
                onClick={() => filter(false)}
              >
                All activity
              </button>
              <button
                type="button"
                aria-pressed={draftsOnly}
                onClick={() => filter(true)}
              >
                <FileText size={14} /> Draft versions ({drafts.length})
              </button>
            </div>
            {draftsOnly && !drafts.length && (
              <p>
                No versioned drafts yet. Older work is listed under All
                activity.
              </p>
            )}
            <div className="historyList">
              {(draftsOnly ? drafts : steps)
                .slice()
                .reverse()
                .map(({ event, index, version }) => (
                  <Step
                    key={index}
                    project={p}
                    event={event}
                    version={version}
                    name={name}
                  />
                ))}
            </div>
          </>
        )}
      </details>
      {!expanded && people && steps.length > 0 && (
        <ol aria-label="Recent activity" className="recentWork">
          {steps
            .slice(-2)
            .reverse()
            .map(({ event, index }) => {
              const actor = people.find((person) => person.id === event.person);
              const task = p.tickets.find((t) => t.id === event.ticket);
              return (
                <li key={index}>
                  {actor ? (
                    <Face index={actor.portrait} />
                  ) : (
                    <History size={18} />
                  )}
                  <div>
                    <b>
                      {event.actorName ||
                        (event.person === "Owner" ? "You" : name(event.person))}
                    </b>{" "}
                    ·{" "}
                    {event.kind ? activityLabels[event.kind] : "Project update"}
                    {task && " · " + task.task}
                    <small>{new Date(event.at).toLocaleString()}</small>
                  </div>
                </li>
              );
            })}
        </ol>
      )}
    </div>
  );
}
