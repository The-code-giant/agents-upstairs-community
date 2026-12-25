import { FocusTasks, Processing } from "../team/FocusProfile";
import { createPortal } from "react-dom";
import {officeAssignments,type AssignmentInfo} from "../operations/officeDecisions";
export type {AssignmentInfo} from "../operations/officeDecisions";
import { OfficeRequests } from "../operations/OfficeRequests";
import { roleDisplayTitle } from "../team/roleLabels";
import {
  PersonProjects,
  involved,
  compactGoalTitle,
  projectStatusTone,
} from "../projects/TaskLinks";
import { visitWork } from "../projects/workLinks";
import { useState, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import {
  ArrowUpRight,
  MessageCircle,
  ListChecks,
  Activity,
  Users,
} from "lucide-react";
import { activityLabels } from "../projects/ProjectActivity";
import { api } from "../api";
import type { OfficeService } from "../../server/operations/officeService";
import type { Office } from "../contracts";
import { presence, type View } from "./presence";
import {
  ChatRejection,
  Conversation,
  useConversation,
  beginChatWork,
} from "../conversation/Conversation";
import "./officeDesk.css";
type Desk = ReturnType<OfficeService["view"]>;
export type Panel = "Chat" | "Tasks" | "Activity";
import { Face } from "./Face";
export { Face };
export type FocusProfile = {desk: Desk; checkedAt:number} & Pick<Desk["people"][number], "id" | "profile">;
export function OfficeDesk({
  focus,wide,illustrated,
  showProfile,
  summarize,
  focusIntent,
  queue,
  request,
  pick,
  office,
  v,
  selected,
  choose,
  tab,
  change,
  open,
  children,
}: {
  focus:boolean;wide:boolean;illustrated:boolean;
  office: Office;
  v: View;
  showProfile: (value?: FocusProfile) => void;
  summarize: (items: AssignmentInfo[]) => void;
  focusIntent: number;
  queue: HTMLDivElement | null;
  request?: string;
  pick: (person: string, token?: string, focus?: boolean) => void;
  selected: string;
  choose: (id: string) => void;
  tab: Panel;
  change: (t: Panel) => void;
  open: (n: number) => void;
  children: ReactNode;
}) {
  const [state, set] = useState<Desk>(),
    [error, warn] = useState(""),
    [activityFilter, setActivityFilter] = useState<"all" | "active" | "attention" | "ready">("all"),
    [activityQuery, setActivityQuery] = useState(""),
    chat = useConversation();
  const assignments=useMemo(()=>state&&!error?officeAssignments(state,v.paused):[],[state,error,v.paused]);
  useEffect(()=>summarize(assignments),[assignments,summarize]);
  const sending = chat.pending?.person;
  const waitingForOwner = state?.projects.some(
    (p) => p.question || p.document?.state === "Private draft" ||
      (p.document?.state === "Approved" && p.state === "Assigned" && !state.budget.reason),
  );
  const seq = useRef(0);
  const checkedAt = useRef(0);
  const path = "/api/" + office + "/desk";
  async function load(action?: object) {
    const stamp = ++seq.current;
    try {
      const r = await api(
        path,
        action
          ? {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(action),
            }
          : {},
      );
      if (
        !r.ok &&
        r.status === 400 &&
        r.headers.get("X-CompanyOS-Chat") === "declined" &&
        (action as { kind?: string })?.kind === "ask"
      )
        throw new ChatRejection(await r.text());
      if (!r.ok) throw Error(await r.text());
      const next: Desk = await r.json();
      if (stamp === seq.current) {
        checkedAt.current = Date.now();
        set(next);
        warn("");
      }
      return next;
    } catch (e) {
      if ((action as {kind?:string})?.kind === "researchPage") throw e;
      if (e instanceof ChatRejection) throw e;
      if (stamp === seq.current) warn((e as Error).message);
    }
  }
  useEffect(() => {
    if (sending) return;
    if (v.paused) {
      seq.current++;
      // A company hold stops AI. An explicit task or activity view can still
      // read the authenticated desk once. A locked host rejects this read.
      if (tab !== "Chat") void load();
      return;
    }
    void load();
    const timer = setInterval(
      () => {
        if (!document.hidden && !sending) void load();
      },
      waitingForOwner ? 2500 : tab === "Activity" ? 6000 : 20000,
    );
    return () => {
      clearInterval(timer);
    };
  }, [office, tab, sending, v.paused, waitingForOwner, !!request]);
  const i = Math.max(
      0,
      v.roster.findIndex((x) => x.id === selected),
    ),
    p = v.roster[i],
    id = p.id;
  const person = state?.people.find((x) => x.id === id);
  useEffect(() => {
    showProfile(!error && state && person ? { id, profile: person.profile,desk:state,checkedAt:checkedAt.current } : undefined);
  }, [error, id, person, state, showProfile]);
  const status = presence(v, id, i);
  const delivered = useRef(0);
  useLayoutEffect(() => {
    if (delivered.current === focusIntent) return;
    if (!person && !error && !v.paused) return;
    delivered.current = focusIntent;
    const desk = document.getElementById("officeDesk");
    const selector = request
      ? ".requestTop button"
      : tab === "Chat"
        ? ".composer textarea"
        : ".hqTabs [aria-pressed=true]";
    desk?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  }, [focusIntent, person, error, v.paused, request, tab]);

  const related = state?.projects.filter((x) => involved(x, id)) || [];
  const groups = related
    .map((project) => ({
      project,
      entries: project.log
        .map((e, index) => ({ ...e, index }))
        .filter((e) => project.manager === id || e.person === id)
        .reverse(),
    }))
    .filter((g) => g.entries.length)
    .sort((a, b) => b.entries[0].at - a.entries[0].at);
  const name = (key: string) =>
    v.roster.find((x) => x.id === key)?.name ||
    (key.includes("-") ? "Former employee" : key);
  const blocked = v.paused ? "Office paused" : v.available.reason;
  function assign() {
    if (person) beginChatWork(office, person, chat.drafts[id] || "", open);
  }
  return (
    <>
      {queue &&
        v.paused &&
        createPortal(
          <p className="officePausedRequests" role="status">
            Office paused. Requests will return here when work resumes.
          </p>,
          queue,
        )}
      {queue &&
        state &&
        !error &&
        !v.paused &&
        createPortal(
          <OfficeRequests
            assignments={assignments}
            work={id=>visitWork(office,id)}
            v={v}
            pick={(person, token) => pick(person, token, true)}
            current={request}
          />,
          queue,
        )}
      <section id="officeDesk" className="hqDesk" aria-label="Office desk">
        {illustrated && <div className="focusScene" aria-hidden="true"><Face index={p.portrait} /></div>}
        <div className="hqPerson">
          <Face index={p.portrait} />
          <div>
            <strong>{p.name}</strong>
            <small>
              {roleDisplayTitle(p, {
                reporting: v.reporting,
                departmentLeads: state?.departmentLeads,
                seats: state?.seats,
              })}{" "}
              · {sending === id ? "Thinking…" : status.status}
            </small>
          </div>
          {focus && state && person && !error && <Processing key={id} desk={state} id={id} office={office}/>}
          <button
            aria-label="Open full inbox"
            title="Open full inbox"
            onClick={() => {
              sessionStorage.setItem("chat-" + office, id);
              open(11);
            }}
          >
            <ArrowUpRight size={18} />
          </button>
        </div>
        <div className="hqTabs">
          {(["Chat", "Tasks", "Activity"] as const).map((t, j) => {
            const Icon = [MessageCircle, ListChecks, Activity][j];
            return (
              <button
                key={t}
                aria-pressed={tab === t}
                onClick={() => change(t)}
              >
                <Icon size={15} />
                {t}
              </button>
            );
          })}
        </div>
        {error && (
          <p role="alert" className="hqError">
            {error}{" "}
            <button
              onClick={() => {
                warn("");
                void load();
              }}
            >
              Retry
            </button>
          </p>
        )}
        {tab === "Chat" ? (
          v.paused && request ? (
            <p role="status">
              This request is paused. Resume the office to review it.
            </p>
          ) : person ? (
            <Conversation
              office={office}
              open={open}
              desk={state!}
              key={office + "-" + id}
              person={person}
              chat={chat}
              requestRoute={{
                token: request,
                select: (token) => pick(id, token),
              }}
              compact
              send={load}
              blocked={blocked}
              nextCheck={v.available.nextCheck}
              capacity={() => open(4)}
            />
          ) : (
            <p role="status">
              {v.paused
                ? "Office paused"
                : error
                  ? "Conversation unavailable"
                  : "Opening chat…"}
            </p>
          )
        ) : tab === "Tasks" ? (
          <div className="hqScroll hqManage">
            <div className="hqSectionHead">
              <div className="hqSectionTitle">
                <h2>{p.name} · Tasks</h2>
                {!!related.length && (
                  <span className="hqCountBadge">{related.length}</span>
                )}
              </div>
              {p.role !== "Reviewer" && (
                <button className="hqActionBtn" onClick={assign}>
                  Assign work ↗
                </button>
              )}
            </div>
            {error && (
              <p role="alert" className="hqError">
                Couldn’t open tasks. Reopen Tasks to try again.
              </p>
            )}
            {!state && !error && <p role="status" className="hqEmptyNote">Opening tasks…</p>}
            {state && !error && !related.length && (
              <p className="hqEmptyNote">{status.detail || "No projects assigned."}</p>
            )}
            {!error && (
              <PersonProjects
                key={id}
                office={office}
                projects={related}
                person={id}
                name={name}
              />
            )}
            <h3>Team goals</h3>
            {children}
          </div>
        ) : (
          <div className="hqScroll hqManage">
            <div className="hqSectionHead">
              <div className="hqSectionTitle">
                <h2>{p.name} · Activity</h2>
                {!!groups.length && (
                  <span className="hqCountBadge">{groups.length}</span>
                )}
              </div>
            </div>
            {status.detail && (
              <p className="hqStatusSummary">
                <strong>{status.status}</strong> · {status.detail}
              </p>
            )}
            {!groups.length && !status.detail && (
              <p className="hqEmptyNote">No project activity yet.</p>
            )}
            {groups.length >= 2 && (() => {
              const actCounts = {
                all: groups.length,
                active: groups.filter(({ project }) => !["Ready", "Complete", "Canceled", "Needs input"].includes(project.state) && !project.ownerPause && !project.checkpointWaiting).length,
                attention: groups.filter(({ project }) => project.state === "Needs input" || !!project.ownerPause || !!project.checkpointWaiting).length,
                ready: groups.filter(({ project }) => project.state === "Ready" || project.state === "Complete").length,
              };
              return (
                <div className="hqActivityControls">
                  <div className="hqFilterBar" role="group" aria-label="Filter activity">
                    {([
                      ["all", "All", actCounts.all],
                      ["active", "In progress", actCounts.active],
                      ["attention", "Needs input", actCounts.attention],
                      ["ready", "Ready", actCounts.ready],
                    ] as const)
                      .filter(([key, , count]) => key === "all" || count > 0)
                      .map(([key, label, count]) => (
                        <button
                          key={key}
                          type="button"
                          className="hqFilterPill"
                          aria-pressed={activityFilter === key}
                          onClick={() => setActivityFilter(key)}
                        >
                          {label} <small>{count}</small>
                        </button>
                      ))}
                  </div>
                  {groups.length >= 4 && (
                    <input
                      type="search"
                      className="hqActivitySearch"
                      aria-label="Filter activity by project"
                      placeholder="Filter projects…"
                      value={activityQuery}
                      onChange={(e) => setActivityQuery(e.target.value)}
                    />
                  )}
                </div>
              );
            })()}
            {groups
              .filter(({ project }) => {
                if (activityFilter === "ready" && project.state !== "Ready" && project.state !== "Complete") return false;
                if (activityFilter === "attention" && project.state !== "Needs input" && !project.ownerPause && !project.checkpointWaiting) return false;
                if (activityFilter === "active" && (["Ready", "Complete", "Canceled", "Needs input"].includes(project.state) || !!project.ownerPause || !!project.checkpointWaiting)) return false;
                const q = activityQuery.trim().toLowerCase();
                if (q && !project.goal.toLowerCase().includes(q) && !(project.ongoing?.department ?? "").toLowerCase().includes(q)) return false;
                return true;
              })
              .map(({ project, entries }) => {
                const stateLabel = project.checkpointWaiting
                  ? "Review checkpoint"
                  : project.ownerPause
                    ? "Paused"
                    : project.afterStep
                      ? "Queued"
                      : project.state === "Needs input"
                        ? "Waiting for you"
                        : project.state === "Ready"
                          ? "Ready"
                          : project.state;
                const tone = projectStatusTone(project);
                const dept = project.ongoing?.department?.split(" · ")[0]?.trim();
                const latestAt = new Date(entries[0].at).toLocaleString(undefined, {
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                });
                return (
                  <section className="hqHistory" key={id + ":" + project.id}>
                    <strong title={project.goal}>{compactGoalTitle(project.goal)}</strong>
                    <div className="hqHistoryBar">
                      <div className="hqRunState">
                        <span className={"hqStatusPill tone-" + tone}>{stateLabel}</span>{" "}
                        · {project.used}{" "}
                        {project.ongoing?.managerRuns ? "" : "of " + project.limit + " "}
                        {project.used === 1 ? "run" : "runs"}
                        {dept && <span className="hqDeptChip">{dept}</span>}
                      </div>
                      <button
                        type="button"
                        className="hqOpenBtn"
                        onClick={() => {
                          visitWork(office, project.id);
                        }}
                      >
                        Open project ↗
                      </button>
                    </div>
                    {project.state === "Needs input" && project.reason && (
                      <p className="hqStop">
                        {project.reason} No work is running on this project.
                      </p>
                    )}
                    <details className="hqTimeline">
                      <summary>
                        <span>
                          {entries.length} {entries.length === 1 ? "update" : "updates"}
                        </span>
                        <small>{latestAt}</small>
                      </summary>
                      {entries.map((e) => {
                        const receipt = e.event && project.receipts?.find(r => r.event === e.event);
                        return (
                          <details className="hqEvent" key={e.index}>
                            <summary>
                              <div className="hqEventHead">
                                <span className="hqEventLabel">
                                  {e.kind ? activityLabels[e.kind] : "Update"} ·{" "}
                                  {e.actorName || name(e.person)}
                                </span>
                                <small className="hqEventTime">
                                  {new Date(e.at).toLocaleTimeString(undefined, {
                                    hour: "numeric",
                                    minute: "2-digit",
                                  })}
                                </small>
                              </div>
                              {e.kind === "assignment" && (
                                <small className="hqEventSub">{e.text.split(" · ")[0].slice(0, 80)}</small>
                              )}
                            </summary>
                            <p className="hqEventBody">{e.text}</p>
                            {receipt && (
                              <small className="hqReceiptLine">
                                Run receipt · {receipt.stage} · {receipt.result} ·{" "}
                                {receipt.tokens === undefined
                                  ? "Usage unknown"
                                  : receipt.tokens.toLocaleString() + " tokens"}
                              </small>
                            )}
                          </details>
                        );
                      })}
                    </details>
                  </section>
                );
              })}
          </div>
        )}
      </section>
      {wide && <FocusTasks key={id} desk={error?undefined:state} id={id} office={office} request={request}
        review={(person,token)=>pick(person,token,true)}
        brief={!person || person.role==="Reviewer" || person.availability.held || v.paused ? undefined : {start:assign,disabled:!!sending}}
        tasks={()=>change("Tasks")} />}
      <div className="hqStrip" aria-label="Office teammates">
        {v.roster.map((e, k) => (
          <button
            key={e.id}
            aria-label={
              "Talk to " +
              e.name +
              " " +
              (sending === e.id ? "Thinking…" : presence(v, e.id, k).status)
            }
            aria-pressed={e.id === id}
            onClick={() => choose(e.id)}
          >
            <Face index={e.portrait} />
            <span>
              <strong>{e.name}</strong>{" "}
              <small>
                {sending === e.id ? "Thinking…" : presence(v, e.id, k).status}
              </small>
            </span>
          </button>
        ))}
        <button onClick={() => open(3)}>
          <Users size={18} />
          Manage team
        </button>
      </div>
    </>
  );
}
