import { EmployeeChecklists } from "../extensions/EmployeeChecklists";
import {useConversation} from "../conversation/Conversation";
import {profileSections, type ProfileSection, visitInbox} from "../app/routes";
import { roleDisplayTitle } from "./roleLabels";
import { DepartmentBoard } from "./DepartmentBoard";
import { RefreshCw, PanelsTopLeft } from "lucide-react";
import { DepartmentFilter, projectDepartments } from "./DepartmentFilter";
import { Face } from "../office/Face";
import { visitWork } from "../projects/workLinks";
import { SkillDiscovery } from "../extensions/SkillDiscovery";
import { PersonalAccess } from "./HireAccess";
import { TeamFiles } from "./TeamFiles";
import { Departure } from "./Departure";
import { ReportSchedule } from "../reports/ReportSchedule";
import { api } from "../api";
import { useLayoutEffect, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  ArrowDownRight,
  List,
  LocateFixed,
  Search,
  GitFork,
  Plus,
  Minus,
  Scan,
  MessageCircle,
  Send,
  Undo2,
  X,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import type { Office } from "../contracts";
import type { Seat } from "../../server/team/organization";
import { Defaults } from "../execution/RunOptions";
import { skills, presets } from "./specialties";
import { findPersonaPreset, personaPresets } from "./personas";
import "./teamCanvas.css";
type View = ReturnType<OfficeService["view"]>;
type Props = {
  data: View;
  office: Office;
  send: (a?: object) => Promise<View | undefined>;
  busy: boolean;
  error: string;
  open: (n: number) => void;
  design: (hire?: boolean, imported?: Seat[], department?: string) => void;
  saved?: () => void;
};
const width = 254,
  height = 120,
  dx = 282,
  dy = 180;
export function layout(root: string, seats: Seat[], folded: Set<string>) {
  const nodes: { name: string; x: number; y: number }[] = [];
  let next = 0;
  function visit(name: string, depth: number): number {
    const children = folded.has(name)
      ? []
      : seats.filter((s) => s.lead === name);
    const xs = children.map((s) => visit(s.name, depth + 1));
    const x = xs.length ? (xs[0] + xs.at(-1)!) / 2 : next++ * dx + 28;
    nodes.push({ name, x, y: depth * dy + 36 });
    return x;
  }
  visit(root, 0);
  return {
    nodes: nodes.reverse(),
    w: Math.max(1, next) * dx + 30,
    h: Math.max(...nodes.map((n) => n.y)) + height + 42,
  };
}
export function TeamCanvas({
  data,
  office,
  open,
  design,
  busy,
  error,
  send,
  saved,
}: Props) {
  const { seats, people } = data;
  const [files, showFiles] = useState(false);
  const [adding, showAdd] = useState(false),
    [department, typeName] = useState("");
  const duplicate = data.departments.some(
    (n) => n.toLowerCase() === department.trim().toLowerCase(),
  );
  const [chosenDept, chooseDept] = useState("");
  const [projects, refresh] = useState(data.projects);
  const root = people.find((e) => e.role === "Manager")!;
  const [working, set] = useState<Seat[]>(),
    [selected, select] = useState(""),
    [zoom, scale] = useState(0),
    [folded, fold] = useState(new Set<string>()),
    [size, resize] = useState(900),
    [warn, alert] = useState(""),
    [target, over] = useState("");
  useEffect(() => {
    let live = true;
    const id = setInterval(async () => {
      if (
        document.hidden ||
        busy ||
        working ||
        selected ||
        !projects.some((p) =>
          ["Assigned", "Review", "Planning"].includes(p.state),
        )
      )
        return;
      try {
        const response = await api("/api/" + office + "/desk");
        if (response.ok && live) {
          const next: View = await response.json();
          if (live) refresh(next.projects);
        }
      } catch {
        if (live)
          alert("Activity could not refresh. Reload to check the latest work.");
      }
    }, 15000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [office, busy, working, selected, projects]);
  const area = useRef<HTMLDivElement>(null),
    dialog = useRef<HTMLDialogElement>(null),
    drag = useRef(""),
    pan = useRef<number[] | undefined>(undefined);
  const rows = working || seats;
  const changes = rows.filter(
    (s, i) => JSON.stringify(s) !== JSON.stringify(seats[i]),
  );
  const [mode, switchMode] = useState<"canvas" | "list" | "fit" | "units">(() => new Set([...data.departments, ...seats.map(s=>s.department)].filter(Boolean)).size >= 2 ? "units" : "canvas");
  const [query, search] = useState("");
  const [destination, focusCard] = useState("");
  const layoutKey = JSON.stringify([data.departments, rows.map(s => [s.name, s.department, s.lead])]);
  const [noticeState, setNoticeState] = useState<{
    office: Office;
    text: string;
    layoutKey: string;
  }>({ office, layoutKey, text: "" });
  const announcement = noticeState.office === office && noticeState.layoutKey === layoutKey ? noticeState.text : "";
  const announce = (text: string) => setNoticeState({ office, layoutKey, text });
  const input = useRef<HTMLInputElement>(null);
  const [filterState, filterTeam] = useState<{office:Office;groups:string[]}>({office,groups:[]});
  const [orderState, setOrderState] = useState<{office:Office;order:string[]}>({office,order:[]});
  const groups = [...new Set([...data.departments, ...rows.map(s=>s.department)])];
  const activeGroups = filterState.office === office ? filterState.groups.filter(d=>groups.includes(d)) : [];
  const filtered = activeGroups.length > 0;
  const orderedGroups = (() => {
    if (orderState.office !== office || !orderState.order.length) return groups;
    const present = new Set(groups);
    const kept = orderState.order.filter((d) => present.has(d));
    const keptSet = new Set(kept);
    return [...kept, ...groups.filter((d) => !keptSet.has(d))];
  })();
  function moveGroup(department: string, delta: -1 | 1) {
    if (filtered) return;
    const next = [...orderedGroups];
    const index = next.indexOf(department);
    const targetIndex = index + delta;
    if (index < 0 || targetIndex < 0 || targetIndex >= next.length) return;
    [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
    setOrderState({ office, order: next });
    const label = department || "No department";
    announce(
      "Moved " +
        label +
        " to position " +
        (targetIndex + 1) +
        " of " +
        next.length +
        ". View only until reload. Reporting lines unchanged.",
    );
  }
  const {chart, members} = projectDepartments(rows,activeGroups);
  function showGroups(next:string[]){
    filterTeam({office,groups:next});
    fold(new Set());
    scale(0);
    announce("");
    requestAnimationFrame(() => {
      const stage = area.current;
      if (!stage) return;
      const parent = stage.parentElement;
      const chief = stage.querySelector(".chief");
      stage.scrollTo({left: chief ? stage.scrollLeft + chief.getBoundingClientRect().left +
        chief.getBoundingClientRect().width/2 - stage.getBoundingClientRect().left - stage.clientWidth/2 : 0, top: 0});
      if(next.length && innerWidth < 800)
        parent?.querySelector(".rosterTools")?.scrollIntoView({block:"start"});
    });
  }
  const { nodes, w, h } = layout(
    root.name,
    chart,
    mode === "fit" ? new Set() : folded,
  );
  const limit = Math.min(1.12, (size - 4) / w, 526 / h);
  const overview = mode === "fit" && limit < 0.76;
  const flat = overview && chart.every((s) => s.lead === root.name);
  function locate(name: string) {
    const next = new Set(folded);
    const seen = new Set<string>();
    for (
      let n = rows.find((s) => s.name === name)?.lead;
      n && next.size && !seen.has(n);
      n = rows.find((s) => s.name === n)?.lead
    ) {
      seen.add(n);
      next.delete(n);
    }
    fold(next);
    scale(1);
    switchMode("canvas");
    search("");
    focusCard(name);
  }
  const matches = people
    .filter(e=>!filtered || members.some(m=>m.name===e.name))
    .map((e) => {
      const seat = rows.find((s) => s.name === e.name);
      const info = data.employeeSkills[e.id] ?? { packs: [], items: skills(e) };
      const role = roleDisplayTitle(e, {
        departmentLeads: data.departmentLeads,
        seats: rows,
      });
      const terms = [
        e.name,
        e.role,
        role,
        seat?.department,
        ...info.packs,
        ...info.items,
      ]
        .join(" ")
        .toLocaleLowerCase();
      return { e, seat, role, info, terms };
    })
    .filter((x) =>
      query
        .trim()
        .toLocaleLowerCase()
        .split(/\s+/)
        .every((word) => x.terms.includes(word)),
    );
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        event.key !== "/" ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        document.querySelector("dialog[open]") ||
        (event.target as Element)?.closest?.(
          "input,textarea,select,[contenteditable]",
        )
      )
        return;
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, []);
  useLayoutEffect(() => {
    if (!destination) return;
    const node = Array.from(
      area.current!.querySelectorAll<HTMLButtonElement>(".orgCard"),
    ).find((x) => x.dataset.name === destination);
    if (node) {
      node.focus({ preventScroll: true });
      node.scrollIntoView({
        block: "center",
        inline: "center",
        behavior: "instant",
      });
      announce("Located " + destination + " on the team canvas.");
    }
    focusCard("");
  }, [destination]);

  const factor =
    mode === "fit"
      ? limit
      : zoom || Math.max(0.76, Math.min(1.12, size / w, 526 / h));
  const byName = (name: string) => people.find((e) => e.name === name)!;
  const chat=useConversation();
  const personParam = new URLSearchParams(location.search);
  const requested = personParam.get("person");
  const section=profileSections.find(key=>key===personParam.get("section"));
  const validLink=personParam.size===(section?2:1);
  const linked = requested && validLink ? people.find(e=>e.id===requested) : undefined;
  const previousLink = useRef<string|null>(null);
  useEffect(()=>{
    if(requested!==null) select(linked?.name??"");
    else if(previousLink.current!==null) select("");
    previousLink.current=requested;
  },[requested,linked?.name]);
  function closeProfile(){
    select("");
    if(requested!==null){
      history.replaceState(null,"",location.pathname);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }
  }
  const person = selected ? byName(selected) : undefined;
  const row = rows.find((s) => s.name === selected);
  const active = projects.filter(
    (p) => !["Complete", "Canceled"].includes(p.state),
  );
  function status(e: View["people"][number]) {
    const jobs = active.filter(
      (p) =>
        (p.checkpointWaiting && p.watch?.lead === e.id) ||
        p.actor === e.id ||
        p.reads?.some((t) => t.employee === e.id && !t.result),
    );
    return e.availability.held
      ? "Paused"
      : jobs.some((p) =>
            p.reads?.some((t) => !t.result)
              ? p.reads.some(
                  (t, i) =>
                    t.employee === e.id &&
                    p.readStatus?.[i].state === "Running",
                )
              : p.running,
          )
        ? "Working"
        : jobs.some(
              (p) =>
                p.checkpointWaiting ||
                ["Needs input", "Ready"].includes(p.state),
            )
          ? "Owner review"
          : jobs.length
            ? data.budget.reason
              ? "Waiting"
              : "Queued"
            : "Available";
  }
  useEffect(() => {
    const el = area.current!;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth) resize(el.clientWidth);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (destination) return;
    const el = area.current!;
    const focused = el.querySelector<HTMLElement>(".orgCard:focus");
    if (focused) {
      const rect = focused.getBoundingClientRect(),
        frame = el.getBoundingClientRect();
      el.scrollBy(
        rect.left - frame.left + (rect.width - frame.width) / 2,
        rect.top - frame.top + (rect.height - frame.height) / 2,
      );
      return;
    }
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    if (mode === "fit" || mode==="units") el.scrollTop = 0;
  }, [size, factor, w, mode]);
  useEffect(() => {
    if (person) dialog.current?.showModal();
    else dialog.current?.close();
  }, [person?.id]);
  function focusProfileSection(key: ProfileSection) {
    const panel=dialog.current;
    if(!panel?.open)return;
    const targets:Record<ProfileSection,string>={
      skills:"details[data-profile=skills]",
      "find-skills":".discoverSkills",
      heartbeat:"details[data-profile=heartbeat]",
      settings:"details.runPick:not(.characterProfile)",
      access:".personalAccess h3",
      reports:".reportSchedule",
    };
    const target=panel.querySelector<HTMLElement>(targets[key]);
    if(!target)return;
    if(target instanceof HTMLDetailsElement)target.open=true;
    const field=(key==="find-skills" ? target.querySelector("input") : undefined)
      ?? target.querySelector("summary") ?? target;
    if(field===target)field.tabIndex=-1;
    field.focus({preventScroll:true});
    panel.scrollTop+=field.getBoundingClientRect().top-panel.getBoundingClientRect().top-(panel.querySelector<HTMLElement>(".linkedEmployee")?.offsetHeight??66)-20;
  }
  useEffect(()=>{
    if (section && linked && linked.id === person?.id) focusProfileSection(section);
  },[section,linked?.id,person?.id]);
  function allowed(name: string, lead: string) {
    for (let n = lead; n; n = rows.find((s) => s.name === n)?.lead || "")
      if (n === name) return false;
    return name !== root.name && !!byName(name) && !!byName(lead);
  }
  function move(name: string, lead: string, department?: string) {
    if (!allowed(name, lead)) {
      alert("Choose someone outside this reporting branch.");
      return;
    }
    alert("");
    set(
      rows.map((s) =>
        s.name === name
          ? { ...s, lead, department: department ?? s.department }
          : s,
      ),
    );
    fold(new Set());
  }
  function jump(n: number, id?: string) {
    if (n === 11) sessionStorage.setItem("chat-" + office, person!.id);
    if (n === 12 && id) {
      return visitWork(office, id);
    }
    if (n === 12 && !id) {
      sessionStorage.setItem("assign-" + office, "");
      sessionStorage.setItem(
        "assign-" + office + "-person",
        person!.role === "Manager" ? "" : person!.id,
      );
      sessionStorage.setItem("new-" + office, "yes");
    }
    open(n);
  }
  return (
    <div className="org">
      {requested!==null && !linked && <p className="notice" role="alert">This teammate is unavailable in this company. <button onClick={closeProfile}>Show team</button></p>}
      <div className="orgBar">
        <div>
          <h1>Team canvas</h1>
          <button aria-label="Reload" title="Reload team" disabled={busy||!!changes.length} onClick={()=>void send()}><RefreshCw size={15}/></button>
          <span>{people.length} people</span>
        </div>
        <div>
          <button
            aria-expanded={files && !changes.length}
            disabled={!!changes.length || busy}
            onClick={() => showFiles(!files)}
          >
            Team files
          </button>
          <button aria-expanded={adding} onClick={() => showAdd(!adding)}>
            <Plus size={16} />
            Add department
          </button>
          <button onClick={() => open(10)}>
            Office <ArrowUpRight size={15} />
          </button>
          <button
            className="hot"
            disabled={!!changes.length}
            onClick={() => design(true)}
          >
            <Plus size={16} />
            Add team member
          </button>
          <button disabled={!!changes.length} onClick={() => design()}>
            <Plus size={16} />
            Design team
          </button>
        </div>
      </div>
      {files && !changes.length && !busy && (
        <TeamFiles
          key={data.teamRevision}
          data={data}
          propose={(seats) => design(true, seats)}
        />
      )}
      {Object.keys(data.routines).length > 0 && (
        <details className="reportQueue">
          <summary>
            Assignment reports ·{" "}
            {Object.values(data.routines).reduce(
              (n, s) => n + s.history.filter((x) => !x.reviewed).length,
              0,
            )}{" "}
            awaiting review
            {Object.values(data.routines).some(
              (s) => s.status === "Review overdue",
            ) && " · Missed reports need attention"}
          </summary>
          {Object.values(data.routines).map((s) => {
            const employee = people.find((p) => p.id === s.person);
            return (
              <div key={s.person}>
                <button
                  disabled={!employee}
                  onClick={() => employee && select(employee.name)}
                >
                  {employee?.name ?? "Former employee"} · {s.status}
                </button>
                {!employee && s.status !== "Archived" && (
                  <p>
                    This employee has left. Future reports are blocked.{" "}
                    <button
                      disabled={busy}
                      onClick={() =>
                        send({
                          kind: "routine",
                          op: "archive",
                          person: s.person,
                          revision: s.revision,
                        })
                      }
                    >
                      Archive former employee schedule
                    </button>
                  </p>
                )}
                {s.history
                  .filter((x) => !x.reviewed)
                  .map((x) => (
                    <details key={x.id}>
                      <summary>{new Date(x.created).toLocaleString()}</summary>
                      <p>{x.report}</p>
                      <button
                        disabled={busy}
                        onClick={() =>
                          send({
                            kind: "routine",
                            op: "review",
                            person: s.person,
                            revision: s.revision,
                            receipt: x.id,
                          })
                        }
                      >
                        Mark reviewed
                      </button>
                    </details>
                  ))}
              </div>
            );
          })}
          <button disabled={busy} onClick={() => send()}>
            Refresh reports
          </button>
        </details>
      )}
      {adding && (
        <form
          className="departmentForm"
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              !busy &&
              !duplicate &&
              department.trim().length >= 2 &&
              (await send({ kind: "department", name: department.trim() }))
            ) {
              typeName("");
              showAdd(false);
            }
          }}
        >
          <label>
            Department name
            <input
              autoFocus
              value={department}
              onChange={(e) => typeName(e.target.value)}
              required
              minLength={2}
              maxLength={42}
              placeholder="e.g. Engineering"
            />
          </label>
          <button
            className="hot"
            disabled={busy || duplicate || department.trim().length < 2}
          >
            Create department
          </button>
          <span role="status">
            {duplicate
              ? "That department already exists."
              : "Select a person on the canvas to assign them to this department."}
          </span>
        </form>
      )}
      {data.departments.length > 0 && (
        <>
          <div className="departmentList" aria-label="Departments">
            {data.departments.map((d) => (
              <button
                key={d}
                disabled={!!changes.length}
                aria-pressed={d === chosenDept}
                onClick={() => chooseDept(d === chosenDept ? "" : d)}
              >
                {d} · {rows.filter((s) => s.department === d).length}
              </button>
            ))}
          </div>
          {chosenDept &&
            data.departments.includes(chosenDept) &&
            !changes.length && (
              <DepartmentEditor
                key={
                  chosenDept + "-" + data.departmentLeads[chosenDept]?.revision
                }
                name={chosenDept}
                data={data}
                send={send}
                busy={busy}
                select={select}
                close={() => chooseDept("")}
              />
            )}
        </>
      )}
      <div className="rosterTools">
        <label>
          <Search size={17} />
          <input
            type="search"
            aria-label="Find a teammate"
            placeholder="Name, role, department or skill"
            ref={input}
            value={query}
            onChange={(ev) => {
              announce("");
              search(ev.target.value);
              switchMode("list");
            }}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" && !ev.nativeEvent.isComposing) {
                const exact = matches.find(
                  (x) =>
                    x.e.name.toLocaleLowerCase() ===
                    query.trim().toLocaleLowerCase(),
                );
                if (exact || matches.length === 1) {
                  ev.preventDefault();
                  locate((exact ?? matches[0]).e.name);
                }
              }
              if (ev.key === "Escape") {
                ev.preventDefault();
                search("");
                switchMode("canvas");
              }
            }}
          />
        </label>
        <div>
          {!!groups.length && <DepartmentFilter key={office} groups={groups} selected={activeGroups} rows={rows} apply={showGroups}/>}
          <button
            aria-pressed={mode === "canvas"}
            onClick={() => {
              search("");
              announce("");
              switchMode("canvas");
            }}
          >
            <GitFork size={16} />
            Canvas
          </button>
          <button
            aria-pressed={mode === "units"}
            onClick={() => {
              search("");
              announce("");
              switchMode("units");
            }}
          >
            <PanelsTopLeft size={16}/> Departments
          </button>
          <button
            aria-pressed={mode === "list"}
            onClick={() => {
              announce("");
              switchMode("list");
            }}
          >
            <List size={16} />
            List
          </button>
          <button
            aria-pressed={mode === "fit"}
            onClick={() => {
              search("");
              announce("");
              switchMode("fit");
            }}
          >
            <Scan size={16} />
            Fit team
          </button>
        </div>
      </div>
      {filtered && <div className="filterScope">
        <div>
          <strong>{activeGroups.map(d=>d||"No department").join(" · ")}</strong>
          <span role="status">{members.length ? members.length+" "+(members.length===1?"member":"members")+
            (mode==="list"||mode==="units"?"":" · Supervisors outside the filter appear for context.") :
            "No members yet. Open a teammate’s profile to assign a department."}</span>
        </div>
        <button onClick={()=>{showGroups([]);search("");input.current?.focus();}}>Show everyone</button>
      </div>}
      <div className="rosterNotice" role="status">
        {mode === "units"
          ? announcement ||
            "Department membership · Each card shows the reporting line."
          : mode === "list"
          ? matches.length + " of " + (filtered?members.length:people.length) + " people"
          : mode === "fit"
            ? (filtered ? "Chart · " : "All ") +
              (filtered ? chart.length+1 : people.length) +
              " people · " +
              (flat
                ? "Select a portrait to locate a teammate."
                : overview
                  ? "Choose a name to zoom into the chart."
                  : filtered ? "Filtered reporting chart" : "Full reporting chart")
            : announcement}
      </div>
      {overview && !flat && (
        <div className="mapKey">
          <div>
            <span>Manager</span>
            <span>Lead</span>
            <span>Teammate</span>
            {changes.length > 0 && <span>Pending</span>}
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const name = String(
                new FormData(event.currentTarget).get("name"),
              );
              if (nodes.some((n) => n.name === name)) locate(name);
            }}
          >
            <select
              name="name"
              aria-label="Person on reporting map"
              required
              defaultValue=""
            >
              <option value="" disabled>
                Choose a person
              </option>
              {nodes.map((n) => (
                <option value={n.name} key={n.name}>
                  {n.name}
                </option>
              ))}
            </select>
            <button>
              <LocateFixed size={16} /> Locate
            </button>
          </form>
        </div>
      )}
      {mode === "list" && (
        <div className="rosterRows" role="list" aria-label="Team members">
          {matches.map(({ e, seat, role, info }) => (
            <div role="listitem" key={e.id}>
              <button
                className="rosterProfile"
                aria-label={"Open profile for " + e.name}
                onClick={() => select(e.name)}
              >
                <Face index={e.portrait} />
                <span>
                  <strong>{e.name}</strong>
                  <small>
                    {role} · {status(e)}
                  </small>
                </span>
              </button>
              <div>
                <strong>
                  {seat?.department ||
                    (seat ? "No department" : "Office leadership")}
                </strong>
                <small>Reports to {seat?.lead || "you"}</small>
                {changes.some((s) => s.name === e.name) && (
                  <b>Pending approval</b>
                )}
              </div>
              <div className="rosterSkills">
                {[...info.packs, ...info.items].join(" · ")}
              </div>
              <button
                aria-label={"Locate " + e.name + " on canvas"}
                onClick={() => locate(e.name)}
              >
                <LocateFixed size={16} /> Locate
              </button>
            </div>
          ))}
          {!matches.length && (!filtered || !!members.length) && (
            <p>
              No matching teammates.{" "}
              <button
                onClick={() => {
                  search("");
                  input.current?.focus();
                }}
              >
                Clear search
              </button>
            </p>
          )}
        </div>
      )}
      <div
        hidden={mode === "list"}
        className="orgStage"
        ref={area}
        onPointerDown={(e) => {
          if (
            mode !== "units" &&
            e.pointerType === "mouse" &&
            !(e.target as Element).closest("button")
          ) {
            pan.current = [
              e.clientX,
              e.clientY,
              e.currentTarget.scrollLeft,
              e.currentTarget.scrollTop,
            ];
            e.currentTarget.setPointerCapture(e.pointerId);
          }
        }}
        onPointerMove={(e) => {
          if (pan.current) {
            const [x, y, l, t] = pan.current;
            e.currentTarget.scrollTo(l + x - e.clientX, t + y - e.clientY);
          }
        }}
        onLostPointerCapture={() => (pan.current = undefined)}
      >
        {mode==="units" ? (
          <DepartmentBoard
            data={data}
            rows={rows}
            groups={filtered ? activeGroups : orderedGroups}
            status={status}
            inspect={select}
            hire={busy || changes.length ? undefined : department => design(true, undefined, department)}
            reorder={filtered ? undefined : moveGroup}
          />
        ) : flat ? (
          <div className="flatMap">
            <button
              aria-label={"Show " + root.name + " in chart"}
              onClick={() => locate(root.name)}
            >
              <Face index={root.portrait} />
              <span>
                {root.name}
                <small>{chart.length} direct reports shown</small>
              </span>
            </button>
            <div
              style={{
                gridTemplateColumns:
                  "repeat(" +
                  Math.min(
                    chart.length,
                    Math.max(6, Math.min(9, Math.floor((size - 12) / 137))),
                  ) +
                  ",minmax(0,1fr))",
              }}
            >
              {chart.map((s) => (
                <button
                  key={s.name}
                  title={s.name}
                  aria-label={"Show " + s.name + " in chart"}
                  data-changed={changes.includes(s)}
                  onClick={() => locate(s.name)}
                >
                  <Face index={byName(s.name).portrait} />
                  <i aria-hidden>
                    {s.name
                      .split(/\s+/)
                      .slice(0, 2)
                      .map((w) => (w.match(/^\d+$/) ? w : w[0]))
                      .join("")}
                  </i>
                  <span>{s.name}</span>
                </button>
              ))}
            </div>
          </div>
        ) : overview ? (
          <TeamMap nodes={nodes} rows={chart} size={size} changes={changes} />
        ) : (
          <div
            style={{
              width: w * factor,
              height: h * factor,
              margin: "auto",
              overflow: "clip",
            }}
          >
            <div
              className="orgPaper"
              style={{
                width: w,
                height: h,
                transform: "scale(" + factor + ")",
              }}
            >
              <svg width={w} height={h} aria-hidden>
                {nodes.map((n) => {
                  const parent = nodes.find(
                    (x) => x.name === rows.find((s) => s.name === n.name)?.lead,
                  );
                  if (!parent) return null;
                  const x = parent.x + width / 2,
                    y = parent.y + height,
                    end = n.x + width / 2;
                  return (
                    <path
                      key={n.name}
                      stroke={
                        changes.some((s) => s.name === n.name)
                          ? "#c63f07"
                          : "#9e8976"
                      }
                      strokeWidth="2"
                      fill="none"
                      d={`M${x},${y} V${y + 33} H${end} V${n.y}`}
                    />
                  );
                })}
              </svg>
              {nodes.map((n) => {
                const e = byName(n.name),
                  manager = e === root,
                  count = chart.filter((s) => s.lead === e.name).length;
                const dept = rows.find((s) => s.name === n.name)?.department;
                const state = status(e);
                return (
                  <div
                    className={
                      "orgNode " +
                      (manager ? "chief " : "") +
                      (target === e.name ? "target " : "") +
                      (changes.some((s) => s.name === n.name) ? "changed" : "")
                    }
                    style={{ left: n.x, top: n.y, width, height }}
                    key={n.name}
                  >
                    <button
                      className="orgCard"
                      data-name={n.name}
                      aria-label={[
                        "Inspect",
                        manager ? "Reports to you" : filtered && !activeGroups.includes(dept ?? "") ? "Supervisor · "+(dept || "Team") : dept || "Team",
                        e.name,
                        roleDisplayTitle(e, {
                          department: dept,
                          departmentLeads: data.departmentLeads,
                          seats: rows,
                        }),
                        state,
                      ].join(" ")}
                      onClick={() => select(e.name)}
                      draggable={!manager}
                      onDragStart={(ev) => {
                        drag.current = e.name;
                        ev.dataTransfer.setData("text/plain", e.name);
                      }}
                      onDragEnd={() => {
                        drag.current = "";
                        over("");
                      }}
                      onDragOver={(ev) => {
                        if (drag.current) {
                          ev.preventDefault();
                          over(e.name);
                        }
                      }}
                      onDrop={(ev) => {
                        ev.preventDefault();
                        if (drag.current) move(drag.current, e.name);
                        over("");
                      }}
                    >
                      <span className="orgLabel">
                        {manager ? "Reports to you" : filtered && !activeGroups.includes(dept ?? "") ? "Supervisor · "+(dept || "Team") : dept || "Team"}
                      </span>{" "}
                      <span className="orgWho">
                        <Face index={e.portrait} />
                        <span>
                          <b>{e.name}</b>{" "}
                          <em>
                            {roleDisplayTitle(e, {
                              department: dept,
                              departmentLeads: data.departmentLeads,
                              seats: rows,
                            })}
                          </em>
                        </span>
                      </span>{" "}
                      <span className="orgState">
                        <i
                          data-status={state}
                          data-active={state === "Working"}
                        />
                        {state}
                        <ArrowUpRight size={15} />
                      </span>
                    </button>
                    {!!count && mode !== "fit" && (
                      <button
                        className="orgFold"
                        aria-label={
                          (folded.has(e.name) ? "Expand " : "Collapse ") +
                          e.name +
                          " · " +
                          count
                        }
                        onClick={() => {
                          const next = new Set(folded);
                          if (next.has(e.name)) next.delete(e.name);
                          else next.add(e.name);
                          fold(next);
                        }}
                      >
                        {count}
                        {folded.has(e.name) ? (
                          <ChevronRight size={13} />
                        ) : (
                          <ChevronDown size={13} />
                        )}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
      {mode !== "list" && mode!=="units" && !overview && (
        <div className="orgBar footbar">
          <span>
            Select someone and choose Move to, or drag them to a new supervisor.
          </span>
          <div>
            <button
              aria-label="Zoom out"
              onClick={() => {
                switchMode("canvas");
                scale(Math.max(0.4, factor - 0.15));
              }}
            >
              <Minus size={15} />
            </button>
            <b>{Math.round(factor * 100)}%</b>
            <button
              aria-label="Zoom in"
              onClick={() => {
                switchMode("canvas");
                scale(Math.min(1.7, factor + 0.15));
              }}
            >
              <Plus size={15} />
            </button>
            <button
              aria-label="Center canvas"
              onClick={() => {
                switchMode("canvas");
                scale(0);
                area.current!.scrollTo(
                  (area.current!.scrollWidth - size) / 2,
                  0,
                );
              }}
            >
              <Scan size={16} />
            </button>
          </div>
        </div>
      )}
      {(warn || error) && <p role="alert">{warn || error}</p>}
      {!!changes.length && (
        <div className="orgReview">
          <strong>Review changes</strong>
          {changes.map((s) => (
            <p key={s.name}>
              {s.name} → {s.lead} · {s.department || "No department"}
            </p>
          ))}
          <small>
            Direct reports stay with their lead. Changes affect future reviews.
          </small>
          <button onClick={() => set(undefined)}>
            <Undo2 size={16} />
            Discard changes
          </button>
          <button
            className="hot"
            disabled={busy}
            onClick={async () => {
              if (
                await send({
                  kind: "structure",
                  seats: rows,
                  base: seats,
                  teamRevision: data.teamRevision,
                })
              ) {
                set(undefined);
                saved?.();
              }
            }}
          >
            Approve reporting changes
          </button>
        </div>
      )}
      <dialog
        className="orgInspector"
        aria-label={person?person.name+" profile":undefined}
        ref={dialog}
        onCancel={(event) => {
          event.preventDefault();
          closeProfile();
        }}
      >
        {person && (
          <>
            {section && linked?.id===person.id && <div className="linkedEmployee">
              <Face index={person.portrait}/><div><strong>{person.name}</strong>
              {chat.drafts[person.id] && <button className="resumeMessage" title="Reloading clears unsent messages" onClick={()=>visitInbox(office,person.id)}>Return to unsent message</button>}</div>
              <button aria-label="Close profile" onClick={closeProfile}><X size={18}/></button>
            </div>}
            <button hidden={!!section && linked?.id===person.id}
              className="orgClose"
              aria-label="Close profile"
              onClick={() => closeProfile()}
            >
              <X size={18} />
            </button>
            <Face index={person.portrait} />
            <h2>{person.name}</h2>
            {person.profile.pronouns && <small>{person.profile.pronouns}</small>}
            <p>
              {person.specialty || person.role} · {row?.department || "Team"}
            </p>
            {person.profile.personaName && (
              <div className="personaBadge">
                Persona · {person.profile.personaName}
              </div>
            )}
            {person.availability.held && (
              <p role="status">
                Paused · Assignments stay here. Resume to allow queued work and
                scheduled checks. Interrupted tasks may need your input in Work.
              </p>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="orgActions employeeControls">
              <button
                disabled={busy}
                onClick={() => {
                  const held = !person.availability.held;
                  if (
                    !window.confirm(
                      held
                        ? "Pause " +
                            person.name +
                            "? Running AI replies will be discarded. Queued work, reports and check-ins will wait. Other employees may continue."
                        : "Resume " +
                            person.name +
                            "? Queued work and scheduled checks can run immediately within your limits.",
                    )
                  )
                    return;
                  void send({
                    kind: "employeeHold",
                    employee: person.id,
                    held,
                    revision: person.availability.revision,
                    confirm: true,
                  });
                }}
              >
                {person.availability.held
                  ? "Resume employee"
                  : "Pause employee"}
              </button>
              {row && <button type="button" onClick={()=>{
                const lead = dialog.current?.querySelector<HTMLSelectElement>('select[name="lead"]');
                lead?.focus({preventScroll:true});
                lead?.closest("form")?.scrollIntoView({block:"center"});
              }}><ArrowDownRight size={16}/> Move to</button>}
              <button onClick={() => jump(11)}>
                <MessageCircle size={16} />
                Message
              </button>
              {person.role === "Researcher" && (
                <button
                  type="button"
                  onClick={() => focusProfileSection("find-skills")}
                >
                  <Search size={16} />
                  Find skills
                </button>
              )}
              {person.role !== "Reviewer" && (
                <button
                  className="hot"
                  disabled={person.availability.held}
                  onClick={() => jump(12)}
                >
                  <Send size={16} />
                  Assign work
                </button>
              )}
            </div>
            <h3>Current work</h3>
            {active
              .filter(
                (p) =>
                  (p.checkpointWaiting && p.watch?.lead === person.id) ||
                  p.actor === person.id ||
                  p.manager === person.id ||
                  p.reads?.some((t) => t.employee === person.id),
              )
              .map((p) => (
                <button key={p.id} onClick={() => jump(12, p.id)}>
                  {p.checkpointWaiting ? "Review checkpoint" : p.state} ·{" "}
                  {p.goal.slice(0, 64)} <ArrowUpRight size={15} />
                </button>
              ))}
            {!active.some(
              (p) =>
                (p.checkpointWaiting && p.watch?.lead === person.id) ||
                p.actor === person.id ||
                p.manager === person.id ||
                p.reads?.some((t) => t.employee === person.id),
            ) && <p>No open projects.</p>}
            {person.deliverable && (
              <>
                <h3>Expected deliverable</h3>
                <p>{person.deliverable}</p>
              </>
            )}
            <h3>Skills</h3>
            {data.employeeSkills[person.id] ? (
              <SkillPicker
                key={person.id + "-" + data.employeeSkills[person.id].revision}
                person={person}
                selection={data.employeeSkills[person.id]}
                suggestions={data.suggestedSkills[person.id]}
                send={send}
                busy={busy}
              />
            ) : (
              <p role="status">Reload Team to check assigned skills.</p>
            )}
            {person.role === "Researcher" && (
              <SkillDiscovery
                key={"discover-" + office + "-" + person.id}
                person={person}
                office={office}
                {...data.discovery}
                review={(entry) => {
                  sessionStorage.setItem(
                    "extension-person-" + office,
                    person.id,
                  );
                  sessionStorage.setItem(
                    "extension-source-" + office,
                    JSON.stringify(entry),
                  );
                  open(5);
                }}
              />
            )}
            {person.role === "Researcher" && (
              <EmployeeChecklists key={office+":"+person.id} office={office}
                person={person} disabled={busy || !!changes.length} refresh={() => send()} />
            )}
            <PersonalAccess
              access={data.access}
              person={person.id}
              busy={busy}
              dismiss={(r) =>
                void send({
                  kind: "dismissRequest",
                  person: person.id,
                  id: r.id,
                  revision: r.revision,
                })
              }
            />
            <button
              onClick={() => {
                sessionStorage.removeItem("extension-source-" + office);
                if (person.role === "Researcher")
                  sessionStorage.setItem(
                    "extension-person-" + office,
                    person.id,
                  );
                else sessionStorage.removeItem("extension-person-" + office);
                open(5);
              }}
            >
              Manage in Extensions <ArrowUpRight size={14} />
            </button>
            <ReportSchedule
              key={person.id + "-reports"}
              person={person.id}
              entry={data.routines[person.id]}
              send={send}
              busy={busy}
            />
            <Heartbeat
              key={
                person.id +
                "-check-" +
                (data.heartbeats[person.id]?.revision ?? 0)
              }
              person={person.id}
              manager={root}
              current={data.heartbeats[person.id]}
              send={send}
              busy={busy}
            />
            <CharacterProfile
              key={"profile" + person.id}
              office={office}
              person={person}
              send={send}
              busy={busy}
            />
            <Defaults
              key={person.id}
              data={data}
              person={person}
              save={send}
              busy={busy}
            />
            {row && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  move(
                    selected,
                    String(f.get("lead")),
                    String(f.get("dept")).trim(),
                  );
                  closeProfile();
                }}
              >
                <h3>Move {person.name}</h3>
                <p>Choose a supervisor and department separately. Changes need your approval.</p>
                <label>
                  Reports to
                  <select
                    aria-label="Reports to"
                    name="lead"
                    defaultValue={row.lead}
                  >
                    {people
                      .filter((p) => allowed(selected, p.name))
                      .map((e) => (
                        <option key={e.id}>{e.name}</option>
                      ))}
                  </select>
                </label>
                <label>
                  Department
                  <input
                    name="dept"
                    placeholder="Choose or type a department"
                    list="departments"
                    maxLength={42}
                    defaultValue={row.department}
                  />
                </label>
                <datalist id="departments">
                  {Array.from(
                    new Set([
                      ...data.departments,
                      ...rows.map((s) => s.department).filter(Boolean),
                    ]),
                  ).map((d) => (
                    <option key={d}>{d}</option>
                  ))}
                </datalist>
                <button type="submit">
                  <ArrowDownRight size={16} />
                  Preview changes
                </button>
              </form>
            )}
            {row && (
              <Departure
                key={"depart-" + person.id}
                office={office}
                id={person.id}
                disabled={busy || !!working}
                done={() => {
                  closeProfile();
                  saved?.();
                  void send();
                }}
              />
            )}
          </>
        )}
      </dialog>
    </div>
  );
}

function CharacterProfile({
  office,
  person,
  send,
  busy,
}: {
  office: Office;
  person: View["people"][number];
  send: Props["send"];
  busy: boolean;
}) {
  const {
    remit,
    voice,
    pronouns,
    personaId,
    mission,
    rules,
    metrics,
    recommendedPersonaId,
    base,
    version,
  } = person.profile;
  const current = {
    remit,
    voice,
    pronouns,
    personaId,
    mission,
    rules,
    metrics,
    version,
  };
  const [changes, setChanges] = useState<typeof current>();
  const [saved, mark] = useState<number>();
  const [presetPick, setPresetPick] = useState(
    personaId || recommendedPersonaId || personaPresets[0].id,
  );
  const [importUrl, setImportUrl] = useState("");
  const [importing, setImporting] = useState(false);
  const [importStatus, setImportStatus] = useState("");
  const [importError, setImportError] = useState("");
  const draft = changes ?? current;
  const conflict = draft.version !== version;
  function edit(next: typeof current) {
    mark(undefined);
    setChanges(
      next.version === version &&
        next.pronouns === pronouns &&
        next.personaId === personaId &&
        next.remit === remit &&
        next.mission === mission &&
        next.rules === rules &&
        next.metrics === metrics &&
        next.voice === voice
        ? undefined
        : next,
    );
  }
  async function handleImport() {
    const trimmed = importUrl.trim();
    if (!trimmed || importing || busy) return;
    setImporting(true);
    setImportError("");
    setImportStatus("");
    try {
      const res = await api("/api/" + office + "/desk", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "importPersona", url: trimmed }),
      });
      if (!res.ok) {
        const msg = await res.text();
        throw Error(msg || "Could not import persona.");
      }
      const { imported } = (await res.json()) as {
        imported: {
          personaId: string;
          source: string;
          name: string;
          remit: string;
          mission: string;
          rules: string;
          metrics: string;
          voice: string;
        };
      };
      edit({
        ...draft,
        personaId: imported.personaId,
        remit: imported.remit,
        mission: imported.mission,
        rules: imported.rules,
        metrics: imported.metrics,
        voice: imported.voice,
      });
      setImportStatus(
        "Loaded " +
          imported.name +
          " (" +
          imported.source +
          "). Review below and click Save profile.",
      );
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : "Could not import persona.",
      );
    } finally {
      setImporting(false);
    }
  }
  const activePreset = findPersonaPreset(presetPick);
  return (
    <details className="runPick characterProfile">
      <summary>Responsibilities & personality</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || conflict || !changes) return;
          const result = await send({
            kind: "profile",
            profile: { ...draft, person: person.id },
          });
          if (!result) {
            // Refresh the server revision while preserving unsaved edits.
            await send();
            return;
          }
          const updated = result.people.find(
            (p) => p.id === person.id,
          )?.profile;
          if (updated) {
            setChanges(undefined);
            setImportStatus("");
            mark(updated.version);
          }
        }}
      >
        <div className="personaTools">
          <label>
            Persona preset
            <div className="personaRow">
              <select
                aria-label="Persona preset"
                disabled={busy || importing}
                value={presetPick}
                onChange={(e) => setPresetPick(e.target.value)}
              >
                {personaPresets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.category})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busy || importing || !activePreset}
                onClick={() => {
                  if (!activePreset) return;
                  setImportError("");
                  setImportStatus(
                    "Applied " +
                      activePreset.name +
                      " preset. Review below and click Save profile.",
                  );
                  edit({
                    ...draft,
                    personaId: activePreset.id,
                    remit: activePreset.remit,
                    mission: activePreset.mission,
                    rules: activePreset.rules,
                    metrics: activePreset.metrics,
                    voice: activePreset.voice,
                  });
                }}
              >
                Apply preset
              </button>
            </div>
          </label>
          {activePreset && <small>{activePreset.summary}</small>}
          <label>
            Import persona from GitHub (.md)
            <div className="personaRow">
              <input
                type="url"
                disabled={busy || importing}
                placeholder="https://github.com/owner/repo/blob/main/agents/personas/growth-marketer.md"
                value={importUrl}
                onChange={(e) => setImportUrl(e.target.value)}
              />
              <button
                type="button"
                disabled={busy || importing || !importUrl.trim()}
                onClick={() => void handleImport()}
              >
                {importing ? "Importing…" : "Import"}
              </button>
            </div>
          </label>
          {importStatus && <small role="status">{importStatus}</small>}
          {importError && <p role="alert">{importError}</p>}
        </div>
        <label>
          Pronouns (optional)
          <input
            disabled={busy}
            value={draft.pronouns}
            maxLength={48}
            onChange={(e) => edit({ ...draft, pronouns: e.target.value })}
          />
        </label>
        <label>
          What {person.name} is responsible for
          <textarea
            disabled={busy}
            required
            minLength={2}
            maxLength={360}
            rows={4}
            value={draft.remit}
            onChange={(e) => edit({ ...draft, remit: e.target.value })}
          />
        </label>
        <label>
          Core mission (optional)
          <textarea
            disabled={busy}
            maxLength={420}
            rows={3}
            placeholder="What this employee optimizes for in priority order"
            value={draft.mission}
            onChange={(e) => edit({ ...draft, mission: e.target.value })}
          />
        </label>
        <label>
          Critical rules & guardrails (optional)
          <textarea
            disabled={busy}
            maxLength={480}
            rows={3}
            placeholder="Hard standards, verification rules, or anti-patterns this employee refuses"
            value={draft.rules}
            onChange={(e) => edit({ ...draft, rules: e.target.value })}
          />
        </label>
        <label>
          Success metrics (optional)
          <textarea
            disabled={busy}
            maxLength={280}
            rows={2}
            placeholder="Measurable outcomes that define good work"
            value={draft.metrics}
            onChange={(e) => edit({ ...draft, metrics: e.target.value })}
          />
        </label>
        <label>
          How {person.name} communicates
          <textarea
            disabled={busy}
            required
            minLength={2}
            maxLength={180}
            rows={3}
            value={draft.voice}
            onChange={(e) => edit({ ...draft, voice: e.target.value })}
          />
        </label>
        <small>
          Applied to chat replies, delegated work, and reviews. Permissions and
          reporting lines stay the same.
        </small>
        {conflict && (
          <div role="alert">
            <p>
              This profile changed elsewhere. Your edits are still shown above.
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setChanges(undefined);
                mark(undefined);
              }}
            >
              Discard edits and load latest profile
            </button>
          </div>
        )}
        <div className="orgActions">
          <button className="hot" disabled={busy || conflict || !changes}>
            Save profile
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              const suggested = findPersonaPreset(recommendedPersonaId);
              edit({
                ...base,
                personaId: suggested?.id ?? "",
                mission: suggested?.mission ?? "",
                rules: suggested?.rules ?? "",
                metrics: suggested?.metrics ?? "",
                pronouns: draft.pronouns,
                version: draft.version,
              });
            }}
          >
            Use role defaults
          </button>
        </div>
        {saved === version && !changes && (
          <small role="status">Profile saved for {person.name}.</small>
        )}
      </form>
    </details>
  );
}

function SkillPicker({
  suggestions = [],
  person,
  selection,
  send,
  busy,
}: {
  person: View["people"][number];
  selection: View["employeeSkills"][string];
  suggestions?: string[];
  send: Props["send"];
  busy: boolean;
}) {
  const [chosen, set] = useState(selection.packs);
  const [filter, search] = useState("");
  return (
    <>
      <p>{selection.items.join(" · ")}</p>
      {suggestions.length > 0 && (
        <p style={{overflowWrap:"anywhere"}}>
          Requested by the template · {suggestions.join(", ")}. These suggestions are inactive.
          Choose any matching sets below and save, or save without changes to dismiss.
        </p>
      )}
      <details className="skillChoice" data-profile="skills">
        <summary>Choose additional skills</summary>
        <p>
          Choose up to three sets. They guide future replies and assignments.
          They give no access to tools or files.
        </p>
        <input
          type="search"
          aria-label="Filter built-in skills"
          value={filter}
          onChange={(e) => search(e.target.value)}
          placeholder="Find a skill or task"
        />
        <small>
          {chosen.length} of 3 selected
          {chosen.length ? " · " + chosen.join(", ") : ""}
        </small>
        {Object.entries(presets)
          .filter(
            ([name, list]) =>
              list !== skills(person) &&
              [name, ...list]
                .join(" ")
                .toLowerCase()
                .includes(filter.trim().toLowerCase()),
          )
          .map(([name, list]) => (
            <label key={name}>
              <input
                type="checkbox"
                aria-label={name}
                checked={chosen.includes(name)}
                disabled={
                  busy || (!chosen.includes(name) && chosen.length >= 3)
                }
                onChange={(e) =>
                  set(
                    e.target.checked
                      ? [...chosen, name]
                      : chosen.filter((n) => n !== name),
                  )
                }
              />
              <span>
                <strong>{name}</strong>
                <small>{list.join(" · ")}</small>
              </span>
            </label>
          ))}
        <button
          className="hot"
          disabled={
            busy || (!suggestions.length && JSON.stringify(chosen) === JSON.stringify(selection.packs))
          }
          onClick={() =>
            send({
              kind: "skills",
              person: person.id,
              revision: selection.revision,
              packs: chosen,
            })
          }
        >
          Save skills
        </button>
      </details>
    </>
  );
}
export function Heartbeat({
  expanded,
  manager,
  person,
  current,
  busy,
  send,
}: {
  manager?: View["people"][number];
  person: string;
  expanded?: boolean;
  current?: View["heartbeats"][string];
  busy: boolean;
  send: Props["send"];
}) {
  const [choice, set] = useState(current?.delegation ? "manager" : String(current?.minutes || current?.proposed || 0));
  const delegated = choice === "manager";
  const minutes = delegated ? 60 : Number(choice);
  const available = manager && manager.id!==person && !manager.availability.held;
  const same = delegated ? !!current?.delegation : !current?.delegation && minutes === (current?.minutes || 0);
  return (
    <details className="skillChoice" data-profile="heartbeat" open={expanded}>
      <summary>
        Heartbeat ·{" "}
        {current?.delegation ? "Manager rule · "+(current.minutes===60?"Hourly":"Every 4 hours") : current?.proposed ? "Off · Suggested every "+current.proposed+" minutes" : current?.minutes
          ? "Every " + current.minutes + " minutes"
          : current?.review
            ? "Off · Review overdue check"
            : "Off"}
      </summary>
      {current?.review ? (
        <div role="status" className="heartbeatReview">
          <strong>Heartbeat off for review</strong>
          <p>The check was at least 24 hours late. Missed checks will not run again.</p>
          {current.review.due !== null ? (
            <p>{current.review.missed} missed checks · Every {current.review.minutes} min<br/>
              First due <time dateTime={new Date(current.review.due).toISOString()}>{new Date(current.review.due).toLocaleString()}</time>
            </p>
          ) : <p>The earlier record has no due time or missed count.</p>}
          <p>Keep it off, or choose an interval to restart from now. Neither choice uses AI.</p>
        </div>
      ) : (
        <p>
          {minutes === 0 ? "On demand. Direct assignments and approved events still work with this timer off. " : ""}
          {minutes===5 ? "Check team questions and pending reviews. Retry eligible interrupted drafts and reviews within their existing budgets. Idle checks use no AI. Pauses and owner decisions stay in place." : "Count open assignments and requests for input while the local host runs. No AI calls or messages."} Checks 24 hours late stop for review.
        </p>
      )}
      {current?.lastDecision && (
        <p role="status">Last review · {new Date(current.lastDecision.at).toLocaleString()} · {current.lastDecision.minutes ? "Restarted every "+current.lastDecision.minutes+" min" : "Kept off"}
          {current.lastDecision.missed !== null && " · "+current.lastDecision.missed+" skipped"}
        </p>
      )}
      {current?.proposed && <p>Imported suggestion only. Save to start the timer, or select Off and save to discard it.</p>}
      {current?.checked && !current.review && current.checked > (current.lastDecision?.at ?? 0) ? (
        <p>
          Last check {new Date(current.checked).toLocaleString()} ·{" "}
          {current.report}
        </p>
      ) : null}
      <label>
        Check assignments
        <select disabled={busy} value={choice} onChange={(e) => set(e.target.value)}>
          {[0, ...(manager?.id===person?[5]:[]),15,60,240].map((m) => (
            <option key={m} value={m}>
              {m ? "Every " + m + " minutes" : "Off · On demand only"}
            </option>
          ))}
          {(available || current?.delegation) && <option disabled={!available} value="manager">Manager rule · 1 or 4 hours</option>}
        </select>
      </label>
      {delegated && <div className="heartbeatPolicy">
        <strong>{manager?.name ?? "Manager"} · Local rule</strong>
        <p>Check hourly with open work, every four hours when idle. Each check sets the next interval. No messages, model runs or access changes.</p>
        {current?.delegation?.changed!=null && <small>Last change · {new Date(current.delegation.changed).toLocaleString()} · {current.minutes===60?"Now hourly":"Now every 4 hours"}</small>}
        {current?.delegation?.paused && <p role="status">Manager paused. Checks wait until resume.</p>}
        <small>Save a fixed interval or Off to take back control.</small>
      </div>}
      {current?.delegation && !delegated && <p>Saving will end the manager rule.</p>}
      {minutes > 0 && (
        <p>
          {same && current
            ? "Next due " + new Date(current.due).toLocaleString()
            : "First check " + minutes + " minutes after saving."}
        </p>
      )}
      <button
        className="hot"
        disabled={busy || (delegated && !available) || (!current?.review && !current?.proposed && same)}
        onClick={() =>
          send({
            kind: "heartbeat",
            delegate: delegated ? {manager:manager?.id,confirm:true} : undefined,
            decision: current?.review ? (minutes ? "restart" : "keep-off") : undefined,
            person,
            minutes,
            revision: current?.revision ?? 0,
          })
        }
      >
        {delegated ? same ? "Manager rule saved" : "Allow manager rule" : current?.review ? minutes ? "Restart heartbeat" : "Keep heartbeat off" : "Save heartbeat"}
      </button>
    </details>
  );
}
function DepartmentEditor({
  name,
  data,
  busy,
  send,
  select,
  close,
}: {
  name: string;
  data: View;
  busy: boolean;
  send: Props["send"];
  select: (n: string) => void;
  close: () => void;
}) {
  const current = data.departmentLeads[name];
  const [value, setValue] = useState(current?.person ?? "");
  const members = data.people.filter((p) =>
    data.seats.some((s) => s.department === name && s.name === p.name),
  );
  return (
    <section className="departmentEditor">
      <div>
        <h3>{name}</h3>
        <button onClick={close} aria-label="Close department">
          <X size={16} />
        </button>
      </div>
      {members.length ? (
        <>
          <div>
            {members.map((p) => (
              <button key={p.id} onClick={() => select(p.name)}>
                {p.name}
                {p.id === current?.person ? " · Lead" : ""}
              </button>
            ))}
          </div>
          <label>
            Department lead
            <select
              aria-label="Department lead"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            >
              <option value="">No default lead</option>
              {members.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <p>
            Suggested supervisor for new hires. Current reporting lines and
            access stay the same.
          </p>
          <button
            className="hot"
            disabled={busy || value === (current?.person ?? "")}
            onClick={() =>
              send({
                kind: "departmentLead",
                department: name,
                person: value,
                revision: current?.revision ?? 0,
              })
            }
          >
            Save lead
          </button>
        </>
      ) : (
        <p>
          Select a person on the canvas and choose {name} in their Department
          field. Once they join, you can choose a lead here.
        </p>
      )}
    </section>
  );
}

function TeamMap({
  nodes,
  rows,
  size,
  changes,
}: {
  nodes: ReturnType<typeof layout>["nodes"];
  rows: Seat[];
  size: number;
  changes: Seat[];
}) {
  const min = Math.min(...nodes.map((n) => n.x)),
    max = Math.max(...nodes.map((n) => n.x));
  const levels = Math.max(...nodes.map((n) => (n.y - 36) / dy));
  const wide = Math.max(220, size - 4);
  const tall = Math.min(524, Math.max(300, levels * 86 + 68));
  const x = (v: number) =>
    max === min ? wide / 2 : 28 + ((wide - 56) * (v - min)) / (max - min);
  const y = (v: number) =>
    levels ? 32 + ((tall - 64) * (v - 36)) / (levels * dy) : tall / 2;
  const r = Math.max(
    2,
    Math.min(
      18,
      levels ? ((tall - 64) / levels) * 0.35 : 18,
      max === min ? 18 : (((wide - 56) * dx) / (max - min)) * 0.35,
    ),
  );
  const people = nodes.map((n) => {
    const reports = rows.filter((s) => s.lead === n.name);
    const lead = rows.find((s) => s.name === n.name)?.lead;
    const changed = changes.some((s) => s.name === n.name);
    return { ...n, x: x(n.x), y: y(n.y), reports, lead, changed };
  });
  return (
    <svg
      className="teamMap"
      role="img"
      aria-label={
        "Reporting overview for " +
        nodes.length +
        " people. Use List to read names and reporting lines."
      }
      viewBox={"0 0 " + wide + " " + tall}
      width={wide}
      height={tall}
    >
      {people.map((n) => {
        const parent = people.find((p) => p.name === n.lead);
        if (!parent) return null;
        const middle = (parent.y + n.y) / 2;
        return (
          <path
            key={n.name}
            d={`M${parent.x} ${parent.y} C${parent.x} ${middle} ${n.x} ${middle} ${n.x} ${n.y}`}
            fill="none"
            stroke={n.changed ? "#b63f04" : "#af9881"}
            strokeWidth={r < 5 ? 1 : 1.7}
          />
        );
      })}
      {people.map((n) => (
        <g key={n.name}>
          <title>
            {n.name} · Reports to {n.lead || "you"}
          </title>
          <circle
            cx={n.x}
            cy={n.y}
            r={r}
            fill={
              n.changed
                ? "#c14005"
                : n.lead
                  ? n.reports.length
                    ? "#2f6957"
                    : "#d69762"
                  : "#32261d"
            }
          />
          {r >= 12 && (
            <text
              x={n.x}
              y={n.y}
              textAnchor="middle"
              dy=".34em"
              fontSize="12"
              fontWeight="600"
              fill={n.reports.length || n.changed ? "white" : "#241c16"}
            >
              {n.name
                .split(/\s+/)
                .slice(0, 2)
                .map((w) => w[0])
                .join("")}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}
