import { useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  CalendarDays,
  ChartNoAxesColumn,
  Cpu,
  Layers,
  ShieldCheck,
  ClipboardList,
  Settings2,
} from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import type { Office } from "../contracts";
import { visitProfile } from "../app/routes";
import { visitWork } from "../projects/workLinks";
import { workTitle } from "../projects/WorkReview";
import { involved } from "../projects/TaskLinks";
import { requestToken, requestsFor } from "../projects/ProjectRequests";
import "./focusProfile.css";

type Desk = ReturnType<OfficeService["view"]>;
type Props = { desk: Desk; id: string; office: Office };
const date = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

export function Processing({ desk, id, office }: Props) {
  const settings = desk.defaults[id];
  const delivery = desk.profileEvidence[id];
  const employee = desk.people.find((e) => e.id === id);
  if (!settings || !employee) return null;
  const supported = desk.models.some(
    (m) => m.model === settings.model && m.efforts.includes(settings.effort),
  );
  const usesAgy = settings.model.startsWith("agy-");
  const title = desk.excerptSimulation
    ? "Offline simulation"
    : (usesAgy ? "AGY · " : "Codex · ") +
      (settings.model === "default" ? "Provider default" : settings.model);
  return (
    <>
      <button
        className="processingTrigger"
        aria-label="Processing details"
        popoverTarget="focusProcessing"
      >
        <Cpu size={16} />
        <span>Processing details</span>
      </button>
      <section
        popover="auto"
        id="focusProcessing"
        className="processingCard"
        aria-label="Chat processing"
      >
        <small>Direct chat · You and {employee.name}</small>
        <h3>{title}</h3>
        <p>
          {settings.effort} effort · {settings.priority} priority
          {desk.modelPolicies[id]?.locked ? " · Locked" : ""}
        </p>
        <p>
          {desk.localChatOnly
            ? "Only local replies are enabled here."
            : desk.excerptSimulation
              ? "This practice office uses simulated replies."
              : usesAgy
                ? "AI replies use your Antigravity (AGY) CLI connection. Local lookups use no model."
                : "AI replies use your Codex connection. Local lookups use no model."}
        </p>
        {!desk.excerptSimulation && (
          <small>Connection · {desk.connectionLabel}</small>
        )}
        {!supported && (
          <p role="status">The saved model and effort are unavailable.</p>
        )}
        <p>
          {delivery?.cli
            ? "Last confirmed CLI delivery · " + date(delivery.cli)
            : "No confirmed CLI delivery with these settings."}
        </p>
        {delivery?.simulation && (
          <p>Last simulation · {date(delivery.simulation)}</p>
        )}
        <small>
          Project settings may differ. Private excerpts require separate
          approval.
        </small>
        <footer>
          <button onClick={() => visitProfile(office, id, "settings")}>
            Agent settings <ArrowUpRight size={14} />
          </button>
          <button popoverTarget="focusProcessing" popoverTargetAction="hide">
            Close
          </button>
        </footer>
      </section>
    </>
  );
}
export function ProfileFacts({
  desk,
  id,
  office,
  open,
}: Props & { open: (page: number) => void }) {
  const grants = desk.access.choices.filter(
    (c) => c.enabled && c.users.includes(id),
  );
  const pending = desk.access.requests.filter(
    (c) => c.employee === id && c.status !== "Assigned",
  );
  const skills = desk.employeeSkills[id];
  const proof = desk.latestSkillTests[id];
  const notes = desk.notes.filter(
    (n) => n.scope === "person" && n.target === id,
  );
  const heartbeat = desk.heartbeats[id];
  const accepted = desk.projects.filter(
    (p) =>
      p.acceptedInternally &&
      !p.memory.stale &&
      p.tickets.some(
        (t, i) =>
          t.employee === id && t.accepted && p.comparisons[i]?.chainCurrent,
      ),
  );
  const person = desk.people.find((e) => e.id === id);
  if (!person) return null;
  const settings = desk.defaults[id];
  return (
    <section className="focusFacts" aria-label="Employee details">
      {person.role === "Researcher" && (
        <button
          type="button"
          className="profileSettings"
          onClick={() => visitProfile(office, id, "find-skills")}
        >
          <Layers size={17} />
          Find skills for {person.name}
          <ArrowUpRight size={14} />
        </button>
      )}
      <details>
        <summary>
          <Layers />
          Skills & tests
        </summary>
        <p>
          {skills?.packs.length
            ? "Additional skills · " + skills.packs.join(", ")
            : "No additional skill sets."}
        </p>
        <div className="skillPills">
          {skills?.items.map((s) => (
            <span key={s}>{s}</span>
          ))}
        </div>
        <h4>Latest verified checklist</h4>
        <p>
          {proof
            ? proof.title +
              " v" +
              proof.version +
              " · " +
              proof.model +
              " · " +
              date(proof.at)
            : "No verified checklist test for the current settings."}
        </p>
        <small>
          Role skills describe duties. They do not grant tools or prove results.
        </small>
        <button onClick={()=>visitProfile(office,id,"skills")}>Manage skills <ArrowUpRight/></button>
      </details>
      <details>
        <summary>
          <ShieldCheck />
          Access <small>{grants.length} active</small>
        </summary>
        {grants.map((g) => (
          <p key={g.id}>
            <b>{g.title}</b>
            <small>
              v{g.version} · {g.permission} · No expiry recorded
            </small>
          </p>
        ))}
        {!grants.length && <p>No active extension grants.</p>}
        {pending.map((g) => (
          <p key={g.id}>
            {g.title} · {g.status}
          </p>
        ))}
        {desk.projects
          .filter(
            (p) =>
              p.document?.employee === id && p.document.state === "Approved",
          )
          .map((p) => (
            <p key={p.id}>
              Private excerpt · One draft only <small>{p.goal}</small>
            </p>
          ))}
        <small>
          Temporary project permissions are separate. Check Work for the current
          scope.
        </small>
        <button onClick={()=>visitProfile(office,id,"access")}>Review extension access <ArrowUpRight/></button>
      </details>
      <details>
        <summary>
          <BookOpen />
          Memory
        </summary>
        <p>
          {notes.length
            ? notes.length + " saved for this employee."
            : "No personal notes saved."}
        </p>
        {notes.slice(0, 3).map((n) => (
          <small key={n.id}>
            {n.at ? "Saved " + date(n.at) : "Saved date unknown"} ·{" "}
            {n.expires ? "Expires " + date(n.expires) : "No expiry set"}
          </small>
        ))}
        <button onClick={() => open(2)}>
          Open memory <ArrowUpRight />
        </button>
      </details>
      <details>
        <summary>
          <CalendarDays />
          Schedule
        </summary>
        <p>
          {heartbeat?.minutes
            ? "Check assignments every " + heartbeat.minutes + " minutes."
            : "Heartbeat off · On demand"}
        </p>
        {heartbeat?.proposed ? (
          <small>
            Suggested interval · {heartbeat.proposed} minutes. Not enabled.
          </small>
        ) : null}
        {heartbeat?.checked ? (
          <small>
            Last check · {date(heartbeat.checked)} · {heartbeat.report}
          </small>
        ) : null}
        {heartbeat?.minutes && heartbeat.due ? (
          <small>Next due · {date(heartbeat.due)}</small>
        ) : null}
        {person.availability.held && <small>Employee paused</small>}
        <button onClick={()=>visitProfile(office,id,"heartbeat")}>Manage heartbeat <ArrowUpRight/></button>
        <button onClick={()=>visitProfile(office,id,"reports")}>Manage reports <ArrowUpRight/></button>
      </details>
      <details>
        <summary>
          <ChartNoAxesColumn />
          Performance
        </summary>
        <p>
          {accepted.length
            ? accepted.length +
              " internally accepted " +
              (accepted.length === 1 ? "project" : "projects")
            : "No verified accepted work yet."}
        </p>
        {accepted.slice(0, 4).map((p) => (
          <button key={p.id} onClick={() => visitWork(office, p.id)}>
            {p.goal}
            <ArrowUpRight />
          </button>
        ))}
        <small>
          Counts accepted projects with a current review chain where this
          employee drafted work. Business impact is unknown.
        </small>
      </details>
      <button
        className="profileSettings"
        onClick={() => visitProfile(office, id, "settings")}
      >
        <Settings2 />
        Settings <ArrowUpRight />
      </button>
      {settings && (
        <small className="profileModel">
          {settings.model === "default" ? "Codex default" : settings.model} ·{" "}
          {settings.effort} effort
        </small>
      )}
    </section>
  );
}

export function FocusTasks({
  desk,
  id,
  office,
  request,
  review,
  tasks,
  brief,
}: Omit<Props, "desk"> & {
  desk?: Desk;
  request?: string;
  review: (id: string, token: string) => void;
  tasks: () => void;
  brief?: { start: () => void; disabled: boolean };
}) {
  const [chosen, set] = useState("");
  const person = desk?.people.find((e) => e.id === id);
  const pending =
    desk?.projects.filter(
      (p) => involved(p, id) && !["Canceled", "Complete"].includes(p.state),
    ) ?? [];
  const current =
    pending.find((p) => requestToken(p) === request) ??
    pending.find((p) => p.id === chosen) ??
    pending.find((p) => requestsFor(p, id)) ??
    pending.find((p) => p.actor === id) ??
    pending[0];
  const actor = desk?.people.find((e) => e.id === current?.actor);
  const title = current && workTitle(current.goal);
  const ticket = current?.tickets.at(-1);
  const stage =
    current?.state === "Ready"
      ? 3
      : current?.state === "Review" || ticket?.output
        ? 2
        : ticket
          ? 1
          : 0;
  return (
    <section className="focusTasks" aria-label="Assignment details">
      <header>
        <ClipboardList size={18} />
        Current work <span>{pending.length}</span>
      </header>
      {!person ? (
        <p>Checking assignments…</p>
      ) : !current ? (
        <>
          <h3>No open assignments</h3>
          {brief ? (
            <>
              <p>{person.profile.remit}</p>
              {!!desk?.employeeSkills[id]?.items.length && (
                <div className="skillPills">
                  {desk.employeeSkills[id].items.slice(0, 4).map((s) => (
                    <span key={s}>{s}</span>
                  ))}
                </div>
              )}
              <button
                className="reviewRequest"
                disabled={brief.disabled}
                onClick={brief.start}
              >
                Create a brief <ArrowUpRight />
              </button>
              <small>
                Review the goal, people and run limit before starting. Nothing
                runs when you open the brief.
              </small>
            </>
          ) : (
            <p>
              {person.role === "Reviewer"
                ? "Review assignments will appear here."
                : "Choose Plan a task in chat to review an assignment for " +
                  person.name +
                  ". Asking a question keeps it in chat."}
            </p>
          )}
          <button onClick={tasks}>
            View task history <ArrowUpRight />
          </button>
        </>
      ) : (
        <>
          {pending.length > 1 && (
            <select
              aria-label="Choose assignment"
              value={current.id}
              disabled={
                !!request && pending.some((p) => requestToken(p) === request)
              }
              onChange={(e) => set(e.target.value)}
            >
              {pending.map((p) => (
                <option key={p.id} value={p.id}>
                  {workTitle(p.goal)} · {p.id.slice(0, 5)}
                </option>
              ))}
            </select>
          )}
          <h3 className="assignmentTitle">{title}</h3>
          <div className="assignmentContext">
            <span className="taskStatus">{current.state}</span>
            {title !== current.goal && (
              <details key={current.id}>
                <summary>Full brief</summary>
                <p>{current.goal}</p>
              </details>
            )}
          </div>
          <ol aria-label="Current stage">
            {["Plan", "Draft", "Review", "Accept"].map((s, i) => (
              <li
                key={s}
                aria-current={stage === i ? "step" : undefined}
                data-past={i < stage}
              >
                {s}
              </li>
            ))}
          </ol>
          <dl>
            <dt>Assigned to</dt>
            <dd>{actor?.name ?? "Check assignment"}</dd>
            <dt>Target</dt>
            <dd>{current.due || "No date set"}</dd>
            <dt>Runs</dt>
            <dd>
              {current.used} of {current.limit}
            </dd>
          </dl>
          {current.success && (
            <>
              <h4>Done when</h4>
              <p>{current.success}</p>
            </>
          )}
          {current.reason && requestToken(current) !== request && (
            <p className="waitingReason">{current.reason}</p>
          )}
          {current.document?.state === "Approved" && (
            <p>
              {current.document.reportMonth
                ? "Received · Awaiting validation"
                : "Approved for one private draft"}
            </p>
          )}
          {requestsFor(current, id) && requestToken(current) !== request && (
            <button
              className="reviewRequest"
              onClick={() => review(current.actor, requestToken(current))}
            >
              {current.question?.reportMonth
                ? "Choose report"
                : current.question
                  ? "Review question"
                  : "Inspect sharing request"}
              <ArrowUpRight />
            </button>
          )}
          <button onClick={() => visitWork(office, current.id)}>
            Open assignment <ArrowUpRight />
          </button>
        </>
      )}
    </section>
  );
}
