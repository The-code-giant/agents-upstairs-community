import { TeamBoard, emptyFilters } from "./TeamBoard";
import { ArtifactsPanel } from "./ArtifactsPanel";
import { Columns3, FolderCode, List } from "lucide-react";
import { guidance } from "../knowledge/guidance.ts";
import { correctionLabel } from "../knowledge/correctionLabel.ts";
import {assignmentCapacity} from "./assignmentCapacity";
import {CapacityGuide} from "../team/CapacityGuide";
import {backupText} from "../recovery/backupStatus";
import {AdvanceBackup,approveBackup} from "../execution/AdvanceBackup";
import { ReplacementSuggestions } from "../team/ReplacementSuggestions";
import { api } from "../api";
import { goalDue } from "../operations/reviewRules";
import {LessonReview} from "../knowledge/LessonReview";
import {correctionCost} from "./taskScope";
import {AddProjectTask} from "./AddProjectTask";
import {AuditExample} from "../research/AuditExample";
import {ReferenceFormat} from "../reports/MonthlyChart";
import {useImpactReview} from "../knowledge/ImpactReview";
import { ReplyText } from "../research/ReplyMarkdown";
import {ProjectTitle,Findings,useReviewWidth,workTitle} from "./WorkReview";
import {TaskDeadline, displayTime} from "./TaskDeadline";
import { managerReviewed } from "./taskHandoff";
import { managerOwnsProject } from "./taskScope";
import {WorkIndex,ProjectList,BackToTasks,BriefPreview,ReviewDecision,ReviewShortcuts} from "./WorkIndex";
import { visitInbox, workspacePath } from "../app/routes";
import {MemoryReceipt} from "../knowledge/MemoryReceipt";
import {reportingPaths} from "../team/reportingPaths";
import {readAllowance} from "../research/readAllowance";
import {AssignmentPath, PlanningPath} from "./AssignmentPath";
import {DraftComparison} from "./DraftComparison";
import {ProjectSpace, OpenManagerChat} from "./ProjectSpace";
import {
  MilestoneControl,
  MilestoneFields,
  readCheckpoint,
} from "./MilestoneControl";
import { parseWork, visitWork, sampleAuditRoute } from "./workLinks";
import { CopyWorkLink, TaskLink } from "./TaskLinks";
import { OwnerAnswer } from "./ProjectRequests";
import { CompanyGoals, GoalLinks } from "../operations/CompanyGoals";
import "../operations/companyGoals.css";
import { OngoingGoalPanel } from "../operations/OngoingGoalPanel";
import { needsOutcome } from "../team/specialties";
import {
  DocumentPicker,
  PrivateReview,
  type Selection,
} from "../research/PrivateDocument";
import { matches } from "../extensions/permissionMatch";
import { ProjectChecklist } from "./ProjectChecklist";
import { ChecklistChoice } from "../extensions/ChecklistChoice";
import { ProjectActivity, TicketThread } from "./ProjectActivity";
import { AssignmentSettings, readStages, RunTrail } from "./AssignmentSettings";
import { classifyBrief } from "../operations/objectiveKinds";
import { RunOptions, choices } from "../execution/RunOptions";
import { useEffect, useState, useRef, useLayoutEffect } from "react";
import { ReadSetup, ReadResults, ResumeReads, emptyReads } from "../research/ReadPanel";
import type { OfficeService } from "../../server/operations/officeService";
import type { Office } from "../contracts";
import { useRunIncrease } from "../execution/RunIncrease";
import { PlanReview } from "./PlanReview";
type View = ReturnType<OfficeService["view"]>;
type Props = {
  open: (n: number) => void;
  data: View;
  send: (a: object) => Promise<View | undefined>;
  office: Office;
  busy: boolean;
  decisions: boolean;
};
function Intervene({
  project: p,
  send,
  busy,
  actor,
}: {
  project: View["projects"][number];
  send: Props["send"];
  busy: boolean;
  actor: string;
}) {
  const [text, write] = useState("");
  const [editing, begin] = useState(p.revision);
  const active = ["Planning", "Assigned", "Review"].includes(p.state);
  const stale = !!text && editing !== p.revision;
  if (!active && !text) return null;
  const restricted = p.document?.state === "Approved";
  const noRoom =
    p.used +
      (p.reads?.some((t) => !t.result)
        ? (p.readStatus?.reduce((n, x, i) => n + (p.reads?.[i]?.result ? 0 : x.attempts), 0) ?? 0)
        : p.quotaWait?.attempts ?? Number(p.running)) >=
    p.limit;
  const researching = p.reads?.some((t) => !t.result);
  const next = researching
    ? "The writer will receive your note after all reads."
    : p.state === "Assigned"
      ? "The next reviewer will get your note with this draft."
      : "The current decision will be set aside. The same person will reconsider with your note.";
  async function act(op: "pause" | "queue" | "replace") {
    if (
      await send({
        kind: "change",
        id: p.id,
        revision: p.revision,
        op,
        queuedAt: p.afterStep?.at,
        text: op === "pause" ? undefined : text.trim(),
      })
    )
      write("");
  }
  return (
    <div className="ownerControl" role="group" aria-label="Project controls">
      {stale && (
        <div role="status">
          <strong>The step changed while you were typing.</strong>
          <p>
            Your instructions are still unsent.{" "}
            {active
              ? "Check the new assignment before continuing."
              : "Copy them into project feedback if needed."}
          </p>
          <textarea readOnly aria-label="Unsent instructions" value={text} />
          {active && (
            <button type="button" onClick={() => begin(p.revision)}>
              Use for current step
            </button>
          )}
          <button type="button" onClick={() => write("")}>
            Discard note
          </button>
        </div>
      )}
      {active && (
        <>
          <div className="ownerActions">
            <button
              type="button"
              disabled={busy}
              onClick={() => void act("pause")}
            >
              Pause project
            </button>
            {p.afterStep && (
              <strong role="status">Note queued for the next step</strong>
            )}
          </div>
          {p.afterStep && <p>{p.afterStep.text}</p>}
          {p.managerPermission && (
            <small>
              Changing instructions or pausing cancels this project’s pending
              checklist installation.
            </small>
          )}
          {stale ? null : restricted ? (
            <small>
              Pausing ends private access. Review the private draft before
              sharing new directions.
            </small>
          ) : (
            <details>
              <summary>Change instructions</summary>
              <label>
                Instructions for this project
                <textarea
                  value={text}
                  onChange={(e) => {
                    begin(p.revision);
                    write(e.target.value);
                  }}
                  maxLength={1500}
                  rows={3}
                  placeholder="What should the team change?"
                />
              </label>
              {p.running && !p.afterStep && (
                <div>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || !text.trim()}
                    onClick={() => void act("queue")}
                  >
                    Queue for next step
                  </button>
                  <small>
                    {next}{" "}
                    {noRoom &&
                      "You will need to approve more runs to continue."}
                  </small>
                </div>
              )}
              <div>
                <button
                  type="button"
                  disabled={busy || !text.trim() || noRoom}
                  onClick={() => void act("replace")}
                >
                  Replace instructions now
                </button>
                <small>
                  {noRoom
                    ? "No spare runs. Pause to review your allowance."
                    : researching
                      ? "Stop unfinished reads and retry them with the original questions. This replaces directions to the writer."
                      : "Restart this step with " +
                        actor +
                        ". Earlier owner instructions are replaced. Finished drafts and the run limit stay in place."}
                </small>
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}
export function ProjectBoard({
  open,
  data,
  send,
  office,
  busy,
  decisions,
}: Props) {
  const reviewSplit=useReviewWidth();
  const [testing, testBackup]=useState(false);
  const [backupError,reportBackup]=useState("");
  const editVersion=useRef(0);
  const key = "assign-" + office;
  const fromGoals = decisions && location.search === "?review=goals";
  const [selectedGoal, showGoal] = useState(() => fromGoals
    ? data.outcomes.goals.find(g=>goalDue(g,data.outcomes.today))?.id ?? ""
    : "");
  const cleared = fromGoals && !data.outcomes.goals.some(g=>goalDue(g,data.outcomes.today));
  const [companyGoal, associate] = useState<{ id: string; version: number }>();
  const possible = data.outcomes.goals.filter(
    (g) => g.status === "Active" && !g.missing,
  );
  const staleGoal =
    !!companyGoal &&
    !possible.some(
      (g) => g.id === companyGoal.id && g.version === companyGoal.version,
    );
  const goalsDisclosure = useRef<HTMLDetailsElement>(null);
  const inspectGoal = (id: string) => {
    if (goalsDisclosure.current) goalsDisclosure.current.open = true;
    showGoal(id);
    requestAnimationFrame(() =>
      document
        .getElementById("companyGoals")
        ?.scrollIntoView({ block: "start" }),
    );
  };
  const { people, budget } = data;
  const [revisionWorker, setRevisionWorker] = useState<{key:string; id:string}>();
  const projects = data.projects.filter(
    (p) =>
      !decisions ||
      p.recoveryHeld || p.checkpointWaiting ||
      p.waitingFor ||
      p.overdue ||
      p.lateTasks > 0 ||
      p.state === "Needs input" ||
      (p.state === "Ready" && !managerOwnsProject(p)),
  );
  const [brief, clearBrief] = useState<
    { success: string; due: string; limit: number } | undefined
  >(() => {
    if (decisions) return;
    try {
      return JSON.parse(sessionStorage.getItem("new-" + office) || "null")
        ?.brief;
    } catch {
      return;
    }
  });
  const [planFirst, setPlanFirst] = useState(
    () => sessionStorage.getItem(key + "-plan") === "yes",
  );
  function previewPlan(value: boolean) {
    setPlanFirst(value);
    if (value) sessionStorage.setItem(key + "-plan", "yes");
    else sessionStorage.removeItem(key + "-plan");
  }
  const [followUp, nameResult] = useState("");
  const [success, define] = useState(brief?.success ?? "");
  const [origin, link] = useState<View["projects"][number]["origin"]>(() => {
    const raw = sessionStorage.getItem("new-" + office);
    if (!raw || raw === "yes") return;
    try {
      const v = JSON.parse(raw);
      if (typeof v?.person === "string")
        return { person: v.person, message: v.message };
    } catch {
      return;
    }
  });
  const destination = people.find((x) => x.id === origin?.person);
  const [documentSelection, selectDocument] = useState<Selection | null>();
  const [reading, setReading] = useState(false);
  const [attachment, attach] = useState("");
  const [parallel, split] = useState(false);
  const [reads, setReads] = useState(emptyReads);
  const [selected, pick] = useState(
    sessionStorage.getItem("project-" + office) || "",
  );
  const [goal, write] = useState(sessionStorage.getItem(key) || "");
  const [employee, choose] = useState(
    sessionStorage.getItem(key + "-person") || "",
  );
  const [managerToken, permit] = useState("");
  const policy = data.managerPermissions.find((x) => x.token === managerToken);
  const [loanHash, selectLoan] = useState("");
  const [approvedLoan, approveLoan] = useState("");
  const loans = data.loanChoices.filter(
    (x) =>
      !data.checklists.some((c) => c.employee === employee && c.id === x.id),
  );
  const loan = loans.find((x) => x.hash === loanHash);
  const [limit, cap] = useState(brief?.limit ?? (data.limitsOff ? 20 : 5));
  const [skills, enableSkills] = useState(false);
  const [research, setResearch] = useState(false);
  const planConflict =
    planFirst &&
    !!(
      employee ||
      skills ||
      loanHash ||
      managerToken ||
      parallel ||
      documentSelection ||
      followUp.trim() ||
      limit < 3
    );
  const reviewNames = parallel
    ? reportingPaths(data.seats, people.find(e => e.role === "Manager")?.name ?? "")
        .paths.get(people.find(e => e.id === employee)?.name ?? "") ?? []
    : [];
  const minimumReads = readAllowance(reads.length, reviewNames);
  const estimate=assignmentCapacity(data.seats,data.people,employee,{readers:parallel?reads.length:0,followUp:!!followUp.trim(),planFirst,privateFile:documentSelection!==undefined});
  const limits = new Set([2, 3, 5, 8, 12, 20, limit]);
  if (parallel && minimumReads <= 20) limits.add(minimumReads);
  const needsReview =
    planConflict ||
    staleGoal ||
    (!!origin && needsOutcome(goal)) ||
    (parallel &&
      (!attachment.trim() ||
        limit < minimumReads ||
        reads.some((t) => t.question.trim().length < 3) ||
        new Set(
          reads.map((t) =>
            t.question.trim().toLowerCase().replace(/\s+/g, " "),
          ),
        ).size !== reads.length ||
        new Set([employee, ...reads.map((t) => t.employee)]).size !== reads.length + 1 ||
        [employee, ...reads.map((t) => t.employee)].some(
          (id) => !people.some((e) => e.id === id && e.role === "Researcher"),
        ))) ||
    (!!origin && !destination) ||
    reading ||
    documentSelection === null ||
    (!!documentSelection &&
      (!!attachment || documentSelection.employee !== employee)) ||
    (!!managerToken && (!policy || !matches(policy, goal))) ||
    (!!loanHash && (!loan || approvedLoan !== loanHash));
  function resetLoan(hash = "") {
    selectLoan(hash);
    approveLoan("");
  }
  const [checklist, pin] = useState<string>();
  const normalized = useRef<string | undefined>(undefined);
  const sample = !decisions && data.auditExampleAvailable ? sampleAuditRoute(location.search) : undefined;
  const board = !decisions && location.search === "?board=team";
  const artifactsView = !decisions && location.search === "?board=artifacts";
  const [filters, filterBoard] = useState(emptyFilters);
  const target = decisions || board || artifactsView ? undefined : parseWork(sample?.underlying ?? location.search);
  const [creating, create] = useState(
    !decisions &&
      !board && !artifactsView && !target &&
      (!projects.length || !!goal || !!sessionStorage.getItem("new-" + office)),
  );
  useEffect(() => {
    if (decisions || board || artifactsView || target) {
      create(false);
    }
  }, [decisions, board, artifactsView, target?.project, target?.ticket, target?.question]);
  const canResearch = creating && !employee && !origin && !planFirst && !parallel && !documentSelection &&
    !attachment && !skills && !managerToken && !loanHash && !companyGoal && !followUp.trim() && limit >= 3;
  useEffect(()=>{ if(!canResearch) setResearch(false); },[canResearch]);
  const name = (id: string) =>
    people.find((e) => e.id === id)?.name ||
    (id.includes("-") ? "Former employee" : id);
  const projectId = target?.project;
  const ticket = target?.ticket;
  const question = target?.question;
  const candidate = target
    ? projects.find((x) => x.id === projectId)
    : projects.find((x) => x.id === selected) || projects[0];
  const unavailable =
    !!target &&
    (!candidate ||
      (!!question && (candidate.state!=="Needs input" || candidate.question?.id!==question)) ||
      (!!ticket && !candidate.tickets.some((t) => t.id === ticket)));
  const p = unavailable || board || artifactsView ? undefined : candidate;
  const impact=useImpactReview(p,data,send,busy);
  type Note={revision:number; text:string};
  const [notes, setNotes] = useState<Record<string,Note|undefined>>({});
  const [inspection, inspect] = useState<{project:string; ticket:string}>();
  const requestedTask=decisions&&inspection?.project===p?.id?inspection?.ticket:ticket;
  const activeTask=p?.tickets.find(t=>t.id===requestedTask)??p?.tickets.at(-1);
  function openEvidence(id:string){
    if(!p)return;
    if(!decisions&&ticket!==id){visitWork(office,p.id,id);return}
    if(decisions){inspect({project:p.id,ticket:id});return}
    focusEvidence(id);
  }
  function focusEvidence(id:string){
    const el=document.getElementById("ticket-"+id);
    el?.focus({preventScroll:true});
    el?.scrollIntoView({block:"start"});
  }
  useLayoutEffect(()=>{
    if(decisions && inspection?.project===p?.id && inspection)focusEvidence(inspection.ticket);
  },[inspection]);
  const correctionIndex = p?.reviewDigest && activeTask ? p.tickets.indexOf(activeTask) : (p?.revisionStart ?? -1);
  const t = p?.tickets[correctionIndex];
  const noteKey = JSON.stringify([p?.id,t?.id]);
  const draftNote=p?notes[noteKey]:undefined;
  function setNote(value:Note|undefined) {
    if(p)setNotes(prior=>({...prior,[noteKey]:value}));
  }
  const changedNote=!!draftNote?.text.trim()&&draftNote.revision!==p?.revision;
  const allowance = useRunIncrease(p?.proposal ? undefined : p);
  useEffect(() => {
    if (decisions || !p || sample) return;
    sessionStorage.setItem("project-" + office, p.id);
    if (!target) {
      if (!creating) {
        normalized.current = p.id;
        visitWork(office, p.id, undefined, true);
      }
      return;
    }
  }, [office, decisions, p?.id, projectId, creating, !!sample]);
  useLayoutEffect(() => {
    if (decisions || !p || !projectId) return;
    if (normalized.current === projectId && !ticket && !question) {
      normalized.current = undefined;
      return;
    }
    normalized.current = undefined;
    // Move focus as the route commits, before a subsequent keypress can be diverted.
    const targetId = question
      ? "question-" + question
      : ticket
        ? "ticket-" + ticket
        : p.managerCorrection
          ? "correction-" + p.id
          : "goalProject";
    const el = document.getElementById(targetId);
    if (el?.contains(document.activeElement) && document.activeElement !== el)
      return;
    el?.focus({ preventScroll: true });
    if (targetId === "goalProject") {
      window.scrollTo(0, 0);
    } else {
      el?.scrollIntoView({ block: "start" });
    }
  }, [office, decisions, p?.id, projectId, ticket,question]);
  const deferred =
    ticket && candidate?.queuedRevisions?.find((x) => x.id === ticket);
  if (unavailable && deferred && candidate)
    return (
      <section className="workUnavailable" role="status">
        <h2>
          {candidate.state === "Canceled"
            ? "Task canceled"
            : "Waiting for an earlier revision"}
        </h2>
        <h3>{deferred.task}</h3>
        <p>
          {candidate.state === "Canceled"
            ? "This project was canceled before the task could reopen."
            : "This task is on hold. Its previous output is out of date. Use this same link when the task reopens."}
        </p>
        <TicketThread
          project={candidate}
          name={name}
          ticket={deferred.id}
          selected
        />
        <TaskLink office={office} project={candidate.id}>
          Open this project
        </TaskLink>
      </section>
    );
  if (unavailable)
    return (
      <section className="workUnavailable" role="alert">
        <h2>{question ? "Question no longer available" : ticket ? "Task unavailable" : "Project unavailable"}</h2>
        <p>
          This link doesn’t match current work in this company. Check the
          address or choose another project.
        </p>
        {candidate && (ticket || question) && (
          <TaskLink office={office} project={candidate.id}>
            Open this project
          </TaskLink>
        )}
        <button
          type="button"
          className="btn"
          onClick={() => visitWork(office, undefined, undefined, true)}
        >
          Browse Work
        </button>
      </section>
    );
  const workers = people.filter(
    (e) => e.role === "Researcher" && !e.availability.held,
  );
  const options = workers.map((e) => (
    <option key={e.id} value={e.id}>
      {e.name} · {e.specialty || e.role}
    </option>
  ));
  const goalPanel = (
    <>
      {cleared && <p role="status">No company goals need review now.</p>}
      <CompanyGoals
        key={selectedGoal}
        data={data}
        busy={busy}
        send={send}
        selected={selectedGoal}
        select={showGoal}
        project={(id, ticket) => visitWork(office, id, ticket)}
      />
    </>
  );
  if (decisions && !projects.length)
    return fromGoals || data.outcomes.goals.some(g=>goalDue(g,data.outcomes.today)) || selectedGoal ? goalPanel : null;

  const relay = p && !p.memory.stale && !p.recoveryHeld && !p.checkpointWaiting ? guidance(p) : undefined;
  const pendingReads = p?.reads?.filter((x) => !x.result).length ?? 0;
  const readIncrease =
    pendingReads && p ? Math.max(0, p.used + readAllowance(pendingReads,p.tickets[0]?.reviewRoute) - p.limit) : 0;
  const projectBudget = p
    ? (p.effective?.model || "").startsWith("agy-")
      ? (data.agyBudget ?? budget)
      : (data.codexBudget ?? budget)
    : budget;
  const starterId =
    employee || people.find((e) => e.role === "Manager")?.id || "";
  const draftBudget = (data.defaults[starterId]?.model || "").startsWith("agy-")
    ? (data.agyBudget ?? budget)
    : (data.codexBudget ?? budget);
  const paused =
    projectBudget.reason &&
    !p?.running &&
    ["Planning", "Review", "Assigned"].includes(p?.state ?? "");
  const returns = p?.reviewPause
    ? p.log.filter((e) => e.returned && e.ticket === p.reviewPause?.ticket)
    : [];
  const workerKey = JSON.stringify([p?.id, p?.revision, t?.id, !!p?.handoffRequired, !!p?.reviewPause]);
  const chosen = revisionWorker?.key === workerKey ? revisionWorker.id : p?.handoffRequired ? undefined : t?.employee;
  const available = workers.filter(w => !p?.reads || correctionIndex !== 0 ||
    !p.reads.some(x => x.employee === w.id));
  const writer = available.find(w => w.id === chosen) ?? (p?.handoffRequired ? undefined : available[0]);
  const required = 1 + (p?.reviewPause && writer
    ? reportingPaths(data.seats, name(p.manager)).paths.get(writer.name)?.length ?? 1
    : 1);
  const correction = p?.reviewDigest && writer && t
    ? correctionCost(p,correctionIndex,reportingPaths(data.seats,name(p.manager)).paths.get(writer.name)?.length ?? 1)
    : undefined;
  const extra =
    p?.reviewPause && p.limit - p.used < required ? Math.min(3, 20 - p.limit) : 0;
  const ceiling = !!p?.reviewPause && p.limit - p.used + extra < required;
  const category = classifyBrief(goal.trim(),attachment.trim()?[attachment]:[]);
  const scores = data.comparisons[employee];
  const suggestion = !data.localChatOnly && !planFirst && !parallel && !documentSelection &&
    !managerToken && !loan && !skills && !origin && !success.trim() && !followUp.trim() && category && scores
      ? category==="short" ? scores : scores[category]
      : undefined;
  const byGoal=data.lessons.filter(l=>l.usable && l.goal===goal.trim() && (!employee||employee===l.employee||people.some(e=>e.id===employee&&e.role==="Manager")));
  const lessons=byGoal.filter(l=>(l.success??"")===success.trim()&&(l.followUp??"")===followUp.trim() && (!employee || people.some(e=>e.id===employee&&e.role==="Manager") || (l.task===goal.trim()&&l.criteria===(success.trim()||"Deliver the requested result with supporting evidence and gaps."))));
  const done = ["Complete", "Canceled"].includes(p?.state ?? "");
  return (
    <>
      {impact.dialog}
      {decisions && goalPanel}
      <div className="projectHeading">
        <h2>{decisions ? "Your team needs you" : creating ? "New project" : board ? "Team board" : artifactsView ? "Artifacts" : "Projects"}</h2>
        {!decisions && !creating && <div className="kbSwitch" role="group" aria-label="Work view">
          <button aria-pressed={!board && !artifactsView} onClick={()=>{if(board || artifactsView) visitWork(office,candidate?.id)}}><List size={16}/> Projects</button>
          <button aria-pressed={board} onClick={()=>{
            if(board) return;
            history.pushState(null,"",workspacePath(office,12)+"?board=team");
            window.dispatchEvent(new PopStateEvent("popstate"));
            window.scrollTo(0,0);
          }}><Columns3 size={16}/> Team board</button>
          <button aria-pressed={artifactsView} onClick={()=>{
            if(artifactsView) return;
            history.pushState(null,"",workspacePath(office,12)+"?board=artifacts");
            window.dispatchEvent(new PopStateEvent("popstate"));
            window.scrollTo(0,0);
          }}><FolderCode size={16}/> Artifacts{data.artifacts.length > 0 && <span className="kbCount">{data.artifacts.length}</span>}</button>
        </div>}
        {!decisions && data.auditExampleAvailable && <AuditExample step={sample?.step}/>}
        {!decisions && (
          <button
            className={creating ? "closeBrief" : "btn"}
            onClick={() => {
              if (creating) {
                write("");
                choose("");
                previewPlan(false);
                define("");
                nameResult("");
                clearBrief(undefined);
                associate(undefined);
                sessionStorage.removeItem("new-" + office);
                sessionStorage.removeItem(key);
                sessionStorage.removeItem(key + "-person");
                link(undefined);
              }
              enableSkills(false);
              resetLoan();
              permit("");
              pin(undefined);
              selectDocument(undefined);
              split(false);
              setReads(emptyReads());
              create(!creating);
            }}
          >
            {creating ? "Close draft" : "+ New project"}
          </button>
        )}
      </div>
      {creating && (
        <section className="briefSheet">
          <form className="briefLayout" onChangeCapture={()=>{editVersion.current++;reportBackup("")}}
            onSubmit={async (e) => {
              e.preventDefault();
              if (needsReview || testing || busy) return;
              const form = e.currentTarget,
                source = location.href;
              const fd = new FormData(e.currentTarget);
              const id = crypto.randomUUID();
              let writerChoice;
              if(fd.has("suggestedWriter")){
                if(!suggestion?.workProof || !suggestion.alt || fd.has("automaticBackup") ||
                  fd.has("recall") || fd.get("lessonId") || Object.keys(choices(form)).length ||
                  Object.values(readStages(form)).some(value=>Object.keys(value).length)){
                  reportBackup("To use the suggestion, clear backup, saved notes and custom settings. Or uncheck the suggestion.");
                  return;
                }
                if(!window.confirm("Use "+suggestion.alt.model+" · "+suggestion.alt.effort+" effort for "+people.find(e=>e.id===employee)?.name+"’s first draft only? Reviewers keep their own settings.")) return;
                writerChoice={id,proof:suggestion.workProof,employee,goal,attachment};
              }
              let backup;
              if(fd.has("automaticBackup")){
                const info=data.draftBackup;
                const version=editVersion.current;
                const current=()=>form.isConnected&&location.href===source&&version===editVersion.current;
                if(!info || info.employee!==employee || goal.trim().length<8 || goal.trim().length>600 ||
                  planFirst || parallel || success || followUp || documentSelection || attachment || managerToken ||
                  loan || skills || origin || fd.has("recall") || fd.get("lessonId") || readCheckpoint(fd) ||
                  Object.keys(choices(form)).length || Object.values(readStages(form)).some(value=>Object.keys(value).length)){
                  reportBackup("Backup needs a single task of 8–600 characters with employee defaults. Remove extra access, checkpoints and follow-ups or turn off backup.");
                  return;
                }
                testBackup(true);
                reportBackup("");
                try{
                  backup=await approveBackup(office,info,goal,limit,current);
                  if(!backup||!current())return;
                }catch(error){
                  reportBackup(error instanceof Error?error.message:"Check the backup connection.");
                  return;
                }finally{testBackup(false)}
              }
              if (
                await send({
                  kind: "start",
                  backup,
                  publicResearch: fd.has("publicResearch") || undefined,
                  writerChoice,
                  planFirst,
                  companyGoal,
                  reads: parallel ? reads : undefined,
                  origin,
                  followUp: followUp.trim() || undefined,
                  success: success.trim() || undefined,
                  settings: choices(form),
                  routing: readStages(form),
                  document: documentSelection,
                  attachment,
                  goal,
                  id,
                  employee,
                  limit,
                  due: fd.get("due"),
                  watch: readCheckpoint(fd),
                  recall: fd.has("recall"),
                  lessonId:fd.get("lessonId")||undefined,
                  managerPermission: managerToken || undefined,
                  loan: loan
                    ? { id: loan.id, employee, hash: loan.hash, confirm: true }
                    : undefined,
                  skills,
                  checklist,
                  reviewedGrants:
                    skills && !checklist ? data.checklistDigest : undefined,
                })
              ) {
                previewPlan(false);
                define("");
                nameResult("");
                clearBrief(undefined);
                associate(undefined);
                sessionStorage.removeItem("new-" + office);
                sessionStorage.removeItem(key);
                sessionStorage.removeItem(key + "-person");
                enableSkills(false);
                resetLoan();
                permit("");
                pin(undefined);
                selectDocument(undefined);
                split(false);
                setReads(emptyReads());
                attach("");
                write("");
                choose("");
                if (form.isConnected && location.href === source)
                  visitWork(office, id);
                link(undefined);
                pick(id);
                create(false);
              }
            }}
          >
            <div className="briefFields">
            <h2>What should the team deliver?</h2>
            {origin && (
              <div className="returnNotice">
                <strong>
                  {destination
                    ? "Return updates to your chat with " + destination.name
                    : "This conversation is unavailable"}
                </strong>
                <small>
                  Only the goal and materials you choose go to the team. You’ll
                  see progress and the accepted result in this chat.
                </small>
                <button
                  type="button"
                  onClick={() => {
                    link(undefined);
                    sessionStorage.setItem("new-" + office, "yes");
                  }}
                >
                  Remove chat link
                </button>
              </div>
            )}
            <textarea
              aria-label="Project goal"
              required
              value={goal}
              maxLength={1500}
              onChange={(e) => {
                const value = e.target.value;
                write(value);
                if (value) sessionStorage.setItem(key, value);
                else sessionStorage.removeItem(key);
              }}
              placeholder="Draft a launch plan for Friday. Include risks and a timeline."
            />
            {(possible.length > 0 || companyGoal) && (
              <label>
                Supports company goal (optional)
                <select
                  value={staleGoal ? "stale" : (companyGoal?.id ?? "")}
                  onChange={(e) => {
                    const g = possible.find((x) => x.id === e.target.value);
                    associate(g ? { id: g.id, version: g.version } : undefined);
                  }}
                >
                  <option value="">Standalone project</option>
                  {staleGoal && (
                    <option disabled value="stale">
                      Goal changed · select again
                    </option>
                  )}
                  {possible.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title} · {g.owner.name}
                    </option>
                  ))}
                </select>
                {staleGoal && (
                  <small role="alert">
                    Review this goal and choose it again before starting.
                  </small>
                )}
              </label>
            )}
            {origin && needsOutcome(goal) && (
              <p role="status">Describe a deliverable before starting.</p>
            )}
            {(origin || brief || success || byGoal.some(l=>l.success)) && (
              <label>
                What counts as done?
                <textarea
                  value={success}
                  maxLength={1500}
                  onChange={(e) => define(e.target.value)}
                />
              </label>
            )}
            <div className="seat">
              <label>
                {parallel ? "Final writer" : "Who starts?"}
                <select
                  value={employee}
                  onChange={(e) => {
                    selectDocument(undefined);
                    choose(e.target.value);
                    pin(undefined);
                    enableSkills(false);
                    resetLoan();
                    permit("");
                  }}
                >
                  {!parallel && (
                    <option value="">
                      Let {people.find((e) => e.role === "Manager")?.name}{" "}
                      decide
                    </option>
                  )}
                  {options}
                </select>
              </label>
              <label>
                Target date (optional)
                <input type="date" name="due" defaultValue={brief?.due} />
              </label>
              <label>
                Maximum Codex runs
                <select value={limit} onChange={(e) => cap(+e.target.value)}>
                  {Array.from(limits).sort((a, b) => a - b).map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            </div>
            {canResearch && (
                <label>
                  <input type="checkbox" name="publicResearch" checked={research} onChange={e=>setResearch(e.target.checked)} /> Independent public research
                  <small>Allow this team to search the web, change writers and retry within the run limit. Use public details only. No saved notes, private files or connected tools.</small>
                </label>
              )}
            <CapacityGuide estimate={estimate} limit={limit} choose={cap} disabled={busy}/>
            {!parallel && <>
                {!employee && !reading && !attachment && (
                  <small>
                    {workers.length > 0
                      ? "To share selected source lines privately, choose a specialist under Who starts?"
                      : "A specialist must be available before you can share selected source lines privately."}
                  </small>
                )}
                {employee && !reading && !attachment && (
                  <DocumentPicker
                    key={office + "." + employee}
                    office={office}
                    pages={data.publicPages}
                    employee={employee}
                    name={name(employee)}
                    change={selectDocument}
                  />
                )}
                {documentSelection === null && (
                  <small>
                    Approve the selected lines or remove the document before
                    starting.
                  </small>
                )}
            </>}
            {!parallel && documentSelection === undefined && (
              <details>
                <summary>{attachment ? "Reference attached · " + attachment.length + " characters" : "Add reference material"}</summary>
                <small>
                  Text, Markdown, CSV or TSV, up to 3,000 characters. Everyone on
                  this assignment can read the excerpt through Codex.
                </small>
                <input
                  aria-label="Reference file"
                  disabled={reading}
                  type="file"
                  accept=".txt,.md,.csv,.tsv"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    if (f.size > 12000 || !/[.](txt|md|csv|tsv)$/i.test(f.name)) {
                      alert("Choose a short .txt, .md, .csv or .tsv file.");
                      return;
                    }
                    setReading(true);
                    try {
                      const body = await f.text();
                      if (body.length > 3000) {
                        alert("Paste a shorter excerpt instead.");
                        return;
                      }
                      attach(body);
                    } catch {
                      alert("Could not read the reference file.");
                    } finally {
                      setReading(false);
                    }
                  }}
                />
                <textarea
                  aria-label="Reference material"
                  disabled={reading}
                  value={attachment}
                  maxLength={3000}
                  onChange={(e) => attach(e.target.value)}
                />
                <ReferenceFormat text={attachment}/>
              </details>
            )}
            <details className="briefOptions" onInvalidCapture={e=>{e.currentTarget.open=true}}>
              <summary>
                Reviewers, follow-up and access
                <small>{[parallel && (reads.length === 3 ? "Three readers" : "Two readers"), followUp.trim() && "Follow-up", skills && "Checklists", loanHash && "Project checklist", managerToken && "Manager installation", lessons.length>0 && "Lesson available"].filter(Boolean).join(" · ")}</small>
                <small className="notesEnabled">Saved notes enabled</small>
                <small className="lessonEnabled">Lesson selected</small>
                <small className="checkpointEnabled">Checkpoint set</small>
              </summary>
            <details className="readSwitch">
              <summary>
                {followUp.trim()
                  ? "Allowed follow-up · " + followUp
                  : "One draft · Allow a separate follow-up"}
              </summary>
              <p>
                One specialist handles every step of your draft. After review,
                the manager may give a different specialist only the extra
                result you name here. This uses at least two more runs within
                your limit.
              </p>
              {workers.length < 2 && !followUp ? (
                <small>
                  Add a second specialist in Team to allow a follow-up.
                </small>
              ) : (
                <label>
                  Optional second result
                  <input
                    name="followUp"
                    value={followUp}
                    onChange={(e) => nameResult(e.target.value)}
                    maxLength={1500}
                    placeholder="For example, a launch email based on the report"
                  />
                </label>
              )}
            </details>
            {documentSelection === undefined &&
              !loanHash &&
              !skills &&
              !managerToken && (
                <div className="readSwitch">
                  <label>
                    <input
                      type="checkbox"
                      checked={parallel}
                      disabled={workers.length < 3 && !parallel}
                      onChange={(e) => {
                        split(e.target.checked);
                        if (!employee && e.target.checked)
                          choose(workers[0]?.id ?? "");
                      }}
                    />{" "}
                    Ask {reads.length === 3 ? "three" : "two"} readers to check a reference
                  </label>
                  {workers.length < 3 && (
                    <small>
                      Needs two readers and a separate writer.{" "}
                      <button type="button" onClick={() => open(3)}>
                        Open Team
                      </button>
                    </small>
                  )}
                </div>
              )}
            {parallel && (
              <ReadSetup
                people={workers}
                writer={employee}
                reviewers={reviewNames}
                reads={reads}
                update={setReads}
                attachment={attachment}
                attach={attach}
                limit={limit}
              />
            )}
            <MilestoneFields optional />
            {!parallel && (
              <>
                <label>
                  <input type="checkbox" name="recall" disabled={planFirst || research} />{" "}
                  Use relevant saved notes
                </label>
                {byGoal.length>0&&!lessons.length&&!planFirst&&!parallel&&!documentSelection&&<small>A lesson has different task or completion requirements. Check the matching assignment in Memory.</small>}
                {!!lessons.length&&!planFirst&&!parallel&&!documentSelection&&<label>
                  Reviewed lesson
                  <select key={JSON.stringify([goal,employee,success,followUp])} name="lessonId" disabled={research} defaultValue="">
                    <option value="">No lesson</option>
                    {lessons.map(l=><option key={l.id} value={l.id}>{name(l.employee)} · v{l.version} · {l.wording}</option>)}
                  </select>
                  <small>Only the original writer receives it, and only if the assigned task and criteria also match.</small>
                </label>}
                <label>
                  <input
                    type="checkbox"
                    name="skills"
                    checked={skills}
                    disabled={!!loanHash || !!managerToken}
                    onChange={(e) => {
                      enableSkills(e.target.checked);
                      pin(undefined);
                    }}
                  />{" "}
                  Match assigned checklists to each task
                </label>
                {!employee &&
                  !skills &&
                  (data.managerPermissions.length > 0 || !!managerToken) && (
                    <div className="checklistChoice">
                      <label>
                        Manager installation · optional
                        <select
                          value={managerToken}
                          onChange={(e) => permit(e.target.value)}
                        >
                          <option value="">No new access</option>
                          {managerToken && !policy && (
                            <option value={managerToken} disabled>
                              Approval changed
                            </option>
                          )}
                          {data.managerPermissions.map((x) => (
                            <option key={x.token} value={x.token}>
                              {x.title} · {x.version} for {name(x.employee)}
                            </option>
                          ))}
                        </select>
                      </label>
                      {policy ? (
                        <>
                          <strong>
                            {policy.title} for {name(policy.employee)}
                          </strong>
                          <small>
                            The manager can grant lasting access once, only when
                            assigning this person a matching task. Remove access
                            in Extensions.
                          </small>
                          {matches(policy, goal) ? (
                            <small>{matches(policy, goal)} in your goal</small>
                          ) : (
                            <span role="alert">
                              Include a relevant term from the checklist title
                              in your goal or select No new access.
                            </span>
                          )}
                        </>
                      ) : managerToken ? (
                        <span role="alert">
                          Approval changed. Choose again.
                        </span>
                      ) : (
                        <small>
                          Use a one-time approval from Extensions if this
                          project needs it.
                        </small>
                      )}
                    </div>
                  )}
                {!skills && employee && (loans.length > 0 || loanHash) && (
                  <ProjectChecklist
                    office={office}
                    key={employee}
                    name={name(employee)}
                    items={loans}
                    value={loanHash}
                    change={resetLoan}
                    approved={approvedLoan}
                    approve={approveLoan}
                  />
                )}
                {skills && (
                  <ChecklistChoice
                    project
                    items={data.checklists}
                    employee={employee}
                    task={goal}
                    disabled={busy}
                    choice={checklist}
                    choose={pin}
                  />
                )}
              </>
            )}
            </details>
            <details className="runPick">
              <summary>Model, effort and priority</summary>
              <AssignmentSettings data={data} />
            </details>
            </div>
          <BriefPreview data={data} goal={goal} employee={employee} planFirst={planFirst} parallel={parallel} limit={limit} followUp={followUp}/>
            <div className="briefActions">
            <label className="planChoice">
              <input
                type="checkbox"
                checked={planFirst}
                onChange={(e) => previewPlan(e.target.checked)}
              />
              Review the plan first
            </label>
            {planFirst ? (
              <p>
                Only the manager starts. Review the proposed task and specialist
                here or in Decisions. Saved notes stay off. No extra access is
                granted.
              </p>
            ) : (
              <p>
                You’re authorizing internal drafts and reviews. Work can resume after a restart.
              </p>
            )}
            {planConflict && (
              <p role="status">
                Let the manager decide who starts. Choose one result, at least
                three runs and no independent reads, private files or checklist
                access.
              </p>
            )}
            {suggestion?.workProof && suggestion.alt && suggestion.other && (
              <section className="writerSuggestion" key={suggestion.workProof}>
                <strong>First draft suggestion</strong>
                <span>In Runner, this option used fewer tokens per draft. Project results may differ.</span>
                <dl>
                  {[
                    {label:"Usual",settings:data.defaults[employee],score:suggestion.base},
                    {label:"Suggested",settings:suggestion.alt,score:suggestion.other},
                  ].map(({label,settings,score})=>(
                    <div key={label}>
                      <dt>{label} · {settings.model} · {settings.effort} effort</dt>
                      <dd>{score.accepted} of {score.reviews} accepted · {score.mean.toLocaleString()} tokens on average</dd>
                    </div>
                  ))}
                </dl>
                <small>Up to 30 similar briefs per option on this connection in the last 30 days.</small>
                <label>
                  <input type="checkbox" name="suggestedWriter" />
                  Use the suggestion for this draft only
                </label>
              </section>
            )}
            {data.draftBackup?.employee && data.draftBackup.employee===employee &&
              <AdvanceBackup key={employee} info={data.draftBackup}/>}
            {backupError && <p role="alert">{backupError}</p>}
            <small className="briefBudget">
              {draftBudget.unlimited ? (
                draftBudget.reason ||
                "Local daily limits are off. Project run limits still apply."
              ) : (
                <>
                  {draftBudget.slots} {draftBudget.slots===1?"run":"runs"} available now.{" "}
                  {parallel
                    ? (reads.length === 3 ? "Three" : "Two")+" reads, a draft and reviews take at least "+minimumReads+" runs."
                    : employee ? "A draft and review take at least 2 runs. Each retry uses another run." : "A manager assignment, draft and review take at least 3 runs."}{" "}
                  Each needs 24,000 tokens available. Work waits automatically
                  when daily limits are reached.
                </>
              )}
            </small>
            <button
              className="btn"
              disabled={busy || testing || needsReview || !goal.trim() || !workers.length}
            >
              {testing ? "Checking backup…" : planFirst
                ? draftBudget.reason
                  ? "Queue plan only"
                  : "Request plan only"
                : draftBudget.reason
                  ? "Queue for later"
                  : "Start project"}
            </button>
            <small role="status">
              {!workers.length ? "Add a specialist in Team first."
                : !goal.trim() ? "Enter a project goal to continue."
                : needsReview && !planConflict && (parallel || loanHash || managerToken)
                  ? "Check the selections under Reviewers, follow-up and access."
                  : ""}
            </small>
            </div>
          </form>
        </section>
      )}
      {board && !creating && <TeamBoard projects={projects} people={people} name={name}
        open={id=>visitWork(office,id)} filters={filters} change={filterBoard} hold={budget.reason || undefined}
        ongoingGoal={data.ongoingGoal}
        departments={Object.fromEntries(people.flatMap(person => {
          const seat = data.seats.find(s => s.name === person.name);
          return seat?.department ? [[person.id, seat.department]] : [];
        }))}/>}
      {artifactsView && !creating && <ArtifactsPanel office={office} artifacts={data.artifacts} verifications={data.artifactVerifications} />}
      {p && !creating && (
        <div className="wsGrid workGrid">
          <ProjectList projects={projects} selected={p.id} choose={id=>decisions?pick(id):visitWork(office,id)}/>
          <ProjectSpace correctionRuns={p.managerCorrection?.extra} reviewReturns={p.reviewReturns} key={office+":"+p.id+":"+p.manager} office={office} company={data.companyName} memoryStale={p.memory.stale} project={p.id} revision={p.revision} goal={p.goal} person={p.manager} name={name(p.manager)} decisions={decisions}>
          <section
            key={p.id}
            id="goalProject"
            tabIndex={-1}
            style={{ scrollMarginTop: 80,...reviewSplit.style }}
          >
            {reviewSplit.divider}
            <div className="workMain">
            <ProjectTitle p={p} data={data} status={p.recoveryHeld?"Recovery hold":p.memory.stale?"Check saved notes":p.checkpointWaiting
                ? "Checkpoint missed"
                : p.waitingFor
                  ? "Waiting for " + p.waitingFor
                  : paused
                    ? "Waiting for capacity"
                    : relay ? relay.label
                    : pendingReads && p.state === "Assigned"
                      ? "Independent reads"
                      : p.running
                        ? "Working · " + p.state
                        : managerReviewed(p) ? "CEO reviewed" : p.state}/>
            {relay && (p.leadConsultation || p.leadDirection) && (
              <section className="taskGuidance" aria-label="Lead guidance">
                <strong>{relay.label}</strong>
                <small>{p.state} · {name(relay.worker)} {p.leadConsultation
                  ? "asked " + name(p.manager)
                  : relay.source === "standing" ? "is following standing instructions" : "received guidance from " + name(p.manager)}</small>
                <p>{(p.leadConsultation ?? p.leadDirection)?.text}</p>
                <small>{p.waitingFor ? "Paused · waiting for " + p.waitingFor : paused ? "Paused · " + projectBudget.reason :
                  "Next · " + name(relay.responder) + (p.leadConsultation ? " decides how to proceed." :
                    p.state === "Review" ? " reviews the draft." : " finishes the plan.") + " No decision needed from you."}</small>
              </section>
            )}
            <WorkIndex addTask={!decisions && <AddProjectTask key={p.id+p.revision} p={p} name={name} busy={busy} send={send}/>} p={p} data={data} name={name} active={activeTask?.id??""} select={openEvidence}/>
            {p.memory.stale && (
              <div className="projectMemoryAlert" role="alert">
                <strong>Saved information changed</strong>
                <p>{done ? "This is a historical result. Check the notes before using it again." : "A note changed or access ended. This work can’t continue or be accepted. Start again with the original goal and review the new brief before running it."}</p>
                {!decisions && !creating && !goal && !origin && !brief && (
                  <button type="button" className="btn" disabled={busy} onClick={()=>{
                    previewPlan(false); define(""); nameResult(""); associate(undefined)
                    enableSkills(false); resetLoan(); permit(""); pin(undefined); selectDocument(undefined)
                    split(false); setReads(emptyReads()); attach(""); choose(""); cap(5)
                    write(p.goal);create(true)
                    requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>('[aria-label="Project goal"]')?.focus())
                  }}>Start a fresh brief</button>
                )}
                {decisions && <TaskLink office={office} project={p.id}>Open in Work</TaskLink>}
                {!done && <button type="button" disabled={busy} onClick={()=>{
                  if(confirm("Cancel remaining work? Existing drafts will stay visible.")) void send({kind:"change",op:"cancel",id:p.id,revision:p.revision})
                }}>Cancel project</button>}
              </div>
            )}
            <ProjectActivity project={p} name={name} budget={projectBudget} people={data.people} />
            {p.backupStatus && !decisions && (
              <div className="backupControl">
                {(!p.quotaWait || p.running) && <span role="status">{backupText[p.backupStatus]}</span>}
                {(p.backupStatus==="approved"||p.backupStatus==="checking") &&
                  <button type="button" className="btn" disabled={busy} onClick={()=>void send({kind:"withdrawBackup",id:p.id,step:p.step,approval:p.backupApproval?.id})}>
                    Withdraw backup only
                  </button>}
              </div>
            )}
            {p.localBackup && !p.running && !p.recoveryHeld && !decisions && (
              <button type="button" className="btn" onClick={()=>{
                history.pushState(null,"",workspacePath(office,4)+"?backup="+encodeURIComponent(p.id));
                window.dispatchEvent(new PopStateEvent("popstate"));
              }}>Check {p.localBackup} backup for this draft</button>
            )}
            {!!p.memory.steps.length && <details className="projectMemory" key={p.id+"-memory"}>
              <summary>Saved notes used · {p.memory.steps.length} {p.memory.steps.length===1?"step":"steps"}</summary>
              {p.memory.steps.map(step=><div key={step.event}>
                <strong>{name(step.actor)} · {step.stage}</strong>
                <MemoryReceipt key={step.statuses.join("-")} project={p.id} office={office} person={step.actor} message={step.event} statuses={step.statuses}/>
              </div>)}
            </details>}
            {!done && !p.tickets.length && p.briefing?.length ? <PlanningPath briefs={p.briefing} name={name}/> : null}
            {!p.memory.stale && <MilestoneControl
              key={p.id + "." + (p.watch?.id ?? "new")}
              p={p}
              data={data}
              busy={busy}
              send={send}
            />}
            {p.recoveryHeld && <p role="status">Held after emergency recovery. Open Run controls and check held work before releasing this project.</p>}
            {!p.memory.stale && p.waitingFor && (
              <p className="notice" role="status">
                {p.waitingFor} is paused. Open Team and resume this employee to
                continue. The assignment stays with them.
              </p>
            )}
            <div className="workLinks">
              <CopyWorkLink office={office} project={p.id} />
              {(decisions || ticket) && (
                <TaskLink office={office} project={p.id}>
                  Project overview
                </TaskLink>
              )}
            </div>
            <GoalLinks
              goals={data.outcomes.goals}
              project={p.id}
              show={inspectGoal}
            />
            {p.ongoing && (
              <p>
                Ongoing goal · Assignment {p.ongoing.slot} of{" "}
                {p.ongoing.maxAssignments ?? 2} · {p.ongoing.managerRuns ? "Manager controls runs" : "Cap "+p.limit+" runs"}
              </p>
            )}
            {p.followUp && <p>Allowed follow-up · {p.followUp}</p>}
            {p.success && <p>Done when · {p.success}</p>}
            {p.origin &&
              (people.some((x) => x.id === p.origin?.person) ? (
                <button
                  type="button"
                  className="returnLink"
                  onClick={() => {
                    sessionStorage.setItem("chat-" + office, p.origin!.person);
                    sessionStorage.setItem(
                      "return-" + office + "-" + p.origin!.person,
                      p.id,
                    );
                    open(11);
                  }}
                >
                  Back to chat with {name(p.origin.person)} ↗
                </button>
              ) : (
                <small>
                  The original teammate left. This project remains in Work.
                  <button type="button" className="returnLink" onClick={() => visitInbox(office, p.origin!.person)}>
                    View archived chat
                  </button>
                </small>
              ))}
            {p.proposal && (
              <PlanReview
                key={p.proposal.digest + ":" + p.revision}
                office={office}
                attempts={data.backupAttempts}
                info={data.draftBackup}
                p={p}
                name={name}
                send={send}
                busy={busy}
                waiting={projectBudget.reason}
              />
            )}
            {p.question && !p.memory.stale && (
              <OwnerAnswer
                key={p.id + "." + p.revision + "." + (p.reportRevision??"")}
                office={office} desk={data}
                p={p}
                name={name(p.actor)}
                busy={busy}
                send={async action => {
                  const before = location.href;
                  const next = await send(action);
                  if (next && question && before === location.href &&
                      next.projects.some(item=>item.id===p.id && item.question?.id!==question)) {
                    visitWork(office,p.id,undefined,true);
                  }
                  return next;
                }}
                blocked={projectBudget.reason}
              />
            )}
            {p.document && (
              <PrivateReview
                key={p.id + "." + p.revision}
                office={office}
                p={p}
                name={name(p.document.employee)}
                send={send}
                busy={busy}
              />
            )}
            {p.document?.state !== "Private draft" && p.loan && !done && (
              <div className="checklistChoice">
                <strong>
                  Project only · {p.loan.title} v{p.loan.version}
                </strong>
                <small>
                  {name(p.loan.employee)} ·{" "}
                  {data.loanChoices.some((x) => x.hash === p.loan?.hash)
                    ? "Expires on completion or cancellation"
                    : "Installation unavailable"}
                </small>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        "Revoke this checklist? Active work will pause. Submitted text cannot be recalled.",
                      )
                    )
                      void send({
                        kind: "change",
                        op: "revokeLoan",
                        id: p.id,
                        revision: p.revision,
                      });
                  }}
                >
                  Revoke project access
                </button>
              </div>
            )}
            {p.managerOutcome && (
              <div className="checklistChoice">
                <strong>Manager installation</strong>
                {p.managerOutcome}
              </div>
            )}
            <ReadResults project={p} name={name} />
            {!p.memory.stale && <Intervene
              key={"control-" + p.id}
              project={p}
              actor={name(p.actor)}
              send={impact.apply}
              busy={busy}
            />}
            {p.lessonIds?.length && <small>{p.receipts?.some(r=>r.memory?.some(id=>p.lessonIds?.includes(id)))?"Reviewed lesson used · See saved notes for the exact version.":done?"Selected lesson was not used.":"Lesson selected · Only a matching assignment can use it."}</small>}
            <RunTrail office={office} project={p} name={name} />
            {!done && p.modelConflict && <p className="notice" role="status">{name(p.actor)} · {p.modelConflict}</p>}
            {!done && !p.memory.stale &&
              !p.proposal &&
              !p.afterStep &&
              p.document?.state !== "Private draft" && (
                <details className="runPick" key={p.id + "-" + p.revision}>
                  <summary>
                    {p.modelConflict?"Conflict · ":data.modelPolicies[p.actor]?.locked?"Locked · ":""}
                    {p.effective.model === "default"
                      ? "Codex default"
                      : p.effective.model}{" "}
                    · {p.effective.effort} effort · {p.effective.priority}{" "}
                    priority
                  </summary>
                  {p.running ? (
                    <p>
                      This step is running. You can change settings when it
                      finishes.
                    </p>
                  ) : (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        await impact.apply({
                          kind: "change",
                          op: "settings",
                          id: p.id,
                          revision: p.revision,
                          settings: choices(e.currentTarget),
                          routing: readStages(e.currentTarget),
                        });
                      }}
                    >
                      <AssignmentSettings data={data} project={p} />
                      <button disabled={busy}>Update remaining steps</button>
                    </form>
                  )}
                </details>
              )}
            {p.attachment && !(p.websiteSelection && p.tickets.some(t=>t.output)) && (
              <details>
                <summary>Reference material</summary>
                <p>{p.attachment}</p>
              </details>
            )}

            {p.summary && <ReplyText text={p.summary} />}
            </div>
            <div className="workEvidence">
            <BackToTasks/>

            {p.tickets.length===0&&<p>Evidence will appear when the team submits a draft.</p>}
            {p.tickets.map((x,i)=>({x,i})).sort((a,b)=>Number(b.x===activeTask)-Number(a.x===activeTask)).map(({x,i}) => (
              <article
                id={"ticket-" + x.id}
                aria-label={"Task "+(i+1)+" · "+workTitle(x.task)}
                data-inspected={activeTask?.id===x.id}
                className={ticket === x.id ? "targetTicket" : undefined}
                key={x.id}
                tabIndex={-1}
                style={{ scrollMarginTop: 80 }}
              >
                <small>
                  Task {i + 1}
                  {x.dependsOn && " · Follows task " + i}
                  {x.output && " · " + workTitle(x.task)}
                </small>
                {!x.output && <h3>{workTitle(x.task)}</h3>}
                {x.output&&<Findings p={p} i={i} data={data}/>}
                {activeTask===x&&<ReviewShortcuts project={p}/>}
                {workTitle(x.task)!==x.task&&<details className="reviewBrief"><summary>Full instructions</summary><p>{x.task}</p></details>}
                <div className="workLinks">
                  {ticket !== x.id && (
                    <TaskLink office={office} project={p.id} ticket={x.id}>
                      Open task {i + 1}
                    </TaskLink>
                  )}
                  <CopyWorkLink office={office} project={p.id} ticket={x.id} />
                  {p.comparisons[i].versions.length>0 && <DraftComparison project={p} index={i} name={name}/>}
                  {x.dependsOn && (
                    <TaskLink
                      office={office}
                      project={p.id}
                      ticket={x.dependsOn}
                    >
                      Previous task
                    </TaskLink>
                  )}
                </div>
                <GoalLinks
                  goals={data.outcomes.goals}
                  project={p.id}
                  show={inspectGoal}
                />
                <p>{x.criteria}</p>
                {relay && !p.leadConsultation && !p.leadDirection && relay.ticket===x.id && (
                  <section className="taskGuidance" aria-label="Team guidance">
                    <strong>{relay.label}</strong>
                    <small>
                      {relay.source === "question" ? name(relay.worker) + " asked " + name(p.manager)
                        : relay.source === "standing" ? "Standing instructions for " + name(relay.worker)
                        : name(p.manager) + " replied to " + name(relay.worker)}
                      {relay.at !== undefined && <> · <time dateTime={new Date(relay.at).toISOString()}>{displayTime(relay.at)}</time></>}
                    </small>
                    <p>{relay.source==="question" ? p.clarification?.text : p.direction?.text}</p>
                    {p.waitingFor ? <small>Paused · waiting for {p.waitingFor} to resume.</small> :
                      paused ? <small>Paused · {projectBudget.reason}</small> :
                      <small>Next · {name(relay.responder)} {relay.source==="question" ? "decides how to proceed." : "prepares the draft."} No decision needed from you.</small>}
                    {p.deadlines[x.id]?.late && <strong>Task overdue · the deadline does not trigger a retry.</strong>}
                  </section>
                )}
                <TaskDeadline p={p} ticket={x} busy={busy} send={send}/>
                <AssignmentPath limit={projectBudget.reason || ""} project={p} index={i} name={name}/>
                {x.feedback && <p>Feedback · {x.feedback}</p>}
                {ticket === x.id && (
                  <small>
                    You’re viewing this task’s history. Acceptance covers the whole project. Check the revision target before sending feedback.
                  </small>
                )}
                <TicketThread
                  key={String(ticket === x.id)}
                  project={p}
                  name={name}
                  ticket={x.id}
                  selected={ticket === x.id}
                />
                {x.output && (
                  <>
                    <button
                      onClick={() => {
                        const a = document.createElement("a");
                        a.href = URL.createObjectURL(
                          new Blob([x.output!], { type: "text/plain" }),
                        );
                        a.download = "task-" + (i + 1) + ".md";
                        a.click();
                        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
                      }}
                    >
                      Download draft
                    </button>
                  </>
                )}
              </article>
            ))}
            {p.lessons.map(l=><LessonReview key={l.ticket} {...{p,l,data,office,busy,send}} />)}
            {!managerOwnsProject(p) && p.state === "Ready" && !p.running && !p.memory.stale && (
              <ReviewDecision key={p.id+"-"+p.revision+"-"+p.reviewDigest}
                p={p} busy={busy} accept={()=>send({
                  kind:"change", op:"accept", id:p.id,
                  revision:p.revision, digest:p.reviewDigest,
                })}/>
            )}
            {!done && !managerReviewed(p) && !p.memory.stale && (
              <form
                key={
                  "feedback-" + p.id + (p.reviewPause ? "-" + p.revision : "")
                }
                onSubmit={async (e) => {
                  e.preventDefault();
                  const form = e.currentTarget;
                  if (!(e.nativeEvent as SubmitEvent).submitter) return;
                  const op = (
                    (e.nativeEvent as SubmitEvent)
                      .submitter as HTMLButtonElement
                  ).value;
                  if (changedNote && op!=="cancel") return;
                  const fd = new FormData(form);
                  const text =
                    op==="cancel"?undefined:String(fd.get("feedback") || "").trim() || undefined;
                  if (
                    await impact.apply({
                      kind: "change",
                      op:
                        op === "revise" &&
                        fd.get("worker") &&
                        fd.get("worker") !== t?.employee
                          ? "delegate"
                          : op,
                      text,
                      id: p.id,
                      revision: p.revision,
                      ticket: t?.id,
                      peerProcessor:op==="continue" ? p.peerRetries?.find(e=>e.id===fd.get("reader0"))?.processor : undefined,
                      readers:
                        op === "continue" && pendingReads
                          ? p.reads?.map((t, i) =>
                              String(fd.get("reader" + i) || t.employee),
                            )
                          : undefined,
                      increase:
                        op === "continue" ? allowance.increase : undefined,
                      readIncrease: fd.has("approveReads")
                        ? readIncrease
                        : undefined,
                      digest: p.reviewPause?.digest,
                      correction: op==="revise" && correction ? {
                        proof:p.reviewDigest, runs:correction.runs, extra:correction.extra
                      } : undefined,
                      extraRuns:
                        op === "revise" && fd.has("increase")
                          ? Number(fd.get("runCount"))
                          : undefined,
                      employee: fd.get("worker") || undefined,
                    })
                  )
                    {
                      setNotes(current=>current[noteKey]===draftNote?{...current,[noteKey]:undefined}:current);
                      form.reset();
                    }
                }}
              >
                {!p.running &&
                  !p.afterStep &&
                  !p.proposal &&
                  !p.question &&
                  p.document?.state !== "Private draft" && (
                    <>
                      {!!pendingReads &&
                        p.state === "Needs input" &&
                        !p.handoffRequired && (
                          <ResumeReads
                            key={JSON.stringify([p.revision,p.peerRetries])}
                            project={p}
                            people={workers}
                            increase={readIncrease}
                          />
                        )}
                      {p.reviewPause && (
                        <div
                          key={workerKey + writer?.id + required}
                          className="reviewStop"
                          id={"correction-"+p.id}
                          tabIndex={-1}
                          role="group"
                          aria-label="Review feedback"
                        >
                          <strong>
                            {p.reviewPause.unchanged ? "Draft unchanged · review skipped" : returns.length === 1
                              ? "Correction on hold"
                              : "Review paused after " +
                                returns.length +
                                " returns"}
                          </strong>
                          <small>
                            No more runs will start on this draft until you
                            decide.
                          </small>
                          {p.reviewReturns && <div className="managerEscalation">
                            <strong>Escalated to {name(p.manager)}</strong>
                            <p>Project chat shares the return count only. You decide whether to revise, change writer or cancel.</p>
                            {decisions ? <TaskLink office={office} project={p.id} ticket={p.reviewPause.ticket}>Open task in Work</TaskLink> : <OpenManagerChat/>}
                          </div>}
                          {returns.slice(-2).map((entry, i) => (
                            <div key={entry.event ?? i}>
                              <small>
                                {entry.actorName || name(entry.person)} · Return{" "}
                                {returns.length -
                                  Math.min(2, returns.length) +
                                  i +
                                  1}
                              </small>
                              <p>{entry.text}</p>
                            </div>
                          ))}
                          {p.managerCorrection && writer?.id===p.managerCorrection.writer && !draftNote?.text.trim() &&
                            <div className="useFinding">
                              <strong>Use {name(p.manager)}’s feedback</strong>
                              {decisions ? <TaskLink office={office} project={p.id}>Open review in Work</TaskLink> : <OpenManagerChat/>}
                              <p>{writer.name} revises the draft. The same reviewers check it again.</p>
                              <button type="button" className="btn" disabled={busy}
                                onClick={()=>impact.apply({kind:"change",op:"revise",id:p.id,revision:p.revision,
                                  ticket:p.reviewPause!.ticket,digest:p.reviewPause!.digest,employee:writer.id,
                                  finding:p.managerCorrection!.proof,extraRuns:p.managerCorrection!.extra})}>
                                {correctionLabel(p.managerCorrection.extra)}
                              </button>
                              <small>Or enter different instructions below.</small>
                            </div>}
                          {!writer ? (
                            <p role="status">
                              {available.length ? "Choose a specialist to see the runs required." : "No eligible specialist is available. Resume or add a specialist in Team."}
                            </p>
                          ) : ceiling ? (
                            <p role="alert">
                              This route needs {required} runs. You can add at most three within the 20-run limit. Choose a shorter review route or save the draft and start a new project.
                            </p>
                          ) : (
                            <>
                              <small>
                                {p.used} of {p.limit} project runs used. Every
                                further return on this task will pause for you. {writer.name} needs {required} runs for a draft and all reviews.
                              </small>
                              {extra > 0 && (
                                <>
                                  <label className="runIncrease">
                                    Additional project runs
                                    <select
                                      name="runCount"
                                      onChange={(e) => {
                                        const check =
                                          e.currentTarget.form?.querySelector<HTMLInputElement>(
                                            'input[name="increase"]',
                                          );
                                        if (check) check.checked = false;
                                      }}
                                    >
                                      {[1, 2, 3]
                                        .filter(
                                          (n) =>
                                            n <= extra &&
                                            p.limit - p.used + n >= required,
                                        )
                                        .map((n) => (
                                          <option key={n} value={n}>
                                            +{n} · {p.limit + n} total
                                          </option>
                                        ))}
                                    </select>
                                  </label>
                                  <small>
                                    A draft and one review take two runs. Each
                                    additional reviewer needs one more. Unused
                                    extra runs expire at the next project stop.
                                  </small>
                                  <label>
                                    <input
                                      type="checkbox"
                                      name="increase"
                                      required
                                    />{" "}
                                    Allow this increase. Daily limits still
                                    apply.
                                  </label>
                                </>
                              )}
                            </>
                          )}
                        </div>
                      )}
                      {t && p.state==="Ready" && <div className="reviewScope">
                        <strong>Revision for task {correctionIndex+1} · {name(t.employee)}</strong>
                        <p>{workTitle(t.task)}</p>
                        {correction && <small>{correction.runs} runs for the affected drafts and reviews. {correction.ceiling ? "This exceeds the 20-run project limit. Start a fresh brief." : correction.extra ? "You’ll review the extra runs before confirming." : "Within this project’s allowance."}</small>}
                        <small>Add note saves a project-wide comment. Request revision sends instructions to the selected writer.</small>
                      </div>}
                      {p.handoffRequired && writer && t && writer.id!==t.employee &&
                        <div className="reviewScope">
                          <strong>Handover for {writer.name}</strong>
                          <p>Summarize decisions, remaining work and any limits to keep. Earlier project comments and answers stay in history.</p>
                        </div>}
                      {changedNote&&draftNote&&<div className="reviewScope" role="alert">
                        <strong>The project changed while you were writing.</strong>
                        <p>Review revision {p.revision} before using your note from revision {draftNote.revision}.</p>
                        <button type="button" onClick={()=>setNote({...draftNote,revision:p.revision})}>Use note on this revision</button>
                        <button type="button" onClick={()=>setNote(undefined)}>Clear note</button>
                      </div>}
                      <textarea
                        required
                        value={draftNote?.text??""}
                        onChange={e=>setNote({revision:draftNote?.revision??p.revision,text:e.target.value})}
                        readOnly={changedNote}
                        name="feedback"
                        maxLength={1500}
                        aria-label="Project feedback"
                        placeholder={
                          p.reviewPause
                            ? "What should the next draft change?"
                            : "Add instructions or explain what needs to change…"
                        }
                      />
                      {allowance.control}
                      {p.reviewPause ? null : p.state === "Needs input" &&
                        !p.handoffRequired ? (
                        <button
                          disabled={
                            busy || changedNote ||
                            allowance.blocked ||
                            readIncrease + p.limit > 20
                          }
                          className="btn"
                          value="continue"
                        >
                          {p.staleSkills
                            ? "Resume without checklists"
                            : "Resume"}
                        </button>
                      ) : (
                        <button
                          disabled={busy || changedNote}
                          formNoValidate={p.handoffRequired}
                          value="comment"
                        >
                          Add note
                        </button>
                      )}
                      {t && (!pendingReads || p.handoffRequired) && (
                        <>
                          {correctionIndex < p.tickets.length - 1 && (
                            <p>
                              Revision starts at task {correctionIndex + 1}.
                              Later tasks will run again in order within your
                              run limit. Earlier drafts stay in Activity.
                            </p>
                          )}
                          {!!p.queuedRevisions?.length && (
                            <p>
                              {p.queuedRevisions.length} dependent tasks waiting
                              for review.
                            </p>
                          )}
                          {p.handoffRequired && t && (
                            <ReplacementSuggestions
                              key={office + workerKey}
                              eligible={available.map(w => w.id)}
                              choose={id => setRevisionWorker({key:workerKey,id})}
                              load={async () => {
                                const response = await api("/api/"+office+"/desk",{
                                  method:"POST",headers:{"Content-Type":"application/json"},
                                  body:JSON.stringify({kind:"replacementOptions",project:p.id,revision:p.revision,ticket:t.id}),
                                });
                                if(!response.ok) throw Error("Couldn’t compare this task. Refresh Work to check for changes.");
                                return response.json();
                              }}
                            />
                          )}
                          <label>
                            {p.handoffRequired
                              ? "Choose next specialist"
                              : "Assign revision to"}
                            <select
                              key={workerKey}
                              name="worker"
                              onChange={e => setRevisionWorker({key: workerKey, id:e.target.value})}
                              required={p.handoffRequired}
                              disabled={!available.length}
                              value={writer?.id ?? ""}
                            >
                              {p.handoffRequired && (
                                <option value="" disabled>
                                  Select a specialist
                                </option>
                              )}
                              {p.reads && correctionIndex === 0
                                ? workers
                                    .filter(
                                      (w) =>
                                        !p.reads!.some(
                                          (x) => x.employee === w.id,
                                        ),
                                    )
                                    .map((w) => (
                                      <option key={w.id} value={w.id}>
                                        {w.name}
                                      </option>
                                    ))
                                : options}
                            </select>
                          </label>
                          {!available.length && !p.reviewPause && (
                            <p>
                              Add a specialist in Team before handing off this
                              work.
                            </p>
                          )}
                          <button
                            disabled={busy || changedNote || !writer || ceiling || correction?.ceiling}
                            className={p.reviewPause ? "btn" : undefined}
                            value="revise"
                          >
                            {p.handoffRequired
                              ? "Hand off work"
                              : p.reviewPause
                                ? "Authorize revision"
                                : "Request revision"}
                          </button>
                        </>
                      )}
                    </>
                  )}
                <button disabled={busy} formNoValidate value="cancel">
                  Cancel project
                </button>
              </form>
            )}
          </div>
          </section></ProjectSpace>
        </div>
      )}
      {!decisions && (
        <details key={office} ref={goalsDisclosure} className="workGoals companyGoals">
          <summary>Goals</summary>
          {goalPanel}
          <OngoingGoalPanel
            data={data}
            busy={busy}
            send={send}
            openProject={(id) => {
              create(false);
              pick(id);
              visitWork(office, id);
            }}
          />
        </details>
      )}
    </>
  );
}
