import { ProfileFacts } from "../team/FocusProfile";
import { createPortal } from "react-dom";
import { useLayoutEffect, useRef, useState } from "react";
import "../operations/operations.css";
import type { Office } from "../contracts";
import { visitProfile } from "../app/routes";
import { Face, type FocusProfile, type AssignmentInfo } from "./OfficeDesk";
import { presence, type View } from "./presence";
import { workTitle } from "../projects/WorkReview";
import { skills } from "../team/specialties";
import {
  ContactRound,
  ChevronDown,
  MessageCircle,
  ArrowUpRight,
  Users,
  BriefcaseBusiness,
  BookOpen,
} from "lucide-react";
export const modes = ["Living Office", "Focus", "Operations"] as const;
export type Mode = (typeof modes)[number];
export function OfficeViews({
  v,
  office,
  profile,
  mode,
  id,
  choose,
  project,
  open,
  activeRequest,
  assignments,
  groupState,
  group,
  jumpTo,
  clearJump,
  department,
  review,
  chosen,
  select,
  query,
}: {
  v: View;
  office: Office;
  profile?: FocusProfile;
  mode: Mode;
  id: string;
  choose: (id: string) => void;
  project: (id: string) => void;
  open: (page: number) => void;
  activeRequest?: string;
  assignments: AssignmentInfo[];
  groupState: Map<string, "closed" | "full" | "compact">;
  group: (name: string, value: "closed" | "full" | "compact") => void;
  jumpTo: string;
  clearJump: () => void;
  department: (name: string) => void;
  review: (person: string, token: string) => void;
  chosen: string;
  select: (value: string) => void;
  query: string;
}) {
  const [onlyWaiting, setWaiting] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!jumpTo || mode !== "Operations") return;
    if (onlyWaiting) { setWaiting(false); return; }
    const target = Array.from(
      root.current?.querySelectorAll<HTMLButtonElement>(".deptHeading") ?? [],
    ).find((el) => el.dataset.department === jumpTo);
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest" });
    }
    clearJump();
  }, [jumpTo, mode, clearJump, onlyWaiting]);
  const people = v.roster.map((p, i) => {
    const report = v.reporting?.find((r) => r.id === p.id);
    const dept =
      report?.department || (p.role === "Manager" ? "Leadership" : "General");
    const tasks = v.projects.filter((t) => {
      const assignment = assignments.find((item) => item.id === t.id);
      return (
        (assignment?.person ?? t.actor) === p.id &&
        !["Complete", "Canceled"].includes(t.state)
      );
    });
    const info = (t: (typeof tasks)[number]) =>
      assignments.find((item) => item.id === t.id && item.person === p.id);
    const task =
      (activeRequest
        ? tasks.find((t) => info(t)?.request === activeRequest)
        : undefined) ??
      tasks.find((t) => info(t)?.request) ??
      tasks[0];
    return {
      task,
      meta: task && info(task),
      p,
      i,
      dept,
      tasks,
      status: presence(v, p.id, i),
      lead:
        v.roster.find((x) => x.id === report?.lead)?.name ||
        v.roster.find((x) => x.role === "Manager")?.name,
    };
  });
  if (!people.length)
    return <p>No employees yet. Open Team to add your first employee.</p>;
  const { p, dept, tasks, status, lead } =
    people.find((x) => x.p.id === id) ?? people[0];
  const details = profile?.id === p.id ? profile.profile : undefined;
  const groups = [...new Set(people.map((x) => x.dept))];
  const filter = groups.includes(chosen) ? chosen : "";
  const matches = people.filter(
    (x) =>
      (query || !filter || filter === x.dept) &&
      [
        x.p.name,
        x.p.specialty,
        x.p.role,
        x.dept,
        ...(x.p.skillSet ?? skills(x.p)),
      ]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const operations = mode === "Operations" && !query;
  const pending = operations && profile && !v.paused ? assignments.flatMap(item => {
    const member = people.find(x => x.p.id === item.person);
    if (!member || !item.request) return [];
    return [{ ...item, request: item.request, member }];
  }) : [];
  const inScope = pending.filter(item => !filter || item.member.dept === filter);
  const pinned = inScope.find(item => item.request === activeRequest) ??
    inScope.find(item => item.person === id) ?? inScope[0];
  const decisions = pinned ? [pinned, ...(onlyWaiting ? inScope.filter(item => item !== pinned) : [])] : [];
  const reviewing = operations && onlyWaiting;
  return (
    <div ref={root} className={operations ? "viewContent workload" : "viewContent"}>
      {mode === "Focus" && !query ? (
        <>
          <div className="viewHero">
            <Face index={p.portrait} />
            <div>
              <h2>{p.name}</h2>
              {details?.pronouns && <small>{details.pronouns}</small>}
              <span>
                {p.specialty || p.role} · {dept}
              </span>
            </div>
          </div>
          <p>
            {p.role === "Manager" ? "Reports to you" : "Reports to " + lead}
          </p>
          <div className="profileStatusLine">
          <span className="profileState" data-ready={status.status==="Available"}>{status.status}</span>
          <button className="seeGroup" onClick={() => department(dept)}>
            View {dept} · {people.filter((x) => x.dept === dept).length} on team{" "}
            <ArrowUpRight size={14} />
          </button>
          </div>
          <details key={p.id} className="focusIdentity">
            <summary><ContactRound size={18}/> Overview</summary>
            {details ? <>
              <h3>Responsibilities</h3>
              <p>{details.remit}</p>
              <h3>Communication style</h3>
              <p>{details.voice}</p>
            </> : <p>Open the full profile to check these details.</p>}
            <button onClick={() => visitProfile(office, p.id)}>
              Full profile & settings <ArrowUpRight size={15} />
            </button>
          </details>
          {profile?.id===p.id&&<ProfileFacts key={"facts-" + p.id} desk={profile.desk} id={p.id} office={office} open={open}/>}
          <h3 className="focusRole">Role skills</h3>
          <div className="skillPills">
            {(p.skillSet ?? skills(p)).map((s) => (
              <span key={s}>{s}</span>
            ))}
          </div>
          <section className="focusAssigned"><h3>Assigned work</h3>
          {tasks.length ? (
            tasks.map((t) => (
              <button
                className="viewTask"
                key={t.id}
                onClick={() => project(t.id)}
              >
                <span>{t.goal}</span>
                <small>{t.state} ↗</small>
              </button>
            ))
          ) : (
            <p>No open projects assigned.</p>
          )}
          </section>
          <div className="viewActions">
            <button onClick={() => open(3)}>
              <Users /> Team
            </button>
            <button onClick={() => open(2)}>
              <BookOpen /> Memory
            </button>
            <button onClick={() => open(12)}>
              <BriefcaseBusiness /> Work
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="viewTitle">
            <h2>
              {query ? "Search results" : "Team workload"}{" "}
              <small>
                · {matches.length} {matches.length === 1 ? "person" : "people"}
              </small>
            </h2>
            {operations && <button type="button" className="waitingFilter" aria-pressed={onlyWaiting}
              onClick={() => { setWaiting(!onlyWaiting); root.current?.scrollTo(0,0); }}>
              Waiting on you{profile && !v.paused ? " · " + inScope.length : ""}
            </button>}
            {!query && (
              <select
                aria-label="Filter department"
                value={filter}
                onChange={(e) => {
                  select(e.target.value);
                  if (groupState.get(e.target.value) === "closed")
                    group(e.target.value, "compact");
                }}
              >
                <option value="">All departments</option>
                {groups.map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
            )}
          </div>
          {reviewing && profile && !v.paused && <small className="requestTime">Requests checked {new Date(profile.checkedAt).toLocaleTimeString()}</small>}
          {operations && filter && pending.length > inScope.length &&
            <button className="otherRequests" onClick={() => { select(""); setWaiting(true); }}>
              {pending.length - inScope.length} waiting elsewhere · Show all departments
            </button>}
          {reviewing && !decisions.length && <p role="status">{v.paused ? "Requests are paused." :
            !profile ? "Waiting for current request data." : filter ? "No requests in this department." : "No requests waiting for you."}</p>}
          {decisions.length > 0 && <section className="decisionRows" aria-label="Requests waiting for you">
            {decisions.map(item => {
              const title = workTitle(item.goal);
              return <div key={item.request} className="decisionRow">
                <Face index={item.member.p.portrait}/>
                <div><strong>{item.member.p.name}</strong><small>{item.member.dept}</small></div>
                <strong>{title}{item.workReason&&<small>{item.workReason}</small>}</strong>
                <span>Waiting on you</span>
                <time dateTime={item.due || undefined}>{item.due || "—"}</time>
                {item.workReason?<button aria-label={"Open "+title+" in Work"} onClick={()=>project(item.id)}>Open in Work <ArrowUpRight size={14}/></button>:<button aria-label={"Review " + title + " with " + item.member.p.name}
                  onClick={() => review(item.person, item.request)}>Review in Focus <ArrowUpRight size={14}/></button>}
              </div>;
            })}
          </section>}
          {query && (
            <p className="officeSearchKeys" id="officeSearchKeys">
              Use ↑ and ↓ to browse people, Enter on a name to chat, or Esc to clear.
            </p>
          )}
          {!matches.length && (
            <p role={query ? undefined : "status"}>No matches. Try another name, role or skill.</p>
          )}
          {!reviewing && matches.length > 0 && (
            <div className="deptColumns" aria-hidden="true">
              <span>Employee</span>
              <span>Assignment</span>
              <span>Status</span>
              <span>Due</span>
            </div>
          )}
          {!reviewing && groups.map((g, idx) => {
            const rows = matches.filter((x) => x.dept === g);
            if (!rows.length) return null;
            const state = query ? "full" : groupState.get(g);
            const full = state === "full" || rows.length <= 4;
            const closed = state === "closed";
            const important = (x: (typeof rows)[number]) =>
              x.p.id === id
                ? 0
                : x.meta?.request
                  ? 1
                  : x.status.status === "Needs input"
                    ? 2
                    : 3;
            const sorted = full
              ? rows
              : [...rows].sort((a, b) => important(a) - important(b));
            const visible = full ? sorted : sorted.slice(0, 3);
            const waiting = operations ? inScope.filter(item => item.member.dept === g).length
              : rows.filter((x) => x.meta?.request).length;
            const more = sorted.slice(3).filter((x) => x.meta?.request).length;
            const room = operations ? (idx % 2) * 100 + "% " + (idx % 4 > 1 ? 100 : 0) + "%" : [
              "0% 15%",
              "52% 15%",
              "0% 88%",
              "100% 88%",
              "100% 15%",
              "51% 88%",
              "0% 50%",
              "100% 50%",
            ][idx % 8];
            return (
              <section className="deptGroup" key={g} aria-label={g}>
                <button
                  className="deptHeading"
                  data-department={g}
                  aria-controls={"dept-" + idx}
                  aria-expanded={!closed}
                  disabled={!!query}
                  onClick={() => group(g, closed ? "compact" : "closed")}
                >
                  <ChevronDown size={16} />
                  <i style={{ backgroundPosition: room }} aria-hidden="true">
                    {operations && !closed && visible.slice(0,3).map(x =>
                      <Face key={x.p.id} index={x.p.portrait}/>)}
                  </i>
                  <strong>
                    {g} · {rows.length}
                  </strong>
                  {waiting > 0 && <small>{waiting} waiting</small>}
                </button>
                <div id={"dept-" + idx} hidden={closed}>
                  {visible.map((x) => (
                    <div
                      key={x.p.id}
                      className="viewRow"
                      data-current={id === x.p.id}
                      data-person={x.p.id}
                    >
                      <button data-office-match={query ? "" : undefined} onClick={() => choose(x.p.id)}>
                        <Face index={x.p.portrait} />
                        <span>
                          {x.p.name}
                          <small>{x.p.specialty || x.p.role}</small>
                        </span>
                      </button>
                      {x.task ? (
                        <button
                          className="assignment"
                          onClick={() => project(x.task.id)}
                        >
                          {x.task.goal.slice(0, 64)} <ArrowUpRight size={13} />
                        </button>
                      ) : (
                        <small>No open assignment</small>
                      )}
                      {x.meta?.workReason ? <button className="reviewHere" onClick={()=>project(x.meta!.id)}>Open in Work <ArrowUpRight size={13}/></button>:x.meta?.request ? (
                        <button
                          className="reviewHere"
                          onClick={() => review(x.p.id, x.meta!.request!)}
                        >
                          Review in Focus <ArrowUpRight size={13} />
                        </button>
                      ) : (
                        <span
                          className="workStatus"
                          data-busy={!!x.status.busy}
                        >
                          {x.status.status}
                        </span>
                      )}
                      {x.meta?.due ? (
                        <time dateTime={x.meta.due} title={x.meta.due}>
                          {new Date(
                            x.meta.due + "T12:00:00",
                          ).toLocaleDateString(undefined, {
                            month: "short",
                            day: "numeric",
                          })}
                        </time>
                      ) : (
                        <small className="noDue">—</small>
                      )}
                    </div>
                  ))}
                  {!query && rows.length > 4 && (
                    <button
                      className="morePeople"
                      aria-expanded={full}
                      onClick={(e) => {
                        const section = e.currentTarget.closest("section");
                        const next = sorted[3].p.id;
                        group(g, full ? "compact" : "full");
                        requestAnimationFrame(() => {
                          const first = Array.from(
                            section?.querySelectorAll<HTMLElement>(
                              ".viewRow",
                            ) ?? [],
                          ).find((row) => row.dataset.person === next);
                          (full
                            ? section?.querySelector<HTMLButtonElement>(
                                ".deptHeading",
                              )
                            : first?.querySelector("button")
                          )?.focus();
                        });
                      }}
                    >
                      {full
                        ? "Show fewer"
                        : "Show " +
                          (rows.length - 3) +
                          " more" +
                          (more ? " · " + more + (more === 1 ? " person waiting" : " people waiting") : "")}
                    </button>
                  )}
                </div>
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}
export function ViewSwitch({
  slot,
  mode,
  change,
  ask,
  manager,
}: {
  mode: Mode;
  slot: HTMLElement | null;
  change: (m: Mode) => void;

  ask: () => void;
  manager: string;
}) {
  const tabs = (
    <div className="viewBar">
      <div role="group" aria-label="Office view">
        {modes.map((m) => (
          <button
            key={m}
            aria-label={m === "Operations" ? "Operations view" : undefined}
            aria-pressed={mode === m}
            onClick={() => change(m)}
          >
            {m}
          </button>
        ))}
      </div>
    </div>
  );
  return (
    <>
      <div className="viewBar">
        <button
          className="askOffice"
          title={"Ask " + manager}
          aria-label={"Ask " + manager}
          onClick={ask}
        >
          <MessageCircle size={18} />
          <span>Ask {manager}</span>
        </button>
      </div>
      {slot ? createPortal(tabs, slot) : tabs}
    </>
  );
}
