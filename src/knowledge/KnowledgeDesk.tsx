import {LessonOutcomes} from "./LessonOutcomes";
import {CorrectNote} from "./CorrectNote";
import {usePanelWidths} from "../app/PanelWidths";
import {NoteFormat, SavedNote} from "./NoteFormat";
import {ScoreCard} from "../conversation/AnswerComparison";
import {LessonRecovery} from "./LessonRecovery";
import {LessonExample} from "./LessonExample";
import {LessonReview} from "./LessonReview";
import { KnowledgeTabs, RelationshipMap } from "./KnowledgeViews";
import { useState, useRef, useEffect } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Folder,
  Plus,
  Search,
  FileText,
  FileCode2,
  CircleAlert,
  Network,
  List,
  Lock,
  Calendar,
  Users,
  ChevronRight,
  Link2,
  Briefcase,
  NotebookPen,
} from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import type { Office } from "../contracts";
import { workspacePath } from "../app/routes";
import { Face } from "../office/Face";
import { TaskLink } from "../projects/TaskLinks";
import "./knowledge.css";
type Desk = ReturnType<OfficeService["view"]>;
type GraphRelation = {
  tasks: { id: string; label: string }[];
  artifacts: { path: string; status: string; symbols: string[] }[];
  defects: { id: string; message: string; status: string }[];
  relatedNotes: { id: string; label: string }[];
};
type GraphStats = {
  engine: "graphify" | "static" | string;
  nodes: number;
  edges: number;
  openDefects: number;
  indexedArtifacts: number;
};
type Props = {
  data: Desk;
  office: Office;
  busy: boolean;
  error: string;
  send: (action: object) => Promise<Desk | undefined>;
};
const date = (n: number) =>
  new Date(n).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
const short = (s: string) => (s.length > 52 ? s.slice(0, 51) + "…" : s);
const shelves = [
  "All records",
  "Proposed",
  "Deferred",
  "Lessons",
  "Personal",
  "Employees",
  "Departments",
  "Projects",
  "Preferences",
  "Withdrawn",
];
const categories: Record<string, string> = {
  person: "Employees",
  department: "Departments",
  project: "Projects",
  owner: "Personal",
  preference: "Preferences",
};
type NotebookRecord = {
  title: string;
  body: string;
  shelf: string;
  person?: { name: string };
  note?: Pick<Desk["notes"][number], "scope" | "target" | "source">;
  lesson?: { goal?: string };
};

export function filterNotebook<T extends NotebookRecord>(
  records: readonly T[],
  term: string,
  department: string,
  availableDepartments: readonly string[],
) {
  const query = term.trim().toLowerCase();
  const departments = new Set([...availableDepartments, department].filter(Boolean));
  const filtered: T[] = [];
  for (const r of records) {
    const target = r.note?.scope === "department" ? r.note.target : "";
    if (target) departments.add(target);
    if (department && target !== department) continue;
    if (
      !query ||
      [r.title, r.body, r.person?.name, r.note?.source, r.shelf, target, r.lesson?.goal]
        .join(" ")
        .toLowerCase()
        .includes(query)
    ) {
      filtered.push(r);
    }
  }
  return {
    filtered,
    departments: [...departments].sort((a, b) => a.localeCompare(b)),
    filterCount: Number(query !== "") + Number(department !== ""),
  };
}

// Native focus scrolling can leave controls behind the sticky workspace bars.
function revealFilter({ currentTarget: control }: React.FocusEvent<HTMLElement>) {
  requestAnimationFrame(() => {
    if (document.activeElement !== control) return;
    const { left, width, top, bottom } = control.getBoundingClientRect();
    const visible = (y: number) =>
      control.contains(document.elementFromPoint(left + width / 2, y));
    if (!visible(top + 1) || !visible(bottom - 1))
      control.scrollIntoView({ block: "center" });
  });
}

export function KnowledgeDesk({ data, office, busy, error, send }: Props) {
  const panels=usePanelWidths("notebook");
  const { people } = data;
  const [practice,showPractice]=useState(false);
  const launch=useRef<HTMLButtonElement>(null);
  const [selected, pick] = useState<string>();
  const [shelf, choose] = useState(shelves[0]);
  const [term, search] = useState("");
  const [department, setDepartment] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const [editorVersion,resetEditor]=useState(0);
  const [graph, toggle] = useState(true);
  const [now, clock] = useState(Date.now);
  const reader = useRef<HTMLDivElement>(null);
  const proposals=data.projects.flatMap(p=>p.lessons.filter(l=>l.state==="Proposed"||l.state==="Deferred").map(l=>({
    id:"suggestion:"+p.id+":"+l.ticket,
    shelf:l.state,title:short(l.task),body:l.draft||l.correction,
    person:people.find(e=>e.id===l.employee),proposal:{p,l},note:undefined,lesson:undefined
  })));
  const empty = !data.notes.length && !data.lessons.length && !proposals.length;
  const [draft, compose] = useState(empty && !data.auditExampleAvailable);
  const [scope, audience] = useState(JSON.stringify(["owner", "owner"]));
  useEffect(() => {
    const next = Math.min(
      ...data.notes.map((n) => n.expires ?? Infinity).filter((t) => t > now),
    );
    const refresh = () => clock(Date.now());
    const timer = Number.isFinite(next)
      ? setTimeout(
          refresh,
          Math.min(2147483647, Math.max(1, next - Date.now() + 1)),
        )
      : undefined;
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [data, now]);
  const records = [
    ...data.lessons.map((l) => ({
      id: l.id,
      shelf: l.ended ? "Withdrawn" : "Lessons",
      title: l.task || "Lesson · v" + l.version,
      body: l.wording || "",
      lesson: l,proposal:undefined,
      note: undefined,
      person: people.find((e) => e.id === l.employee),
    })),
    ...proposals,
    ...data.notes
      .filter((n) => !n.expires || n.expires > now)
      .map((n) => ({
        id: n.id,
        shelf: categories[n.scope],
        title: short(n.note.split("\n")[0]),
        body: n.note,
        note: n,proposal:undefined,
        lesson: undefined,
        person:
          n.scope === "person"
            ? people.find((e) => e.id === n.target)
            : undefined,
      })),
  ];
  const { filtered, departments, filterCount } = filterNotebook(
    records, term, department, data.departments,
  );
  const example = data.auditExampleAvailable && empty && !draft && !filterCount && shelf===shelves[0];
  const visible = filtered.filter(
    (r) => shelf === shelves[0] || r.shelf === shelf,
  );
  const active = draft
    ? undefined
    : (visible.find((r) => r.id === selected) ?? visible[0]);
  const proposal=active?.proposal;
  const n = active?.note,
    l = active?.lesson;
  const target =
    n?.scope === "project"
      ? data.projects.find((p) => p.id === n.target)
      : undefined;
  const who =
    active?.person?.name ??
    (l || n?.scope === "person"
      ? "Former employee"
      : n?.scope === "owner"
        ? "Only me"
        : n?.scope === "department"
          ? n.target
          : n?.scope === "project"
            ? (target?.goal ?? "Project unavailable")
            : "Company preference");
  const uses = active
    ? data.projects.filter((p) =>
        p.receipts?.some((r) => r.memory?.includes(active.id)),
      )
    : [];
  const original = proposal?.p ?? (l && data.projects.find((p) => p.id === l.project));
  const graphData = data as Desk & {
    graphRelations?: Record<string, GraphRelation>;
    graphStats?: GraphStats;
  };
  const rel = active ? graphData.graphRelations?.[active.id] : undefined;
  const graphStats = graphData.graphStats;
  const renderedTaskIds = new Set<string>(uses.map((u) => u.id));
  if (original?.id) renderedTaskIds.add(original.id);
  if (target?.id) renderedTaskIds.add(target.id);
  const linkedTasks =
    !original && rel?.tasks?.length
      ? rel.tasks
          .filter((t) => t?.id && t?.label && !renderedTaskIds.has(t.id))
          .slice(0, 1)
      : [];
  const linkedArtifacts =
    rel?.artifacts?.filter((a) => a?.path).slice(0, 3) ?? [];
  const relatedNotes =
    rel?.relatedNotes
      ?.filter((rn) => rn?.id && rn.id !== active?.id)
      .slice(0, 2) ?? [];
  const linkedDefects =
    rel?.defects?.filter((d) => d?.id && d?.message).slice(0, 2) ?? [];
  const artifactsHref = workspacePath(office, 12) + "?board=artifacts";
  const showGraphMeta = !example && !!graphStats && graphStats.nodes > 0;
  const source =
    n?.source ?? (l?.usable ? l.goal : undefined) ?? "Reviewed lesson";
  const focus = () => {
    const el = reader.current;
    el?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      if (el && document.activeElement === el)
        el.scrollIntoView({ block: "nearest" });
    });
  };
  const headline = n && !/^(## |- |\|)|[*`]/.test(n.note.split("\n")[0]) && n.note.includes("\n") && n.note.indexOf("\n") <= 52;
  function clearFilters() {
    search("");
    setDepartment("");
  }
  function select(id?: string) {
    compose(!id);
    pick(id);
    focus();
  }
  const scopeKind = JSON.parse(scope)[0];
  return (
    <div
      className="workspace knowledge"
      tabIndex={-1}
      id="company-notebook"
      hidden={new URLSearchParams(location.search).get("tab") === "files"}
    >
      {practice && data.auditExampleAvailable && <LessonExample exit={()=>{
        showPractice(false);
        requestAnimationFrame(()=>launch.current?.focus());
      }}/>}
      <div style={panels.style} className="knowledgeGrid" hidden={practice && data.auditExampleAvailable}>
        <div
          role="navigation"
          aria-label="Knowledge Explorer"
          className="shelves"
        >
          <div className="kTop">
            <h2>Knowledge Explorer</h2>
            <button
              type="button"
              onClick={() => select()}
              aria-label="New note"
            >
              <Plus />
            </button>
          </div>
          <KnowledgeTabs />
          {data.auditExampleAvailable && !example && <button className="sampleLesson" ref={launch} onClick={()=>showPractice(true)}><BookOpen size={16}/>Explore a sample lesson</button>}
          <label className="kSearch">
            <Search size={17} />
            <input
              ref={searchInput}
              onFocus={revealFilter}
              type="search"
              aria-label="Search notebook"
              placeholder="Find notes and lessons"
              value={term}
              onChange={(e) => {
                search(e.target.value);
                compose(false);
                pick(undefined);
              }}
            />
          </label>
          <select
            aria-label="Filter by department"
            onFocus={revealFilter}
            value={department}
            onChange={(e) => {
              setDepartment(e.target.value);
              compose(false);
              pick(undefined);
            }}
          >
            <option value="">All departments</option>
            {departments.map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
          {filterCount > 0 && (
            <div className="kTop">
              <small role="status">
                {filterCount} active {filterCount === 1 ? "filter" : "filters"}
              </small>
              <button
                type="button"
                onFocus={revealFilter}
                onClick={() => {
                  clearFilters();
                  searchInput.current?.focus({ preventScroll: true });
                }}
              >
                Clear filters
              </button>
            </div>
          )}
          <div className="kShelves">
            {shelves.map((s) => {
              const count =
                s === shelves[0]
                  ? filtered.length
                  : filtered.filter((r) => r.shelf === s).length;
              return (
                (s === shelves[0] || count > 0 || s === shelf) && (
                  <button
                    key={s}
                    aria-pressed={shelf === s}
                    onClick={() => {
                      choose(s);
                      compose(false);
                      pick(undefined);
                    }}
                  >
                    <Folder size={17} />
                    {s}
                    <span>{count}</span>
                  </button>
                )
              );
            })}
          </div>
          <div className="kResults">
            {empty && data.auditExampleAvailable && !filterCount && <button aria-pressed={example} onClick={() => {compose(false);choose(shelves[0]);focus()}}>
              <FileText size={17}/><span>Compare full months<small>Sample · not saved</small></span>
            </button>}
            {visible.map((r) => (
              <button
                key={r.id}
                aria-pressed={r.id === active?.id}
                onClick={() => select(r.id)}
              >
                {r.lesson ? <BookOpen size={17} /> : <FileText size={17} />}
                <span>
                  {r.title}
                  <small>{r.person?.name ?? r.shelf}</small>
                </span>
              </button>
            ))}
          </div>
        </div>
        {panels.first}
        <div className="kReader" ref={reader} tabIndex={-1}>
          {error && <p role="alert">{error}</p>}
          <div hidden={!draft}>
            <h2>New note</h2>
            <p>Choose who can use this note and how long to keep it.</p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const form = e.currentTarget,
                  fd = new FormData(form);
                const [scope, target] = JSON.parse(String(fd.get("scope")));
                const next = await send({
                  kind: "note",
                  scope,
                  target,
                  text: fd.get("note"),
                  days: Number(fd.get("days")) || undefined,
                });
                if (next) {
                  form.reset();
                  resetEditor(v=>v+1);
                  audience(JSON.stringify(["owner", "owner"]));
                  clearFilters();
                  choose(shelves[0]);
                  select(next.notes[0]?.id);
                }
              }}
            >
              <label>
                Remember for
                <select
                  name="scope"
                  value={scope}
                  onChange={(e) => audience(e.target.value)}
                >
                  {people.map((e) => (
                    <option key={e.id} value={JSON.stringify(["person", e.id])}>
                      {e.name}
                    </option>
                  ))}
                  <option value={JSON.stringify(["owner", "owner"])}>
                    Only me · excluded from AI recall
                  </option>
                  <option value={JSON.stringify(["preference", office])}>
                    Founder preference · this company
                  </option>
                  {Array.from(
                    new Set(
                      data.seats.map((s) => s.department).filter(Boolean),
                    ),
                  ).map((d) => (
                    <option key={d} value={JSON.stringify(["department", d])}>
                      Department · {d}
                    </option>
                  ))}
                  {data.projects.map((p) => (
                    <option
                      key={p.id}
                      value={JSON.stringify(["project", p.id])}
                    >
                      Project · {p.goal.slice(0, 50)}
                    </option>
                  ))}
                </select>
              </label>
              {scopeKind === "preference" && (
                <small>
                  Founder preferences guide any employee in this company when
                  saved notes are enabled and the topic matches. They grant no
                  permissions.
                </small>
              )}
              <NoteFormat key={editorVersion} busy={busy} />
              <label>
                Keep note
                <select name="days">
                  <option value="0">Until removed</option>
                  <option value="7">7 days</option>
                  <option value="30">30 days</option>
                  <option value="365">1 year</option>
                </select>
              </label>
              <button className="btn" disabled={busy}>
                Remember
              </button>
            </form>
          </div>
          {example && <>
            <div className="kTrail"><BookOpen size={17}/> Notebook <ChevronRight size={15}/> Sample lesson</div>
            <h2>Compare full months</h2>
            <span className="kBadge">Example only · not saved</span>
            <p className="kBody">Website visits grew 12% in March. April only has ten days of data, so leave it out of the monthly comparison.</p>
            <table className="exampleVisits"><thead><tr><th>Month</th><th>Website visits</th></tr></thead>
              <tbody><tr><td>February</td><td>1,000</td></tr><tr><td>March</td><td>1,120</td></tr></tbody>
            </table>
            <dl><dt><Link2/> Source</dt><dd>Website audit</dd><dt><Users/> Audience</dt><dd>Maya Chen · Insights</dd></dl>
            <div className="kActions"><button ref={launch} className="btn" onClick={()=>showPractice(true)}>Review sample lesson</button>
            <button className="subtle" onClick={()=>select()}>Write a note</button></div>
          </>}
          {!example && !draft && !active && (
            <div>
              <h2>{filterCount ? "No matches" : "No notes here"}</h2>
              <p>Try another shelf or add a note.</p>
              <button className="btn" onClick={() => select()}>
                Create a note
              </button>
            </div>
          )}
          {active && (
            <>
              <div className="kTrail">
                <BookOpen size={17} /> Notebook <ChevronRight size={15} />
                {active.shelf}
              </div>
              <h2>
                {proposal || l || headline
                  ? active.title
                  : n?.scope === "owner"
                    ? "Personal note"
                    : short(who)}
              </h2>
              <span className="kBadge">
                {proposal ? active.shelf+" lesson" : l
                  ? "Reviewed lesson"
                  : n?.scope === "owner"
                    ? "Private · excluded from AI recall"
                    : n?.scope === "preference"
                      ? "Founder preference"
                      : n?.source === "Owner handover" ? "Owner handover" : "Scoped note"}
              </span>
              {proposal ? <LessonReview {...proposal} data={data} office={office} busy={busy} send={async a=>{
                const next=await send(a);
                if(next){
                  clearFilters();
                  const approved=next.lessons.find(x=>!x.ended&&x.project===proposal.p.id&&x.ticket===proposal.l.ticket);
                  const state=next.projects.find(x=>x.id===proposal.p.id)?.lessons.find(x=>x.ticket===proposal.l.ticket)?.state;
                  if(state==="Approved"&&approved){choose("Lessons");pick(approved.id)}
                  else if(state==="Deferred"){choose("Deferred");pick(active.id)}
                  else {choose(shelves[0]);pick(undefined)}
                  focus();
                }
                return next;
              }}/> : <>
              {l && (
                <div className="lessonEditor">
                  <strong>
                    {who} · v{l.version} ·{" "}
                    {l.ended
                      ? "Withdrawn"
                      : l.paused
                        ? "Paused"
                        : l.usable
                          ? "Available by request"
                          : "Source unavailable"}
                  </strong>
                  {l.wording && <p>{l.wording}</p>}
                  {l.usable && (
                    <details>
                      <summary>Matching assignment</summary>
                      <p>{l.goal}</p>
                      {l.task !== l.goal && <p>{l.task}</p>}
                      <small>{l.criteria}</small>
                      {l.success && <small>Done when · {l.success}</small>}
                      {l.followUp && <small>Follow-up · {l.followUp}</small>}
                    </details>
                  )}
                </div>
              )}
              {n && (
                <SavedNote key={n.id} text={n.note} headline={!!headline} />
              )}
              {n?.source.startsWith("Reviewed revision · ") && (
                <small>
                  Earlier correction · Hidden from automatic recall. Review the
                  original work to save a scoped lesson.
                </small>
              )}
              <dl>
                <dt>
                  <Link2 />
                  Source
                </dt>
                <dd>{source}</dd>
                <dt>
                  <Users />
                  {l && !l.usable ? "Assigned to" : "Audience"}
                </dt>
                <dd>{who}</dd>
                <dt>
                  <Calendar />
                  Saved
                </dt>
                <dd>
                  {n?.at || l?.at
                    ? date((n?.at || l?.at)!)
                    : "Date unavailable"}
                </dd>
                {n && (
                  <>
                    <dt>
                      <Lock />
                      Retention
                    </dt>
                    <dd>
                      {n.expires
                        ? "Expires " + date(n.expires)
                        : "Until removed"}
                    </dd>
                  </>
                )}
              </dl>
              {l && (
                <details>
                  <summary>Version history</summary>
                  {data.lessons
                    .filter((v) => v.binding === l.binding)
                    .map((v) => (
                      <p key={v.id}>
                        Version {v.version} · {date(v.at)} ·{" "}
                        {v.ended ? "Ended " + date(v.ended) : "Current"}
                        {v.restoredFrom && " · Restored from v" + v.restoredFrom}
                      </p>
                    ))}
                </details>
              )}
              {l && <LessonOutcomes office={office} lesson={l} projects={uses}/>}
              {l?.evaluations.map(score=><ScoreCard key={score.id} score={score}/>)}
              {l?.recovery && <LessonRecovery key={l.id+":"+l.usable} lesson={l} {...{office,who,busy,send}}
                select={id=>{clearFilters();choose("Lessons");select(id)}}/>}
              {n && ["Owner note","Founder preference","Owner handover"].includes(n.source) &&
                <CorrectNote key={office+n.id} office={office} id={n.id} original={n.note} busy={busy}
                  audience={who+" · "+(n.expires?date(n.expires):"No expiry")}
                  commit={async(text,digest)=>{
                    const next=await send({kind:"correctNote",id:n.id,text,digest,confirm:true});
                    const saved=next?.notes.find(item=>item.note===text&&item.scope===n.scope&&item.target===n.target&&!data.notes.some(old=>old.id===item.id));
                    if(!saved)return false;
                    clearFilters();choose(shelves[0]);select(saved.id);
                    return true;
                  }}/>}
              {n && uses.length > 0 && (
                <p>
                  Forgetting this note flags the project and stops dependent
                  work.
                </p>
              )}
              <div className="kActions">
                {n?.scope === "owner" && (
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => {
                      if (
                        confirm(
                          "Copy this whole note to this company’s shared library? Team members can use the copy. Removing the private note won’t remove the shared copy.",
                        )
                      )
                        void send({
                          kind: "shareNote",
                          id: n.id,
                          confirm: true,
                        });
                    }}
                  >
                    Copy to company library
                  </button>
                )}
                {n && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (
                        confirm(
                          "Forget this note? This removes it from recall and flags dependent work for review.",
                        )
                      )
                        void send({ kind: "note", remove: n.id });
                    }}
                  >
                    Forget lesson or note
                  </button>
                )}
                {l && !l.ended && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (
                        confirm(
                          "Withdraw this lesson? Its wording and any recovery copy will be removed. Work based on it will need review.",
                        )
                      )
                        void send({
                          kind: "withdrawLesson",
                          id: l.id,
                          confirm: true,
                        });
                    }}
                  >
                    Withdraw lesson
                  </button>
                )}
              </div>
              </>}
            </>
          )}
        </div>
        {panels.second}
        <div className="kRelations">
          <div className="kTop">
            <hgroup className="kRelHeading">
              <h2>Relationships</h2>
              {showGraphMeta && (
                <p className="kGraphMeta">
                  {graphStats.engine === "graphify" ? "Graphify" : "Work graph"} ·{" "}
                  {graphStats.edges > 0
                    ? `${graphStats.edges} ${graphStats.edges === 1 ? "link" : "links"}`
                    : `${graphStats.nodes} ${graphStats.nodes === 1 ? "node" : "nodes"}`}
                </p>
              )}
            </hgroup>
            {(active || example) && (
              <div>
                <button aria-pressed={graph} onClick={() => toggle(true)}>
                  <Network size={16} /> Graph
                </button>
                <button aria-pressed={!graph} onClick={() => toggle(false)}>
                  <List size={16} /> List
                </button>
              </div>
            )}
          </div>
          {example ? (
            <RelationshipMap graph={graph} label="Sample relationships" fan example key="example">
              <div className="kNode"><FileText/><div><small>Source</small>Website audit</div></div>
              <div className="kNode kCentral"><BookOpen/><b>Full months</b></div>
              <div className="kNode"><Face index={1}/><div><small>Audience</small>Maya Chen</div></div>
              <div className="kNode"><Search/><div><small>Topic</small>Traffic analysis</div></div>
              <div className="kNode"><Users/><div><small>Team</small>Insights</div></div>
              </RelationshipMap>
          ) : !active ? (
            <div className="kEmpty">
              <NotebookPen size={36} />
              <h3>{draft ? "Who can use this?" : "Select a record"}</h3>
              <p>
                {draft
                  ? scopeKind === "owner"
                    ? "Only you can read this note. It stays out of AI recall."
                    : "Matching notes may be shared with AI for the selected audience when saved notes are enabled. No additional permissions are granted."
                  : "Explore its source, audience and related work here."}
              </p>
            </div>
          ) : (
            <RelationshipMap graph={graph} label="Record relationships" key={active.id}>
              <div className="kNode">
                <FileText />
                <div>
                  <small>Source</small>
                  {original ? (
                    <TaskLink office={office} project={original.id}>
                      Review original project
                    </TaskLink>
                  ) : (
                    source
                  )}
                </div>
              </div>
              <div className="kNode kCentral">
                <BookOpen />
                <b>
                  {proposal ? "Proposal" : l ? "Lesson" : "Note"} · {short(active.title)}
                </b>
              </div>
              <div className="kNode">
                {active.person ? (
                  <Face index={active.person.portrait} />
                ) : (
                  <Users />
                )}
                <div>
                  <small>{proposal?"Proposed audience":l && !l.usable ? "Assigned to" : "Audience"}</small>
                  {target ? (
                    <TaskLink office={office} project={target.id}>
                      {who}
                    </TaskLink>
                  ) : (
                    who
                  )}
                </div>
              </div>
              {uses.map((p) => (
                <div className="kNode" key={p.id}>
                  <Briefcase />
                  <div>
                    <small>Used in</small>
                    <TaskLink office={office} project={p.id}>
                      {p.goal.slice(0, 90)}
                    </TaskLink>
                  </div>
                </div>
              ))}
              {linkedTasks.map((t) => (
                <div className="kNode" key={"graph-task-" + t.id}>
                  <Briefcase />
                  <div>
                    <small>Task</small>
                    <TaskLink office={office} project={t.id}>
                      {short(t.label)}
                    </TaskLink>
                  </div>
                </div>
              ))}
              {linkedArtifacts.map((a, i) => (
                <div className="kNode" key={"graph-artifact-" + i + "-" + a.path}>
                  <FileCode2 />
                  <div>
                    <small>Artifact{a.status ? " · " + a.status : ""}</small>
                    <a
                      className="taskLink"
                      href={artifactsHref}
                      title={a.path}
                      onClick={(e) => {
                        if (
                          e.defaultPrevented ||
                          e.button !== 0 ||
                          e.ctrlKey ||
                          e.metaKey ||
                          e.altKey ||
                          e.shiftKey
                        )
                          return;
                        e.preventDefault();
                        history.pushState(null, "", artifactsHref);
                        window.dispatchEvent(new PopStateEvent("popstate"));
                        window.scrollTo(0, 0);
                      }}
                    >
                      {short(a.path)}
                      <ArrowUpRight size={14} aria-hidden />
                    </a>
                  </div>
                </div>
              ))}
              {relatedNotes.map((rn) => {
                const targetRecord = records.find((r) => r.id === rn.id);
                const label = short(rn.label || targetRecord?.title || rn.id);
                return (
                  <div className="kNode" key={"graph-note-" + rn.id}>
                    <Link2 />
                    <div>
                      <small>Related memory</small>
                      {targetRecord ? (
                        <button
                          type="button"
                          className="taskLink"
                          title={rn.label || targetRecord.title}
                          onClick={() => {
                            clearFilters();
                            if (
                              shelf !== shelves[0] &&
                              targetRecord.shelf !== shelf
                            )
                              choose(shelves[0]);
                            select(targetRecord.id);
                          }}
                        >
                          {label}
                          <ChevronRight size={14} aria-hidden />
                        </button>
                      ) : (
                        <span title={rn.label}>{label}</span>
                      )}
                    </div>
                  </div>
                );
              })}
              {linkedDefects.map((d) => (
                <div className="kNode kDefect" key={"graph-defect-" + d.id}>
                  <CircleAlert />
                  <div>
                    <small>QA{d.status ? " · " + d.status : ""}</small>
                    <span title={d.message}>{short(d.message)}</span>
                  </div>
                </div>
              ))}
              </RelationshipMap>
          )}
        </div>
      </div>
    </div>
  );
}
