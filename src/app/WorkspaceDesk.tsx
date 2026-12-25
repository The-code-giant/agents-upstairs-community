import { managerSection } from "./routes";
import { StaffingReviews } from "../team/StaffingReviews";
import {workspacePath} from "./routes";
import { Automations, scheduleReviews, scheduleVersions } from "../operations/Automations";
import { KnowledgeDesk } from "../knowledge/KnowledgeDesk";
import { DepartmentBoard } from "../team/DepartmentBoard";
import {InboxDesk} from "../operations/InboxDesk";
import { HiringDecision } from "../team/HiringDecision";
import { Face } from "../office/Face";
import { FormerChat } from "../conversation/FormerChat";
import { visitDesk, visitInbox } from "./routes";
import { PersonProjects, involved } from "../projects/TaskLinks";
import { requestsFor } from "../projects/ProjectRequests";
import { HireReview } from "../team/HireReview";
import { reportingPaths } from "../team/reportingPaths";
import { HireProposal } from "../team/HireProposal";
import { starter } from "../team/roleGuide";
import { EvidencePicker } from "../research/EvidencePicker";
import { sharedPageLines } from "../research/researchLink";
import { skills, presets } from "../team/specialties";
import { maxTeam } from "../team/specialties";
import { ChatRejection,Conversation, useConversation, beginChatWork } from "../conversation/Conversation";
import { TeamCanvas } from "../team/TeamCanvas";
import { HireSettings } from "../execution/RunOptions";
import { ProjectBoard } from "../projects/ProjectBoard";
import { CompanyAppsPage } from "../projects/CompanyAppsPage";
import type { Seat } from "../../server/team/organization";
import { useState, useEffect, useRef } from "react";
import { ReportReviews } from "../reports/ReportReviews";
import { WorkflowReviews } from "../operations/WorkflowReviews";
import type { OfficeService } from "../../server/operations/officeService";
import type { Office } from "../contracts";
import { api } from "../api";
import "./workspace.css";
type DraftSeat = Seat & { suggestLead?: boolean };
type View = ReturnType<OfficeService["view"]>;
export function WorkspaceDesk({
  office,
  open,
  slot,
  mode = 11,
  reloadTick = 0,
  saved,
}: {
  slot?:HTMLElement|null;
  saved?: () => void;
  office: Office;
  open: (page: number) => void;
  mode?: number;
  reloadTick?: number;
}) {
  const [data, set] = useState<View>(),
    [error, warn] = useState(""),
    [busy, lock] = useState(false);
  const calendar = mode === 16;
  const [seen, setSeen] = useState(0);
  const [changedSchedule, compareSchedule] = useState<View>();
  const [generation, reconcile] = useState(0);
  const messaging = mode === 9 || mode === 11;
  const work = mode === 12 || mode === 6;
  const [stale, markStale] = useState(false);
  const [retrying, retry] = useState(false);
  const lastReload = useRef(reloadTick);
  useEffect(() => {
    if ((!work && mode !== 19) || busy || lastReload.current === reloadTick) return;
    lastReload.current = reloadTick;
    void send();
  }, [reloadTick, busy, work, mode]);
  const storageKey = "teamDraft-" + office;
  const [reviewing, review] = useState(false);
  const [parked, park] = useState(false);
  const [broken, invalid] = useState(false);
  const [hiring, quick] = useState(false);
  const [draft, edit] = useState<DraftSeat[]>();
  const inbox =
    mode === 11 && location.search
      ? new URLSearchParams(location.search)
      : undefined;
  const who =
    inbox?.get("person") ?? sessionStorage.getItem("chat-" + office) ?? "";
  const chat = useConversation();
  const [selection,pickRequest]=useState<{person:string;token?:string}>();
  const request = useRef(0);
  const reading = useRef(false);
  const [source, setSource] = useState<{ message: string; lines: number[] }>();
  const [text, write] = useState(
    mode === 3
      ? (sessionStorage.getItem("design-" + office) ??
          sessionStorage.getItem(storageKey) ??
          "")
      : "",
  );
  const trackingChat =
    (mode === 9 || mode === 11) &&
    data?.projects.some(
      (p) =>
        p.question ||
        p.document?.state === "Private draft" ||
        (!p.recoveryHeld && ["Planning", "Assigned", "Review"].includes(p.state)),
    );
  const awaitingPlan =
    (mode === 6 || mode === 12) &&
    data?.projects.some(
      (p) =>
        p.planFirst &&
        p.state === "Planning" &&
        !p.recoveryHeld && !p.waitingFor &&
        !p.checkpointWaiting &&
        !data.budget.reason,
    );
  useEffect(() => {
    if (!messaging || busy) return;
    const check = () => { if (!document.hidden && !reading.current) void send(); };
    window.addEventListener("online",check);
    document.addEventListener("visibilitychange",check);
    return () => {
      window.removeEventListener("online",check);
      document.removeEventListener("visibilitychange",check);
    };
  },[messaging,busy,office,mode]);
  const previous = useRef(chat.pending);
  useEffect(() => {
    if (previous.current && !chat.pending && [9, 11].includes(mode) && !busy)
      void send();
    previous.current = chat.pending;
  }, [chat.pending, mode]);
  useEffect(() => {
    if (
      ((mode === 3 && draft) || mode === 9 || mode === 11) &&
      !busy &&
      data?.budget.reason
    ) {
      const refresh = () => {
        if (!document.hidden && !reading.current) void send();
      };
      const timer = setTimeout(
        refresh,
        Math.min(
          30000,
          Math.max(
            1000,
            (data.budget.nextCheck || Date.now() + 30000) - Date.now() + 100,
          ),
        ),
      );
      if (!messaging) document.addEventListener("visibilitychange", refresh);
      return () => {
        clearTimeout(timer);
        document.removeEventListener("visibilitychange", refresh);
      };
    }
    if (busy || ![6, 11, 12, 9].includes(mode)) return;
    const timer = setInterval(
      () => {
        if (!document.hidden && !reading.current) void send();
      },
      trackingChat || awaitingPlan ? 2500 : mode === 12 ? 5000 : 20000,
    );
    return () => clearInterval(timer);
  }, [
    mode,
    busy,
    trackingChat,
    awaitingPlan,
    data?.budget.reason ? data : undefined,
    !!draft,
    stale,
  ]);
  async function send(action?: object) {
    if ((work || messaging) && action && stale) return;
    if (calendar && (busy || changedSchedule || (action && stale))) return;
    const seq = ++request.current;
    reading.current = messaging && !action;
    if (action || calendar) {
      lock(true);
      warn("");
    }
    try {
      const r = await api(
        "/api/" + office + "/desk",
        action
          ? {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(action),
              ...(calendar ? {signal: AbortSignal.timeout(15000)} : {}),
            }
          : calendar || messaging ? {signal: AbortSignal.timeout(10000)} : {},
      );
      if(!r.ok&&r.status===400&&r.headers.get("X-CompanyOS-Chat")==="declined"&&(action as {kind?:string})?.kind==="ask")throw new ChatRejection(await r.text());
      if (!r.ok) throw Error(await r.text());
      const next: View = await r.json();
      if (seq !== request.current) return messaging && !action ? undefined : next;
      if (work || calendar || messaging) markStale(false);
      if (messaging) setSeen(Date.now());
      if (calendar) {
        setSeen(Date.now());
        if (data && !action && scheduleVersions(next) !== scheduleVersions(data)) {
          compareSchedule(next);
          return;
        }
      }
      if ((action as { kind?: string })?.kind === "shareNote") saved?.();
      if (
        (action as { kind: string })?.kind !== "suggest" &&
        !(mode === 3 && draft && !action)
      )
        set(next);
      else set((old) => (old ? { ...old, budget: next.budget } : old));
      return next;
    } catch (e) {
      if ((action as {kind?:string})?.kind === "researchPage") throw e;
      if(e instanceof ChatRejection)throw e;
      if (seq === request.current) {
        if (calendar) {
          markStale(true);
          warn(action ? "We couldn’t confirm that change. Check the host before trying again." : "The host did not return a fresh schedule.");
        } else if ((work || messaging) && !action) markStale(true);
        else if (work && e instanceof TypeError) {
          markStale(true);
          warn("We couldn’t confirm the last change. Check the latest project before trying again.");
        } else warn((e as Error).message);
      }
    } finally {
      if (seq === request.current) reading.current = false;
      if (action || calendar) lock(false);
    }
  }
  useEffect(() => {
    void send().then((v) => {
      if (
        v &&
        mode === 3 &&
        (sessionStorage.getItem("design-" + office) !== null ||
          sessionStorage.getItem(storageKey) !== null)
      ) {
        const savedRows = sessionStorage.getItem(storageKey + "-rows");
        if (savedRows && !sessionStorage.getItem("design-" + office)) {
          try {
            const saved = readDraft(savedRows);
            if (saved.parked || saved.base !== JSON.stringify(v.seats) || saved.revision !== v.teamRevision) {
              park(true);
            } else {
              edit(saved.rows);
              quick(!!saved.hiring);
            }
          } catch { invalid(true); park(true); }
        } else edit(v.seats);
        sessionStorage.removeItem("design-" + office);
      }
    });
  }, [office]);
  useEffect(() => {
    if (mode === 3 && draft && data) {
      sessionStorage.setItem(storageKey, text);
      sessionStorage.setItem(
        storageKey + "-rows",
        JSON.stringify({
          base: JSON.stringify(data.seats),
          revision: data.teamRevision,
          hiring,
          rows: draft,
        }),
      );
    }
  }, [mode, draft, text, data, office, hiring]);
  function readDraft(raw: string) {
    const parsed = JSON.parse(raw);
    if (
      !Array.isArray(parsed?.rows) ||
      !Array.isArray(JSON.parse(parsed.base)) ||
      parsed.rows.length < JSON.parse(parsed.base).length ||
      parsed.rows.some(
        (s: DraftSeat) =>
          !s ||
          [s.name, s.department, s.lead, s.specialty].some(
            (v) => typeof v !== "string",
          ) ||
          (s.hire != null &&
            (!Array.isArray(s.hire.packs) ||
              s.hire.packs.some(
                (k) => typeof k !== "string" || !Object.hasOwn(presets, k),
              ) ||
              [s.hire.remit, s.hire.voice, s.hire.deliverable].some(
                (v) => typeof v !== "string",
              ))) ||
          (s.requests != null &&
            (!Array.isArray(s.requests) ||
              s.requests.some(
                (r) =>
                  !r ||
                  typeof r.id !== "string" ||
                  typeof r.revision !== "string",
              ))) ||
          (s.settings != null &&
            Object.values(s.settings).some((v) => typeof v !== "string")),
      )
    )
      throw Error();
    return parsed as {
      base: string;
      revision: string;
      hiring: boolean;
      parked?: boolean;
      rows: DraftSeat[];
    };
  }
  function closeDraft() {
    park(false);
    invalid(false);
    review(false);
    sessionStorage.removeItem(storageKey);
    sessionStorage.removeItem(storageKey + "-rows");
    quick(false);
    edit(undefined);
    write("");
  }
  useEffect(() => {
    if (
      mode === 11 &&
      !location.search &&
      who &&
      data?.people.some((p) => p.id === who)
    ) {
      history.replaceState(
        null,
        "",
        location.pathname + "?" + new URLSearchParams({ person: who }),
      );
    }
    if (mode === 11)
      document
        .querySelector(".wsList [aria-pressed=true]")
        ?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [mode, who, !!data]);
  const recovery = (work || messaging) && stale && (
    <div className="workRecovery" role="status">
      <div>
        <strong>{data ? "Updates paused" : messaging ? "Can’t open chat" : "Can’t open projects"}</strong>
        <span>{messaging && seen ? "Last checked " + new Date(seen).toLocaleString() + ". Reconnect to send." : data ? "Showing the last update. Reconnect before making changes." : "Check your connection and try again."}</span>
      </div>
      <button type="button" className="btn" disabled={busy || retrying}
        onClick={async () => {
          retry(true);
          try { await send(); } finally { retry(false); }
        }}>{retrying ? "Checking…" : "Retry connection"}</button>
    </div>
  );
  if (calendar && !data && stale) return <section role="alert"><p>{error}</p><button className="btn" disabled={busy} onClick={()=>void send()}>Retry connection</button></section>;
  if (!data) return recovery || <p>{error || "Opening your desk…"}</p>;
  const { people, budget } = data;
  const managerPerson = people.find((p) => p.role === "Manager")!;
  const bossBudget = (data.defaults[managerPerson.id]?.model || "").startsWith("agy-")
    ? (data.agyBudget ?? budget)
    : (data.codexBudget ?? budget);
  const person =
    (mode !== 9 && people.find((p) => p.id === who)) ||
    managerPerson;
  const former = mode === 11 && (!inbox || inbox.size === 1 && inbox.has("person"))
    ? data.former.find(p => p.id === who) : undefined;
  if (former) return <FormerChat key={former.id} office={office} person={former} open={open}
    leave={() => {
      sessionStorage.setItem("chat-" + office, person.id);
      visitInbox(office, person.id);
    }} />;
  if (inbox && (inbox.size !== 1 || inbox.get("person") !== person?.id)) {
    return (
      <section>
        <p role="alert">This conversation is unavailable in this company.</p>
        <button className="btn" onClick={() => open(11)}>
          Open inbox
        </button>
      </section>
    );
  }
  const notice = (
    <>
      {error && <p role="alert">{error}</p>}
      {budget.reason && (
        <p className="pause">
          {budget.reason}{" "}
          {budget.nextCheck > 0 &&
            "Next check " + new Date(budget.nextCheck).toLocaleString()}{" "}
          <button onClick={() => open(4)}>View limits</button>
        </p>
      )}
    </>
  );
  if (mode === 12 || mode === 6)
    return (
      <div className="workspace">
        {recovery}
        {mode === 12 ? notice : error && <p role="alert">{error}</p>}
        {mode===6 && <ReportReviews key={"reports-"+office} data={data} send={send} busy={busy||stale}/>}
        {mode===6 && <StaffingReviews key={"staff-"+office} office={office}/>}
        {mode===6 && <WorkflowReviews key={office} office={office} people={people} />}
        {mode===6 && location.search==="?review=checks" && !scheduleReviews(data).length && <p role="status">No missed checks need review now.</p>}
        {mode===6 && scheduleReviews(data).length>0&&<section className="scheduleReviews">
          <h2>Missed checks</h2>
          {scheduleReviews(data).map(({p,timer})=><button key={p.id+timer} className="btn" disabled={busy||stale} onClick={()=>{
          history.pushState(null,"",workspacePath(office,16)+"?"+new URLSearchParams({person:p.id,review:timer?"heartbeat":"report"}));
          window.dispatchEvent(new PopStateEvent("popstate"));
          }}>{p.name} · Review {timer?"heartbeat":"report"} ↗</button>)}
        </section>}
        <ProjectBoard
          open={open}
          data={data}
          office={office}
          send={send}
          busy={busy || stale}
          decisions={mode === 6}
        />
      </div>
    );
  if (calendar) return <Automations office={office} data={data} send={send} busy={busy} error={error} open={open}
    seen={seen} stale={stale} changed={changedSchedule} generation={generation}
    accept={()=>{
      if(!changedSchedule)return;
      set(changedSchedule);
      compareSchedule(undefined);
      reconcile(n=>n+1);
    }} />;
  if (mode === 2)
    return <KnowledgeDesk data={data} office={office} busy={busy} error={error} send={send} />;
  if (mode === 19)
    return (
      <CompanyAppsPage
        office={office}
        data={data}
        send={send}
        busy={busy}
        error={error}
        open={open}
      />
    );
  if (mode === 3) {
    const manager = people.find((p) => p.role === "Manager")!;
    const boss = manager.name;
    const urls = data.publicPages.urls;
    const research = manager.history.filter(m => m.research && m.reply && m.state === "Answered" &&
      m.question.startsWith("Research from ") && urls.includes(m.question.slice("Research from ".length))).reverse();
    const chosen = research.find(m => m.id === source?.message);
    const preview = chosen && source && sharedPageLines(chosen, source.lines, urls);
    const entries: DraftSeat[] = draft ?? data.seats;
    const departments = data.departments;
    function canonical(raw: string) {
      const value = raw.trim();
      if (departments.includes(value)) return value;
      const matches = departments.filter(
        (d) => d.toLowerCase() === value.toLowerCase(),
      );
      return matches.length === 1 ? matches[0] : value;
    }
    const suggested = (raw: string) => {
      const department = canonical(raw);
      const id = data.departmentLeads[department]?.person;
      const lead = id && people.find((p) => p.id === id);
      if (!lead) return undefined;
      // Existing seats keep their position and cannot be removed in the hiring form.
      const member =
        entries[data.seats.findIndex((row) => row.name === lead.name)];
      return member && canonical(member.department) === department
        ? member.name
        : undefined;
    };
    const rows = entries.map((row) =>
      row.suggestLead
        ? { ...row, lead: suggested(row.department) ?? boss }
        : row,
    );
    const newSeat: DraftSeat = {
      name: "",
      specialty: "Research",
      department: "",
      lead: boss,
      suggestLead: true,
    };
    const count = rows.length + 1 + data.temporarySeats;
    const additional = rows.length - data.seats.length;
    const names = [boss, ...rows.map((row) => row.name)].map((name) =>
      name.trim().toLowerCase(),
    );
    const staleRequests = rows.some((row) =>
      row.requests?.some(
        (r) =>
          !data.access.choices.some(
            (c) => c.id === r.id && c.revision === r.revision,
          ),
      ),
    );
    const reporting = reportingPaths(rows, boss);
    const missingLead = (seat: DraftSeat) =>
      seat.lead !== boss &&
      !rows.some(
        (other) => other !== seat && other.name && other.name === seat.lead,
      );
    const issue = staleRequests
      ? "Open Optional tools and checklists and remove outdated requests."
      : count > maxTeam
        ? "This team exceeds 50 seats. Remove a draft or wait for temporary work to finish."
        : names.some((n) => !n)
          ? "Give every person a name."
          : new Set(names).size !== names.length
            ? "Give each person a unique name."
            : rows.some((row) => row.specialty.trim().length < 2)
              ? "Enter a specialty with at least two characters."
              : rows.some(
                    (row) =>
                      row.hire &&
                      [
                        row.hire.remit,
                        row.hire.voice,
                        row.hire.deliverable,
                      ].some((t) => t.trim().length < 2),
                  )
                ? "Complete the responsibilities, communication style and expected deliverable."
                : rows.some(missingLead) ? "Choose a current supervisor under Reports to." : reporting.issue;
    const savedDraft =
      parked && !broken ? sessionStorage.getItem(storageKey + "-rows") : null;
    const held = savedDraft ? readDraft(savedDraft) : undefined;
    const outdated =
      held &&
      (held.base !== JSON.stringify(data.seats) ||
        held.revision !== data.teamRevision);
    const oldCount = held ? JSON.parse(held.base).length : 0;
    const recoverable = held?.rows.slice(oldCount) ?? [];
    function keepDraft() {
      const raw = sessionStorage.getItem(storageKey + "-rows");
      if (!raw) return;
      sessionStorage.setItem(
        storageKey + "-rows",
        JSON.stringify({ ...readDraft(raw), parked: true }),
      );
      review(false);
      park(true);
      edit(undefined);
      warn("");
      saved?.();
    }
    if (
      draft &&
      reviewing &&
      !new URLSearchParams(location.search).has("person")
    ) {
      const proposal = {
                kind: "structure",
                teamRevision: data.teamRevision,
                base: data.seats,
                baseLeads: data.departmentLeads,
                seats: rows.map(({ suggestLead, ...row }, i) => ({
                  ...row,
                  ...(i >= data.seats.length
                    ? {
                        hire:
                          row.hire ??
                          starter(row.role ?? "Researcher", row.specialty),
                      }
                    : {}),
                  department:
                    row.department === data.seats[i]?.department
                      ? row.department
                      : canonical(row.department),
                })),
              };
      return (
        <HiringDecision
          office={office}
          request={JSON.stringify(proposal)}
          data={data}
          rows={proposal.seats}
          paths={reporting.paths}
          busy={busy}
          error={error}
          keep={keepDraft}
          label={
            hiring
              ? "Approve hire" + (additional > 1 ? "s" : "")
              : "Approve team changes"
          }
          edit={(index) => {
            review(false);
            requestAnimationFrame(() => {
              const field =
                document.querySelectorAll<HTMLElement>(".workspace .seat")[
                  hiring ? index - data.seats.length : index
                ];
              field
                ?.querySelector<HTMLElement>("input:enabled,select:enabled")
                ?.focus();
              field?.scrollIntoView({ block: "center" });
            });
          }}
          approve={async (ticket) => {
            if (issue || busy) return;
            if (
              await send({...proposal,ticket})
            ) {
              closeDraft();
              saved?.();
            }
          }}
        />
      );
    }
    if (!draft || new URLSearchParams(location.search).has("person"))
      return (
        <div className="workspace">
          {parked && (
            <div className="hireSaved">
              <strong>
                {!held
                  ? "Draft unavailable"
                  : outdated
                    ? "Staffing changed since this draft was saved."
                    : "Team draft saved in this tab"}
              </strong>
              {outdated && (
                <p>
                  Keep the current roster. Recovering brings back only proposed
                  hires. Check their supervisors before approval. Previous
                  changes to existing staff will stay out.
                </p>
              )}
              {!!held && (
                <button
                  disabled={busy}
                  onClick={() => {
                    if (outdated) {
                      edit([
                        ...data.seats,
                        ...recoverable.map((row) => ({
                          ...row,
                          suggestLead: false,
                        })),
                      ]);
                      quick(false);
                      warn(
                        "Review the current reporting lines before approval.",
                      );
                    } else {
                      edit(held.rows);
                      quick(held.hiring);
                    }
                    park(false);
                  }}
                >
                  {outdated
                    ? "Review current team and recover " +
                      recoverable.length +
                      (recoverable.length === 1 ? " hire" : " hires")
                    : "Resume draft"}
                </button>
              )}
              <button disabled={busy} onClick={closeDraft}>
                Discard draft
              </button>
            </div>
          )}
          <TeamCanvas
            data={data}
            office={office}
            send={send}
            error={error}
            busy={busy}
            open={open}
            design={(hire = false, imported, department = "") => {
              if (
                parked &&
                !confirm("Replace the team draft saved in this tab?")
              )
                return;
              park(false);
              invalid(false);
              quick(hire);
              edit(hire ? [...rows, ...(imported ?? [{...newSeat, department}])] : rows);
            }}
            saved={saved}
          />
        </div>
      );
    return (
      <div className={hiring?"workspace teamHire":"workspace"}>
        {hiring&&<aside aria-label="Existing team">
          <h2>Team canvas</h2>
          {additional===1 && <p className="supervisorHint" role="status">
            Select a supervisor for {rows[data.seats.length].name.trim() || "the new hire"}. Reports to <b>{rows[data.seats.length].lead}</b>.
          </p>}
          <DepartmentBoard data={data} supervisor={additional===1 && !busy ? {
            selected:rows[data.seats.length].lead,
            choose:(name)=>edit(rows.map((r,i)=>i===data.seats.length?{...r,lead:name,suggestLead:false}:r))
          }:undefined}/>
        </aside>}
        <section>
          <h2>{hiring ? "Hiring proposal" : "Design team"}</h2>
          {hiring && additional===1 && <div className="proposalBadge">
            <Face index={data.people.length+data.former.length}/>
            <div><strong>{rows[data.seats.length].name.trim() || "New team member"}</strong>
              <span>{rows[data.seats.length].specialty || "Custom role"} · Draft</span>
            </div>
          </div>}
          {hiring && (
            <>
              <button onClick={() => quick(false)}>
                Show whole team and manager options
              </button>
            </>
          )}
          {!hiring && (
            <>
              <p>
                Describe your team, choose a starting point or edit the people
                below. A blank department keeps things flat.
              </p>
              <textarea
                placeholder="Give our bakery a pastry team and a delivery lead…"
                aria-label="Describe your team"
                value={text}
                onChange={(e) => write(e.target.value)}
                maxLength={1500}
              />
              {(research.length > 0 || source) && !data.localChatOnly && !data.publicPages.sample && (
                <div style={{display:"grid", gap:8, minWidth:0, marginBlock:12}}>
                  <label>Use {boss}’s public research (optional)
                    <select style={{width:"100%", minWidth:0}} disabled={busy}
                      value={source?.message ?? ""}
                      onChange={e => setSource(e.target.value ? {message:e.target.value, lines:[]} : undefined)}>
                      <option value="">No research attached</option>
                      {research.map(m => <option key={m.id} value={m.id}>
                        {m.question.slice("Research from ".length)} · {new Date(m.at).toLocaleString()}
                      </option>)}
                    </select>
                  </label>
                  {chosen?.research && source && <EvidencePicker key={chosen.id} forHiring
                    lines={chosen.research.evidence} selected={source.lines} disabled={busy}
                    fits={lines => !!sharedPageLines(chosen, lines, urls)}
                    change={lines => setSource({message:chosen.id, lines})}/>}
                  {source && !preview && <p role="status">{chosen ? "Check the public lines to include or choose no research." : "Research unavailable. Remove it to continue."}</p>}
                  {source && <button type="button" disabled={busy} onClick={()=>setSource(undefined)}>Remove research</button>}
                </div>
              )}
              <button
                className="btn"
                disabled={busy || !text.trim() || (!!source && !preview)}
                onClick={async () => {
                  if (bossBudget.reason) {
                    const updated = await send();
                    const updatedBossBudget = (
                      updated?.defaults[managerPerson.id]?.model || ""
                    ).startsWith("agy-")
                      ? (updated?.agyBudget ?? updated?.budget)
                      : (updated?.codexBudget ?? updated?.budget);
                    if (updatedBossBudget?.reason) open(4);
                    return;
                  }
                  if (
                    JSON.stringify(rows) !== JSON.stringify(data.seats) &&
                    !confirm(
                      "Replace the unsaved proposal with a manager draft? Your current team stays unchanged.",
                    )
                  )
                    return;
                  const v = await send({
                    kind: "suggest",
                    ...(source && preview ? { source: {...source, preview} } : {}),
                    text,
                    id: crypto.randomUUID(),
                  });
                  if (v && v.teamRevision !== data.teamRevision)
                    warn(
                      "The roster changed while the manager was drafting. Reload Team and try again.",
                    );
                  else if (v) edit(v.seats);
                }}
              >
                {busy
                  ? "Working…"
                  : bossBudget.reason
                    ? "Check availability & review limits"
                    : "Ask " + boss + " for a draft · 1 run"}
              </button>
              {bossBudget.reason && (
                <div className="pause" role="status">
                  <strong>{boss} can’t draft a team yet.</strong>{" "}
                  {bossBudget.reason}{" "}
                  {bossBudget.nextCheck > 0 &&
                    "Next check " +
                      new Date(bossBudget.nextCheck).toLocaleString() +
                      "."}
                  <small>
                    Your draft is saved in this tab. You can edit the team below
                    for free or review AI capacity in Runner and return to
                    Team.
                  </small>
                </div>
              )}
              <button
                onClick={() =>
                  edit(
                    rows.map((s) => ({
                      ...s,
                      suggestLead: false,
                      department: "",
                      lead: boss,
                    })),
                  )
                }
              >
                Flat team
              </button>
              <button
                onClick={() =>
                  edit(
                    rows.map((s, i) => ({
                      ...s,
                      suggestLead: false,
                      department: i % 2 ? "Delivery" : "Planning",
                      lead: i > 1 ? rows[i % 2].name : boss,
                    })),
                  )
                }
              >
                Two departments
              </button>
              <button
                onClick={() =>
                  edit(
                    rows.map((s, i) => ({
                      ...s,
                      suggestLead: false,
                      department: "Studio",
                      lead: i ? rows[0].name : boss,
                    })),
                  )
                }
              >
                Studio with a lead
              </button>
            </>
          )}
          <datalist id="hire-departments">
            {data.departments.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          {rows.map((s, i) =>
            hiring && i < data.seats.length ? null : (
              <article
                className={
                  i >= data.seats.length ? "seat proposedSeat" : "seat"
                }
                key={i}
              >
                {(["name", "specialty", "department", "lead"] as const).map(
                  (k) => {
                    const invalidField =
                      (k === "name" &&
                        i >= data.seats.length &&
                        (!names[i + 1] ||
                          names.filter((n) => n === names[i + 1]).length >
                            1)) ||
                      (k === "specialty" && s.specialty.trim().length < 2) ||
                      (k === "lead" &&
                        (missingLead(s) ||
                          reporting.issue.startsWith(
                            "Check Reports to for " + s.name.trim() + ".",
                          )));
                    const field = {
                      "aria-invalid": invalidField || undefined,
                      "aria-describedby": invalidField ? "teamProposalIssue" : undefined,
                      value: s[k],
                      onChange: (
                        e: React.ChangeEvent<
                          HTMLInputElement | HTMLSelectElement
                        >,
                      ) =>
                        edit(
                          rows.map((a, j) =>
                            i === j
                              ? {
                                  ...a,
                                  [k]: e.target.value,
                                  ...(k === "lead"
                                    ? { suggestLead: false }
                                    : {}),
                                  ...(k === "specialty" && a.hire
                                    ? {
                                        hire: {
                                          ...a.hire,
                                          packs: a.hire.packs.filter(
                                            (key) =>
                                              presets[
                                                key as keyof typeof presets
                                              ] !==
                                              skills({
                                                role: a.role ?? "Researcher",
                                                specialty: e.target.value,
                                              }),
                                          ),
                                        },
                                      }
                                    : {}),
                                }
                              : k === "name" && s.name && a.lead === s.name
                                ? { ...a, lead: e.target.value }
                                : a,
                          ),
                        ),
                    };
                    return (
                      <label key={k}>
                        {
                          {
                            name: "Employee",
                            specialty: "Specialty or role",
                            department: "Department",
                            lead: "Reports to",
                          }[k]
                        }
                        {k === "lead" ? (
                          <select aria-label="Reports to" {...field}>
                            {missingLead(s)&&<option value={s.lead} disabled>Choose a current supervisor</option>}
                            {[
                              boss,
                              ...rows
                                .filter((a) => a !== s && a.name)
                                .map((a) => a.name),
                            ].map((n, j) => (
                              <option key={j}>{n}</option>
                            ))}
                          </select>
                        ) : (
                          <input
                            {...field}
                            maxLength={42}
                            list={
                              k === "department"
                                ? "hire-departments"
                                : undefined
                            }
                            disabled={
                              (k === "name" && i < data.seats.length) ||
                              (k === "specialty" && s.role === "Reviewer")
                            }
                          />
                        )}
                      </label>
                    );
                  },
                )}
                {i >= data.seats.length && suggested(s.department) && (
                  <small>
                    Department lead · {suggested(s.department)}. Choose another
                    supervisor under Reports to if needed.
                  </small>
                )}
                {i >= data.seats.length && (
                  <HireProposal
                    options={data.access.choices}
                    seat={s}
                    change={(patch) =>
                      edit(
                        rows.map((row, j) =>
                          i === j ? { ...row, ...patch } : row,
                        ),
                      )
                    }
                  >
                    <HireSettings
                      models={data.models}
                      value={s.settings}
                      update={(settings) =>
                        edit(
                          rows.map((row, j) =>
                            j === i ? { ...row, settings } : row,
                          ),
                        )
                      }
                    />
                  </HireProposal>
                )}
                {i >= data.seats.length && (
                  <button
                    onClick={() =>
                      edit(
                        rows
                          .filter((a) => a !== s)
                          .map((a) =>
                            a.lead === s.name ? { ...a, lead: boss } : a,
                          ),
                      )
                    }
                  >
                    Remove draft
                  </button>
                )}
              </article>
            ),
          )}
          <div className="hireSummary">
            <strong>
              {additional} new {additional === 1 ? "hire" : "hires"} · {count}{" "}
              of {maxTeam} seats
            </strong>
            <small>
              {data.temporarySeats > 0
                ? data.temporarySeats + " temporary seats included. "
                : ""}
              {count > data.teamLimit
                ? "Approval raises the office seat limit from " +
                  data.teamLimit +
                  " to " +
                  count +
                  ". "
                : ""}
              {rows.some((s) => s.requests?.length) &&
                "Review requested access in Extensions after hiring. "}
              No work starts on approval. No extra permissions are granted.
            </small>
            {additional > 0 && (
              <HireReview
                hires={rows.slice(data.seats.length)}
                paths={reporting.paths}
                choices={data.access.choices}
                blocked={budget.reason || ""}
              />
            )}
            {error && <p role="alert">{error}</p>}
            <button
              disabled={count >= maxTeam || busy}
              onClick={() => edit([...rows, newSeat])}
            >
              + New person
            </button>
          </div>
          <div className="proposalActions">
            {issue && <small id="teamProposalIssue" role="status">{issue}</small>}
            <button
              className="btn"
              disabled={busy || !!issue || (hiring && !additional)}
              onClick={() => {warn("");review(true)}}
            >
              {hiring ? "Review hire" + (additional>1?"s":"") : "Review team changes"}
            </button>
            <button disabled={busy} onClick={keepDraft}>Keep as draft</button>
            <button disabled={busy} onClick={closeDraft}>
              Discard
            </button>
          </div>
        </section>
      </div>
    );
  }
  const messages=(
          <Conversation
            office={office}
            open={open}
            desk={data}
            key={office + "-" + person.id}
            person={person}
            chat={chat}
            requestRoute={mode===11?{token:selection?.person===person.id?selection.token:undefined,select:token=>pickRequest({person:person.id,token})}:undefined}
            send={send}
            blocked={budget.reason}
            nextCheck={budget.nextCheck}
            recovery={recovery}
            busy={busy || stale}
            capacity={() => open(4)}
          />
  );
  const actions=<>
            {person.role !== "Reviewer" && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  beginChatWork(
                    office,
                    person,
                    chat.drafts[person.id] || "",
                    open,
                  );
                }}
              >
                Assign work
              </button>
            )}
            {person.role === "Manager" && (
              <button
                onClick={() => {
                  sessionStorage.setItem(
                    "design-" + office,
                    chat.drafts[person.id] || "",
                  );
                  open(3);
                }}
              >
                Design my team
              </button>
            )}
            <PersonProjects
              key={person.id}
              office={office}
              projects={data.projects.filter((x) => involved(x, person.id))}
              name={id=>data.people.find(x=>x.id===id)?.name ?? "Former employee"}
              person={person.id}
            />
  </>;
  return <div className={mode===11?"workspace inboxWorkspace":"workspace"}>
  {error&&<p role="alert">{error}</p>}
  {mode===11?<InboxDesk refresh={()=>void send()} brief={()=>beginChatWork(office,person,"",open)} slot={slot} desk={data} office={office} person={person} open={open} busy={busy || stale} select={token=>pickRequest({person:person.id,token})} choose={id=>{
    const link=(id:string)=>new URLSearchParams({person:id}).toString();
    visitDesk(link(person.id),link(id));
    sessionStorage.setItem("chat-"+office,id);
    pickRequest(undefined);
    write("");
  }}>{messages}<details className="otherActions"><summary>Tasks & team</summary>{actions}</details></InboxDesk>:<section>
    <div className="chatHeader"><Face index={person.portrait}/><div><h2>{person.name}</h2>
    {person.profile.pronouns&&<small>{person.profile.pronouns}</small>}<small>CEO · Reports to you</small></div></div>
    {managerSection()==="tasks"?<div className="managerTasks">{actions}</div>:messages}
  </section>}
  </div>
}
