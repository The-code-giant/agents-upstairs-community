import { randomUUID } from "node:crypto";
import { restoreDepartmentGuidance } from "./departmentReturn.ts";
import { listInternalApps } from "../projects/internalApps.ts";
import { proposalBrief } from "../projects/advanceBackup.ts";
import { projectQuota } from "../projects/projectQuota.ts";
import { workQuery as classifyThread } from "../../src/projects/workLookup.ts";
import { dutyRows } from "./dutyRows.ts";
import { researchActive } from "../research/managerResearch.ts";
import { researchEvidence } from "../research/researchEvidence.ts";
import { TaskDeadlines } from "../projects/taskDeadlines.ts";
import { documentInput } from "../knowledge/documentAccess.ts";
import { writerComparison, assignWriter } from "../projects/writerChoice.ts"
import {sharedPageLines} from "../../src/research/researchLink.ts";
import { chatIntent } from "../../src/conversation/chatIntent.ts";
import { evidence, reviewEscalation } from "../research/reviewEvidence.ts";
import { runOffer } from "../runtime/runOffer.ts";
import { missed } from "../../src/projects/milestone.ts";
import { Dispatch } from "../runtime/dispatch.ts";
import { needsOutcome } from "../../src/team/specialties.ts";
import { readEvents, readStatus } from "../research/independentReads.ts";
import { configuredToken } from "../extensions/directory.ts";
import { temporaryCount } from "../team/temporary.ts";
import { impact, depart } from "../team/departure.ts";
import { DepartmentLeads } from "../team/departmentLeads.ts";
import { Registry } from "../extensions/extensions.ts";
import { Routines } from "./routines.ts";
import { RecurringOperations } from "./recurringOperations.ts";
import { managerPulse, recordOfficeDrains, recoverProject } from "./managerPulse.ts";
import { Heartbeats } from "./heartbeats.ts";
import { OngoingGoals } from "./ongoingGoal.ts";
import { assigned, saveSkills } from "../extensions/employeeSkills.ts";
import { saveProfile } from "../workspace/identity.ts";
import { Vault } from "../workspace/vault.ts";
import { tested } from "../team/staffing.ts";
import { acceptedDraft, route, hashText, grantDigest } from "../projects/projects.ts";
import { catalog, preferences, rank } from "../runtime/runSettings.ts";
import { isLocalModel } from "../runtime/lmStudio.ts";
import type { Office } from "../../src/contracts.ts";
import { Supervisor } from "../team/supervisor.ts";
import { projectMemory, outdated } from "../knowledge/projectMemory.ts";
import { Notebook } from "../knowledge/notebook.ts";
import { previewRecovery, restoreLesson, forgetRecovery, suggestions, trial, decideLesson, promote, library as lessonLibrary, withdraw } from "../knowledge/lessons.ts";
import { organize } from "../team/organization.ts";
import { localProjectStatus, type Conversations } from "../conversation/conversations.ts";
import { z } from "zod";
export class OfficeService extends Supervisor {
  recoverSavedGuidance(o:Office,p:import("../projects/projects.ts").Project){return restoreDepartmentGuidance(this,o,p)}
  recoverBlockedProject(
    o: Office,
    p: import("../projects/projects.ts").Project,
    fromHeartbeat = false,
  ) {
    return recoverProject(this, o, p, undefined, fromHeartbeat);
  }
  moduleSuccessor?: (office: Office, id: string, revision: number) => string | undefined;
  correctModule?: (office:Office,project:import("../projects/projects.ts").Project)=>boolean;
  readonly managerDrains=new Map<Office,()=>void>();
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  recordManagerDrain(){
    for(const record of this.managerDrains.values()) record();
    const offices = this.c.r.db
      .prepare(
        "SELECT DISTINCT office FROM projects WHERE json_extract(body,'$.state') IN ('Planning','Assigned','Review')",
      )
      .all()
      .map((row) => String(row.office) as Office);
    for (const office of offices) {
      const manager = this.c.people(office).find((e) => e.role === "Manager")?.id;
      const hasCheck = !!manager && this.checks.list(office)[manager]?.minutes === 5;
      const hasOngoing = !!this.ongoingGoals.get(office);
      if (hasCheck || hasOngoing) recordOfficeDrains(this, office, manager);
    }
  }
  private scheduleRetry(o: Office, projectId: string, retryAt: number) {
    const key = o + ":" + projectId;
    const existing = this.retryTimers.get(key);
    if (existing) clearTimeout(existing);
    const delay = Math.max(10, Math.min(retryAt - Date.now(), 60000));
    const timer = setTimeout(() => {
      this.retryTimers.delete(key);
      if (!this.paused()) void this.resume(o);
    }, delay);
    if (typeof timer === "object" && "unref" in timer) timer.unref();
    this.retryTimers.set(key, timer);
  }
  registerManagerCheck(o:Office,manager:string,since:number){
    return managerPulse(this,o,manager,()=>!this.paused() && !this.localChatOnly,since);
  }
  pilotStatus?: {office:string; project:string; detail:string; checked:number; waiting:boolean};
  private dispatch = new Dispatch();
  get busy() {
    return this.dispatch.busy;
  }
  deadlines: TaskDeadlines;
  notes: Notebook;
  checks: Heartbeats;
  routines: Routines;
  recurringOperations: RecurringOperations;
  leads: DepartmentLeads;
  ongoingGoals: OngoingGoals;
  constructor(
    c: Conversations,
    readonly paused = () => false,
    readonly localChatOnly = false,
    private readonly localDrafts?: import("../conversation/localDesk.ts").LocalDesk,
  ) {
    super(c);
    this.researchPaused = () => this.paused() || this.localChatOnly;
    this.deadlines = new TaskDeadlines(c.r.db);
    this.notes = new Notebook(c);
    this.checks = new Heartbeats(c.r);
    if(!localChatOnly)this.checks.checkManager=(o,manager,now,since)=>{
      const check=this.registerManagerCheck(o,manager,since);
      return String(check(now)?.detail??"Manager check paused");
    };
    this.routines = new Routines(c.r);
    this.recurringOperations = new RecurringOperations(c.r);
    this.recurringOperations.setLauncher(
      ({ office, operation, goal, success }) => {
        if (this.c.r.holds.state(office).held) return null;
        const people = this.c.people(office);
        const manager = people.find((e) => e.role === "Manager");
        if (!manager || this.c.r.holds.employee(office, manager.id).held) {
          return null;
        }
        const target = people.find(
          (e) =>
            e.id === operation.assignee ||
            e.name.toLowerCase() === operation.assignee.trim().toLowerCase(),
        );
        const employeeId =
          target && target.role === "Researcher" ? target.id : "";
        if (employeeId && this.c.r.holds.employee(office, employeeId).held) {
          return null;
        }
        const limit = this.c.r.capacity(office).enforced ? 5 : 20;
        const projectId = randomUUID();
        const enableWebSearch =
          operation.kind === "lead_outreach" || operation.kind === "research";
        try {
          this.start(office, {
            id: projectId,
            goal: goal.trim().slice(0, 1500),
            success: success.trim().slice(0, 1500),
            employee: employeeId,
            due: "",
            limit,
            recall: false,
            ...(enableWebSearch ? { webSearch: true as const } : {}),
          });
          const p = this.list(office).find((x) => x.id === projectId);
          if (p?.tickets[0]) {
            p.tickets[0].assignedBy = manager.id;
            this.save(office, p);
          }
        } catch {
          return null;
        }
        if (!this.paused()) {
          queueMicrotask(() => {
            if (!this.paused()) void this.resume(office);
          });
        }
        return projectId;
      },
      (office, projectId) => {
        const p = this.list(office).find((x) => x.id === projectId);
        return Boolean(p && ["Planning", "Assigned", "Review"].includes(p.state));
      },
    );
    this.recurringOperations.setSupersedeHandler(
      (o, oldProjectId, newProjectId) => {
        const old = this.list(o).find((p) => p.id === oldProjectId);
        if (!old || old.state !== "Needs input") return;
        old.state = "Canceled";
        delete old.reason;
        delete old.reviewPause;
        this.log(
          old,
          "System",
          "Superseded by successful recurring run (" +
            newProjectId.slice(0, 8) +
            ")",
          "settings",
        );
        this.save(o, old);
      },
    );
    this.onScheduleOperations = (o, managerId, ops) => {
      this.recurringOperations.upsertFromCeo(o, managerId, ops);
    };
    this.onProjectCompleted = (o, projectId, deliverableText, ok, errorSummary) => {
      this.recurringOperations.onProjectComplete(
        o,
        projectId,
        deliverableText,
        ok,
        errorSummary,
      );
    };
    this.recurringOperationContext = (o) =>
      this.recurringOperations.contextLines(o);
    this.leads = new DepartmentLeads(c);
    this.ongoingGoals = new OngoingGoals(c);
    c.scheduleRows=(o)=>dutyRows(this,o);
    c.r.db.exec(
      "CREATE TABLE IF NOT EXISTS named_departments(office TEXT,name TEXT COLLATE NOCASE,PRIMARY KEY(office,name))",
    );
    this.reconcile();
  }
  departure(o: Office, id: string, handover?: unknown) {
    return impact(this, o, id, handover);
  }
  retire(o: Office, id: string, digest: string, successor?: string, handover?: unknown) {
    depart(this, o, id, digest, successor, handover);
  }
  reconcile() {
    const db = this.c.r.db;
    this.c.r.recover();
    for (const a of db
      .prepare(
        "SELECT d.office,d.id,d.at,w.body,EXISTS(SELECT 1 FROM research_lines l WHERE l.office=d.office AND l.id=d.id) AS research FROM dialogue d LEFT JOIN work w ON w.office=d.office AND w.event='talk-'||d.id WHERE d.state='Thinking'",
      )
      .all()) {
      if (a.research) {
        // An answer without its source transaction is never a complete receipt.
        if (!researchActive(db,String(a.id)))
          db.prepare("UPDATE dialogue SET state='Interrupted',reply=NULL WHERE office=? AND id=? AND state='Thinking'").run(a.office,a.id);
        continue;
      }
      const job = a.body && JSON.parse(String(a.body));
      if (
        job?.state === "Running" ||
        (!job && Number(a.at) > Date.now() - 180000)
      )
        continue;
      db.prepare(
        "UPDATE dialogue SET state=?,reply=? WHERE office=? AND id=? AND state='Thinking'",
      ).run(
        job?.state === "Answered" && !job.output
          ? "Interrupted"
          : job?.state || "Interrupted",
        job?.state === "Answered" ? (job.output ?? null) : null,
        a.office,
        a.id,
      );
    }
  }
  teamRevision(o: Office) {
    const { employees, limit } = this.c.r.team.get(o);
    return hashText(
      JSON.stringify([
        o,
        employees.filter((e) => e.active).map((e) => e.id),
        limit,
        temporaryCount(this.c.r.db, o),
        this.leads.list(o),
      ]),
    );
  }
  private approvalState(o:Office,p:import("../projects/projects.ts").Project){
    if(p.state!=="Assigned"||p.backupApproval?.step!==p.step)return;
    return this.localDrafts?.statusFor(o,p)??("inactive" as const);
  }
  private quotaStatus(o:Office,p:import("../projects/projects.ts").Project,backup=this.approvalState(o,p)){
    const wait=projectQuota(this.c.r,o,p);
    return wait && backup?{...wait,backup}:wait;
  }
  view(o: Office) {
    const registry = new Registry(this.c.r.db, this.c.r.team);
    const library = registry.list(o);
    const checklists = registry.checklists(o, library);
    const schedule = this.deadlines.forOffice(o);
    const projects = this.list(o).map((p) => {
      const backupStatus=this.approvalState(o,p);
      const quotaWait=this.quotaStatus(o,p,backupStatus);
      const memory = projectMemory(this.c, o, p);
      const status = readStatus(this.c.r, o, p),
        invalid = this.firstInvalid(o, p);
      const waitingOnProjects = ["Planning", "Assigned", "Review"].includes(
        p.state,
      )
        ? this.unmetDependencies(o, p).filter((d) => d.state !== "Canceled")
        : [];
      return {
        ...p,
        ...schedule(p),
        ...(waitingOnProjects.length ? { waitingOnProjects } : {}),
        moduleSuccessor: p.state==="Needs input" && p.reviewPause ? (this.moduleSuccessor?.(o,p.id,p.revision) ?? this.ongoingGoals.successor(o,p)) : undefined,
        pilot: this.pilotStatus?.office===o && this.pilotStatus.project===p.id ? this.pilotStatus : undefined,
        recoveryHeld: this.c.r.holds.recovery.blocked(o,"project",p.id) || undefined,
        memory,
        managerCorrection:this.localChatOnly?undefined:this.managerCorrection(o,p),
        reviewReturns: memory.stale ? undefined : reviewEscalation(o, p),
        acceptedInternally: acceptedDraft(o,p),
        comparisons: p.tickets.map((t, i) => {
          const check = evidence(o, p, t);
          return {
            ...check,
            chainCurrent: !t.accepted || invalid === -1 || i < invalid,
          };
        }),
        planBlock: this.proposalBlock(o, p),
        planBackupBrief: !this.localChatOnly && this.localDrafts && !memory.stale &&
          !this.c.r.holds.recovery.blocked(o,"project",p.id) ? proposalBrief(p) : undefined,
        runOffer: runOffer(this, o, p),
        waitingFor: ["Planning", "Assigned", "Review"].includes(p.state)
          ? this.waitingFor(o, p)
          : undefined,
        checkpointWaiting:
          !["Complete", "Canceled"].includes(p.state) && missed(p.watch),
        readStatus: status,
        quotaWait,backupStatus,
        localBackup:quotaWait && backupStatus!=="checking" && backupStatus!=="approved" ? this.localDrafts?.recoveryLabel(this,o,p) : undefined,
        revisionStart: invalid < 0 ? p.tickets.length - 1 : invalid,
        reviewDigest: this.currentReview(o, p),
        taskOptions: this.localChatOnly ? undefined : this.taskOptions(o,p),
        effective: this.c.r.settings.get(o, p.actor, route(p)),
        peerRetries:this.peerRetries(o,p),
        peerChoices:p.question?this.peerChoices(o,p):undefined,
        reportAlternates:p.question?.reportMonth?this.reportAlternates(o,p):undefined,
        reportRevision:p.question?.reportMonth?this.excerptRevision(o,p.question.actor,route(p)):undefined,
        modelConflict: this.c.r.settings.conflict(o,p.actor,this.c.r.settings.get(o,p.actor,route(p))),
        overdue:
          !!p.due &&
          !["Complete", "Canceled"].includes(p.state) &&
          new Date(p.due + "T23:59:59") < new Date(),
        lessons: memory.stale ? [] : suggestions(this.c,o,p),
        receipts: p.receipts?.map((r) => {
          if (r.tokens !== undefined) return r;
          const row = this.c.r.db
            .prepare("SELECT body FROM work WHERE office=? AND event=?")
            .get(o, r.event);
          if (!row) return r;
          const job = JSON.parse(String(row.body)) as import("../runtime/runner").Job;
          if (
            !job.attempts.length ||
            job.attempts.some((a) => a.tokens === undefined)
          )
            return r;
          return {
            ...r,
            tokens: job.attempts.reduce((n, a) => n + a.tokens!, 0),
            usage:
              job.attempts.length === 1 ? job.attempts[0].usage : undefined,
          };
        }),
        running:
          !!this.activeBackup(o,p) ||
          !!status?.some((x) => x.state === "Running") ||
          !!this.c.r.db
            .prepare(
              "SELECT 1 FROM work WHERE office=? AND event=? AND json_extract(body,'$.state')='Running'",
            )
            .get(o, "talk-" + p.step),
      };
    });
    const connectionScope=this.c.r.scope();
    const defaults = Object.fromEntries(
      this.c.people(o).map((e) => [e.id, this.c.r.settings.get(o, e.id)]),
    );
    const officeView=this.c.view(o);
    const heartbeats=this.checks.list(o);
    const allNotes = this.notes.all(o);
    const senderView = this.c.r.companyTools.google
      ?.view(o)
      .find((x) => x.service === "sender");
    const rosterKey=hashText(JSON.stringify([o,officeView.seats,officeView.people.map(e=>[e.id,e.name,e.availability.held]),defaults]));
    return {
      ...officeView,
      draftBackup:this.localChatOnly ? null : this.localDrafts?.status(o)??null,
      backupAttempts:this.localDrafts ? this.c.r.attemptsLeft(o) : 0,
      former: this.c.r.team.get(o).employees.flatMap((p,slot) =>
        p.active ? [] : [{ id:p.id, name:p.name, role:p.specialty || p.role, portrait:slot % 12 }]),
      localChatOnly: this.localChatOnly,
      auditExampleAvailable: this.localChatOnly && this.c.r.lab.examples,
      companyName: this.c.r.lab.templates()[o].name,
      publicPages: this.pages.choices(o),
      excerptRevisions: Object.fromEntries(Object.keys(defaults).map(id=>[id,this.excerptRevision(o,id)])),
      excerptSimulation: this.c.r.notePath()==="simulation",
      departmentLeads: this.leads.list(o),
      teamRevision: this.teamRevision(o),
      teamLimit: this.c.r.team.get(o).limit,
      temporarySeats: temporaryCount(this.c.r.db, o),
      departments: this.c.r.db
        .prepare(
          "SELECT name FROM named_departments WHERE office=? UNION SELECT department FROM reporting WHERE office=? AND department<>'' ORDER BY 1",
        )
        .all(o, o)
        .map((row) => String(row.name)),
      suggestedSkills: Object.fromEntries(
        this.c.r.db.prepare("SELECT employee,requests FROM proposed_skills WHERE office=?")
          .all(o).map((row) => [String(row.employee), JSON.parse(String(row.requests)) as string[]] as const),
      ),
      employeeSkills: Object.fromEntries(
        this.c.people(o).map((p) => [p.id, assigned(this.c.r, o, p)]),
      ),
      discovery: {
        sample: this.c.r.lab.examples,
        online: !!configuredToken(this.c.r.lab.examples),
      },
      access: registry.access(o, library),
      checklists,
      managerPermissions: this.managerSkills().list(o),
      loanChoices: library.installed
        .filter((x) => x.enabled && x.spec.tool === "local_checklist")
        .map((x) => ({
          id: x.spec.id,
          title: x.spec.title,
          version: x.spec.version,
          hash: x.hash,
        })),
      latestSkillTests: Object.fromEntries(tested(this.c.r,o,()=>true,checklists)),
      checklistDigest: grantDigest(checklists),
      heartbeats,
      dutyRows:dutyRows(this,o,heartbeats),
      routines: this.routines.list(o),
      recurringOperations: this.recurringOperations.view(o),
      gmailSender: {
        connected: !!(
          senderView &&
          !senderView.error &&
          (senderView.account || senderView.persistent)
        ),
        ...(senderView?.account ? { account: senderView.account } : {}),
        ...(senderView?.manager ? { manager: senderView.manager } : {}),
        configured: Boolean(senderView?.configured),
      },
      limitsOff: !this.c.r.capacity(o).enforced,
      codexBudget: this.c.r.admission(o, "codex"),
      agyBudget: this.c.r.admission(o, "antigravity"),
      autoStartChatDefault:
        String(this.c.r.lab.templates()[o]?.type ?? "") ===
          "Independent workspace" && !this.c.r.lab.examples,
      detachedReports: this.routines.detached(o),
      schedulerPaused: this.paused() || this.c.r.holds.state(o).held,
      defaults,
      modelPolicies: Object.fromEntries(Object.keys(defaults).map(id=>[id,this.c.r.settings.policy(o,id)])),
      comparisons: Object.fromEntries(Object.keys(defaults).map(id=>[id,{...writerComparison(this.c.r,o,id,defaults[id],connectionScope),
        long:writerComparison(this.c.r,o,id,defaults[id],connectionScope,"long"),
        referenced:writerComparison(this.c.r,o,id,defaults[id],connectionScope,"referenced")}])),
      connectionLabel:this.c.r.connection,
      profileEvidence: this.c.r.settings.evidence(o, defaults),
      models: catalog(),
      projects: projects.map(p=>({...p,impactKey:hashText(JSON.stringify([
        rosterKey,p.id,p.revision,p.step,p.afterStep,p.running,p.actor,p.readStatus?.map(r=>[r.state,r.attempts]),p.memory.stale,p.revisionStart,p.effective,p.reviewDigest
      ]))})),
      outcomes: this.companyGoals.view(o, projects),
      ongoingGoal: this.ongoingGoals.view(o, projects),
      lessons: lessonLibrary(this.c, o),
      notes: allNotes,
      graphRelations: this.workGraph.relationsForNotes(
        o,
        allNotes.map((n) => n.id),
      ),
      graphStats: this.workGraph.officeStats(o),
      artifacts: this.artifacts.index(o, 40),
      artifactVerifications: this.verifications.latest(o, 20),
      internalApps: listInternalApps(
        o,
        this.artifacts,
        this.verifications,
        this.c.r.companyTools,
      ),
    };
  }
  async projectThread(
    o: Office,
    raw: unknown,
    confirm?: (s: string) => Promise<boolean>,
  ) {
    const a = z
      .strictObject({
        kind: z.literal("projectThread"),
        project: z.string().uuid(),
        person: z.string(),
        turn: z
          .strictObject({
            id: z.string().uuid(),
            text: z.string().trim().min(1).max(1500),
            revision: z.number().int().nonnegative(),
          })
          .optional(),
      })
      .parse(raw);
    const r = this.c.r;
    const current = () => {
      const row = r.db
        .prepare("SELECT body FROM projects WHERE office=? AND id=?")
        .get(o, a.project);
      if (!row) return;
      const project = JSON.parse(
        String(row.body),
      ) as import("../projects/projects.ts").Project;
      return project.manager === a.person ? project : undefined;
    };
    const p = current();
    if (!p) throw Error("Reopen the project to check its manager.");
    this.person(o, p.manager);
    const hold = r.holds.state(o),
      availability = r.holds.employee(o, p.manager);
    const valid = () =>
      !this.paused() &&
      !hold.held &&
      !availability.held &&
      r.holds.state(o).revision === hold.revision &&
      r.holds.employee(o, p.manager).revision === availability.revision &&
      current()?.revision === p.revision &&
      !projectMemory(this.c, o, p).stale &&
      this.c.people(o).some((e) => e.id === p.manager);
    const turn = a.turn;
    if (turn) {
      if (!valid() || turn.revision !== p.revision)
        throw Error(
          "Project changed or paused. Refresh Work before asking again.",
        );
      if (
        !localProjectStatus(turn.text) &&
        classifyThread(turn.text, this.person(o, p.manager).role === "Manager")?.follow !== "usage" &&
        confirm &&
        !(await confirm(JSON.stringify(a)))
      )
        throw Error("Canceled");
      if (!valid()) throw Error("Project changed. Refresh Work.");
      const reviewReturns = reviewEscalation(o, p);
      const correctionRuns = this.localChatOnly ? undefined : this.managerCorrection(o,p)?.extra;
      const summary = {
        ...(reviewReturns ? {
          reviewReturns,
          decision: "Owner must decide whether to revise, change writer or cancel. Advice only. No draft or review comments shared.",
        } : {}),
        goal: p.goal.slice(0, 400),
        state: p.state,
        due: p.due,
        paused: !!p.ownerPause,
        current: this.c.people(o).find((e) => e.id === p.actor)?.name,
        task: p.tickets.at(-1)?.task.slice(0, 240),
        criteria: p.tickets.at(-1)?.criteria.slice(0, 240),
      };
      await this.c.ask(
        o,
        p.manager,
        turn.text,
        turn.id,
        false,
        [summary],
        [p],
        { project: p.id, valid, reviewReturns, correctionRuns },
      );
    }
    if (current()?.manager !== p.manager)
      throw Error("Project manager changed. Refresh Work.");
    const history = this.c.history(o, p.manager, p.id);
    if (
      turn &&
      !history.some((h) => h.id === turn.id && h.question === turn.text)
    )
      throw Error("Message changed. Reload the conversation.");
    return {
      project: p.id,
      person: p.manager,
      history,
      answering: !!r.db
        .prepare(
          "SELECT 1 FROM dialogue WHERE office=? AND person=? AND state='Thinking'",
        )
        .get(o, p.manager),
      revision: current()!.revision,
      held:
        this.paused() ||
        r.holds.state(o).held ||
        r.holds.employee(o, p.manager).held,
    };
  }
  recoveryPreview(o:Office,a:Record<string,unknown>){
    if(this.paused())throw Error("Office paused.");
    return previewRecovery(this.c,o,a);
  }
  lessonTrial(o:Office,a:Record<string,unknown>) {
    const p=this.list(o).find(x=>x.id===a.id);
    if(!p || this.paused()) throw Error("Check the project and office status.");
    return trial(this.c,o,p,a);
  }
  async act(
    o: Office,
    raw: unknown,
    confirm?: (s: string) => Promise<boolean>,
    signupHomepage?: string,
  ) {
    const epoch = this.c.r.holds.state(o).revision;
    const a = z.record(z.string(), z.unknown()).parse(raw);
    let autoStarted = false;
    const intent = a.kind === "ask" ? chatIntent(
      z.string().max(1500).parse(a.text),
      this.person(o, z.string().parse(a.person)).role === "Manager",
      this.localChatOnly || this.pages.examples ? [] : this.pages.choices(o).urls,
    ) : undefined;
    const local = !!intent?.local;
    if (a.kind === "ask" && this.localChatOnly && !local)
      throw Error("AI replies are off in this sample. Try asking for team status.");
    if (
      !local &&
      ([
        "ask",
        "suggest",
        "start",
        "change",
        "answerQuestion",
        "monitor",
      ].includes(String(a.kind)) ||
        (a.kind === "ongoingGoal" && a.op === "start")) &&
      confirm &&
      !(await confirm(JSON.stringify(a)))
    )
      throw Error("Canceled");
    if (this.paused() || epoch !== this.c.r.holds.state(o).revision)
      throw Error("Office paused.");
    switch (a.kind) {
      case "withdrawBackup":
        if(!this.localDrafts)throw Error("Backup approval is no longer active.");
        this.localDrafts.withdraw(this,o,z.string().uuid().parse(a.id),z.string().uuid().parse(a.step),z.string().uuid().parse(a.approval));
        break;
      case "taskDeadline":
        this.deadlines.set(o,a);
        break;
      case "monitor": {
        const p = this.view(o).projects.find((x) => x.id === a.id);
        if (p?.running) throw Error("Wait for the current step to finish.");
        this.monitor(o, a);
        break;
      }
      case "employeeHold": {
        const input = z
          .object({
            kind: z.literal("employeeHold"),
            employee: z.string(),
            revision: z.number().int().nonnegative(),
            held: z.boolean(),
            confirm: z.literal(true),
          })
          .strict()
          .parse(a);
        const r = this.c.r;
        const person = this.person(o, input.employee);
        if (!input.held && r.holds.state(o).held)
          throw Error(
            "Resume company and global controls before resuming this employee.",
          );
        r.holds.change(
          r.holds.employee(o, person.id).scope,
          input.held,
          input.revision,
        );
        if (input.held) r.revoke(o, person.id);
        else void this.resume(o);
        break;
      }
      case "answerQuestion":
        this.answerOwner(o, a);
        break;
      case "companyGoal":
        this.companyGoals.act(o, a.change);
        break;
      case "ongoingGoal": {
        let homepageEvidence;
        if (a.op === "start" && a.homepage !== undefined && this.ongoingGoals.get(o)?.record.id !== a.id) {
          const brief = z.object({
            id: z.string().uuid(),
            goal: z.string().trim().min(1).max(1500),
            homepage: z.string().url().max(320),
            confirm: z.literal(true),
          }).parse(a);
          const person = this.c.people(o).find((p) => p.role === "Manager");
          if (!person || this.localChatOnly || this.pages.examples ||
              this.ongoingGoals.get(o)?.record.status === "Active")
            throw Error("Choose a live office with an available manager before reading the approved homepage.");
          const guard = () => {
            if (this.paused() || epoch !== this.c.r.holds.state(o).revision)
              throw Error("Office permissions changed during homepage research.");
            this.c.r.holds.requireAvailable(o, person.id);
          };
          const page = await this.pages.preview(o,
            { kind: "readPage", employee: person.id, url: brief.homepage, confirm: true },
            guard, undefined, true, signupHomepage === brief.homepage);
          this.pages.consume(page.token);
          guard();
          let attachment = "";
          const lines = researchEvidence(page.lines, brief.goal).filter(({ text }) => {
            const next = attachment ? attachment + "\n" + text : text;
            if (next.length > 3000) return false;
            attachment = next;
            return true;
          });
          if (!lines.length) throw Error("The approved homepage returned no usable text.");
          homepageEvidence = {
            attachment,
            selection: { url: page.source.url, at: page.source.at, digest: hashText(attachment), lines },
          };
        }
        const res = this.ongoingGoals.act(this, o, a, homepageEvidence);
        if (res.started) void this.resume(o);
        return this.view(o);
      }
      case "retire":
        this.retire(
          o,
          z.string().parse(a.employee),
          z.string().parse(a.digest),
          z.string().min(1).optional().parse(a.successor),
          a.handover,
        );
        break;
      case "departmentLead":
        this.leads.set(o, a);
        break;
      case "department": {
        const name = z
          .string()
          .trim()
          .min(2)
          .max(42)
          .regex(/^[^\x00-\x1f]+$/)
          .parse(a.name);
        const names = this.view(o).departments;
        if (
          names.length >= 50 ||
          names.some((n) => n.toLowerCase() === name.toLowerCase())
        )
          throw Error("Use a unique department name. Limit 50 departments.");
        this.c.r.db
          .prepare("INSERT INTO named_departments VALUES(?,?)")
          .run(o, name);
        break;
      }
      case "routine": {
        const reportResult = this.routines.act(o, a);
        if (reportResult) return {...this.view(o), reportResult};
        break;
      }
      case "recurringOperation": {
        const op = z
          .enum([
            "create",
            "pause",
            "resume",
            "runNow",
            "delete",
            "dismissDraft",
            "sendDraft",
            "setAutoSend",
            "runCeoOutreach",
          ])
          .parse(a.op);
        if (op === "create") {
          const operation = z
            .object({
              title: z.string().trim().min(1),
              assignee: z.string().trim().min(1),
              intervalMinutes: z.union([
                z.literal(5),
                z.literal(15),
                z.literal(30),
                z.literal(60),
                z.literal(240),
                z.literal(1440),
              ]),
              kind: z
                .enum(["lead_outreach", "research", "general"])
                .optional(),
              maxOutreach: z.number().int().min(0).max(5).optional(),
              prompt: z.string().trim().min(1),
            })
            .parse(a.operation);
          this.recurringOperations.create(o, operation, "owner");
        } else if (op === "pause") {
          this.recurringOperations.setStatus(
            o,
            z.string().min(1).parse(a.id),
            "paused",
          );
        } else if (op === "resume") {
          this.recurringOperations.setStatus(
            o,
            z.string().min(1).parse(a.id),
            "active",
          );
        } else if (op === "runNow") {
          const res = this.recurringOperations.runNow(
            o,
            z.string().min(1).parse(a.id),
          );
          if (res.launched && !this.paused()) void this.resume(o);
        } else if (op === "delete") {
          this.recurringOperations.remove(o, z.string().min(1).parse(a.id));
        } else if (op === "dismissDraft") {
          this.recurringOperations.dismissDraft(
            o,
            z.string().min(1).parse(a.draftId),
          );
        } else if (op === "sendDraft") {
          await this.recurringOperations.sendDraft(
            o,
            z.string().min(1).parse(a.draftId),
          );
        } else if (op === "setAutoSend") {
          this.recurringOperations.setAutoSend(
            o,
            z.string().min(1).parse(a.id),
            z.boolean().parse(a.enabled),
            a.dailySendCap === undefined
              ? undefined
              : z.number().int().min(1).max(50).parse(a.dailySendCap),
          );
        } else if (op === "runCeoOutreach") {
          await this.recurringOperations.processCeoAutonomousOutreach(
            o,
            a.id ? z.string().min(1).parse(a.id) : undefined,
          );
        }
        break;
      }
      case "heartbeat":
        this.checks.save(o, a);
        break;
      case "dismissRequest":
        new Registry(this.c.r.db, this.c.r.team).dismissRequest(
          o,
          z.string().parse(a.person),
          z.string().parse(a.id),
          z.string().parse(a.revision),
        );
        break;
      case "skills":
        saveSkills(this.c.r, o, a);
        break;
      case "profile":
        saveProfile(this.c.r, o, a.profile);
        break;
      case "defaults": {
        const id = z.string().parse(a.person);
        this.person(o, id);
        const extra=z.object({long:z.unknown().optional(),referenced:z.unknown().optional()}).strict().parse(a.extended??{});
        if((a.alternate||extra.long||extra.referenced)&&!this.c.r.team.authorized(o,id))throw Error("Objective alternatives are for active researchers.")
        const settings = preferences.parse(a.settings);
        if (isLocalModel(settings.model) &&
            (this.localChatOnly || this.localDrafts?.status(o)?.employee !== id))
          throw Error("Local drafts are unavailable for this researcher.");
        this.c.r.settings.saveProfile(o,id,settings,a.locked,a.settingsRevision,a.alternate,a.extended);
        break;
      }
      case "structure": {
        const db = this.c.r.db;
        db.exec("BEGIN IMMEDIATE");
        try {
          if (
            a.teamRevision !== undefined &&
            a.teamRevision !== this.teamRevision(o)
          )
            throw Error(
              "Staffing changed. Reload Team to check the current people and capacity.",
            );
          if (
            a.baseLeads !== undefined &&
            JSON.stringify(a.baseLeads) !== JSON.stringify(this.leads.list(o))
          )
            throw Error(
              "Department leads changed. Reload and check the suggested supervisors.",
            );
          if (
            a.base !== undefined &&
            JSON.stringify(a.base) !== JSON.stringify(this.c.view(o).seats)
          )
            throw Error(
              "The team changed in another window. Reload and review before saving.",
            );
          organize(this.c, o, a.seats, true);
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
        break;
      }
      case "shareNote": {
        const n = this.notes
          .all(o)
          .find((x) => x.id === a.id && x.scope === "owner");
        if (!n || a.confirm !== true)
          throw Error("Confirm a current owner note.");
        new Vault(this.c.r.lab).handle(o, {
          kind: "save",
          draft: { source: "Owner guidance " + n.id, text: n.note },
          until: n.expires ?? undefined,
        });
        break;
      }
      case "correctNote":
        this.notes.correct(o,a);
        break;
      case "note":
        this.notes.edit(o, a);
        break;
      case "restoreLesson":
        restoreLesson(this.c,o,a);
        break;
      case "forgetRecovery":
        forgetRecovery(this.c,o,a);
        break;
      case "withdrawLesson": {
        if (a.confirm !== true) throw Error("Confirm withdrawal first.");
        withdraw(this.c, o, z.string().parse(a.id));
        break;
      }
      case "lessonDecision":
      case "learn": {
        const p = this.list(o).find((p) => p.id === a.id);
        if (!p) throw Error("Unknown project.");
        if (projectMemory(this.c, o, p).stale) throw Error(outdated);
        if(a.kind==="lessonDecision") decideLesson(this.c,o,p,a);
        else promote(this.c, o, p, a);
        break;
      }
      case "suggest": {
        const manager = this.c.people(o).find((p) => p.role === "Manager");
        const budget = this.c.r.admissionFor(o, manager?.id);
        if (budget.reason) throw Error(budget.reason);
        let evidence: string | undefined;
        if (a.source !== undefined) {
          const source = z.object({
            message: z.string().uuid(),
            lines: z.array(z.number().int().positive()).min(1).max(36),
            preview: z.string().min(1).max(3000),
          }).strict().parse(a.source);
          const turn = manager && this.c.history(o, manager.id).find(t => t.id === source.message);
          if (this.localChatOnly || this.pages.examples || !turn?.reply || turn.state !== "Answered" ||
              sharedPageLines(turn, source.lines, this.pages.choices(o).urls) !== source.preview)
            throw Error("The research changed. Choose the public lines again.");
          evidence = source.preview;
        }
        const seats = await this.c.suggest(
          o,
          z.string().parse(a.text),
          z.string().parse(a.id),
          evidence,
        );
        return { ...this.view(o), seats };
      }
      case "ask": {
        if (a.settings !== undefined)
          throw Error("Change agent settings in Team before messaging.");
        const id = z.string().parse(a.person);
        const schedule = this.deadlines.forOffice(o);
        const budget = this.c.r.admissionFor(o, id);
        const activeEvents = intent?.status ? new Set(this.c.r.db.prepare(
          "SELECT event FROM work WHERE office=? AND json_extract(body,'$.state')='Running'"
        ).all(o).map(row => row.event)) : undefined;
        const projects = this.list(o).map(p => ({
          ...(activeEvents && ["Planning","Assigned","Review"].includes(p.state) ? {
            quotaWait:this.quotaStatus(o,p),
            running: activeEvents.has("talk-"+p.step) || readEvents(p).some(event => activeEvents.has(event)),
            recoveryHeld: this.c.r.holds.recovery.blocked(o,"project",p.id),
            waitingFor: this.waitingFor(o,p)
          } : {}),
          ...p,
          lateTasks: schedule(p).lateTasks,
          correctionRuns: p.manager === id && p.reviewPause && !this.localChatOnly
            ? this.managerCorrection(o,p)?.extra : undefined,
          reviewReturns: p.manager === id && p.reviewPause && !projectMemory(this.c,o,p).stale
            ? reviewEscalation(o, p)
            : undefined,
        }));
        const current = projects
          .filter(
            (p) =>
              p.manager === id ||
              p.actor === id ||
              p.reads?.some((x) => x.employee === id) ||
              p.tickets.some((t) => t.employee === id),
          )
          .sort((a,b) => Number(!!b.reviewReturns) - Number(!!a.reviewReturns))
          .slice(0, 5)
          .map((p) => ({
            reviewReturns: p.reviewReturns,
            goal: p.goal.slice(0, 240),
            due: p.due,
            state: p.state,
            waiting:
              missed(p.watch) && !["Complete", "Canceled"].includes(p.state)
                ? "Founder decision on missed checkpoint"
                : budget.reason,
            task:
              p.recall || p.lessonIds
                ? undefined
                : p.tickets.at(-1)?.task.slice(0, 180),
            next: this.c.people(o).find((e) => e.id === p.actor)?.name,
            latest:
              p.leadConsultation || p.leadDirection || p.clarification || p.direction || p.reviewPause || p.recall || p.lessonIds
                ? undefined
                : p.afterStep
                  ? "Owner instructions queued for the next step"
                  : p.ownerPause
                    ? "Paused by owner"
                    : ["replace", "queued"].includes(p.log.at(-1)?.kind ?? "")
                      ? "Owner updated project instructions"
                      : p.log.at(-1)?.text.slice(0, 240),
          }));
        const turnId = z.string().parse(a.id);
        await this.c.ask(
          o,
          id,
          z.string().parse(a.text),
          turnId,
          a.recall === true,
          current,
          projects,
          undefined,
          a.selection,
          local,
          intent?.research,
          z.string().uuid().optional().parse(a.previousTurn),
          {reason:budget.reason,paused:this.paused(),nextCheck:budget.nextCheck},
          typeof a.autoStart === "boolean" ? a.autoStart : undefined,
          ({ goal, success }) => {
            if (this.paused() || this.localChatOnly) return null;
            if (
              !this.c
                .people(o)
                .some(
                  (e) =>
                    e.role === "Researcher" &&
                    !this.c.r.holds.employee(o, e.id).held,
                )
            )
              return null;
            const projectId = randomUUID();
            this.start(o, {
              id: projectId,
              goal,
              success,
              employee: "",
              due: "",
              limit: 20,
              recall: true,
              origin: { person: id, message: turnId },
            });
            autoStarted = true;
            return projectId;
          },
          async (ceoAction) => {
            if (this.paused() || this.localChatOnly) return;
            if (ceoAction === "resumeRecurring") {
              for (const wf of this.recurringOperations.view(o)) {
                if (wf.status === "paused") {
                  this.recurringOperations.setStatus(o, wf.id, "active");
                }
              }
            } else if (ceoAction === "runCeoOutreach") {
              await this.recurringOperations.processCeoAutonomousOutreach(o);
            } else if (
              typeof ceoAction === "object" &&
              ceoAction.kind === "setDailySendCap"
            ) {
              for (const wf of this.recurringOperations.view(o)) {
                if (wf.autoSend) {
                  this.recurringOperations.setAutoSend(
                    o,
                    wf.id,
                    true,
                    ceoAction.dailySendCap,
                  );
                }
              }
              await this.recurringOperations.processCeoAutonomousOutreach(o);
            }
          },
        );
        break;
      }
      case "start": {
        let selection:import("../projects/projects.ts").Project["websiteSelection"];
        if (a.inline !== undefined) {
          const brief = z
            .object({
              kind: z.literal("start"),
              planFirst: z.boolean().optional(),
              sharedLines: z.array(z.number().int().positive()).min(1).max(36).optional(),
              attachment: z.string().min(1).max(3000).optional(),
              document: documentInput.omit({pageToken:true}).strict().optional(),
              excerptRevision:z.string().optional(),
              inline: z.union([z.literal(true), z.literal("draft")]),
              teamRevision: z.string(),
              origin: z
                .object({
                  person: z.string(),
                  message:
                    a.inline === "draft"
                      ? z.never().optional()
                      : z.string().uuid(),
                })
                .strict(),
              goal: z.string().trim().min(1),
              success: z.string().trim().min(1),
              employee: z.string(),
              id: z.string().uuid(),
              due: z.string(),
              limit: z.number().int().min(3).max(20),
              recall: z.literal(false),
            })
            .strict()
            .parse(a);
          if (brief.sharedLines || brief.attachment) {
            const turn=this.c.history(o,brief.origin.person).find(t=>t.id===brief.origin.message);
            if (!brief.sharedLines || !brief.attachment || !turn?.reply || turn.state!=="Answered" ||
                brief.document || this.localChatOnly || this.pages.examples ||
                this.person(o,brief.origin.person).role!=="Manager" ||
                sharedPageLines(turn, brief.sharedLines, this.pages.choices(o).urls)!==brief.attachment)
              throw Error("The selected website evidence changed. Reopen the research and select the lines again.");
            const ids=brief.sharedLines;
            selection={
              url:turn.question.slice("Research from ".length),
              at:turn.at,
              digest:hashText(brief.attachment),
              lines:turn.research!.evidence.filter(x=>ids.includes(x.line)).sort((a,b)=>a.line-b.line)
            };
          }
          if (brief.document) {
            const sender=this.c.people(o).find(e=>e.id===brief.origin.person);
            if (brief.planFirst || !brief.employee ||
                !this.c.people(o).some(e=>e.role==="Researcher" && e.id===brief.employee) ||
                brief.document.employee!==brief.employee ||
                !sender || (sender.role!=="Manager" && sender.id!==brief.employee) ||
                brief.excerptRevision!==this.excerptRevision(o,brief.employee))
              throw Error("Review the current specialist and processing settings before sharing.");
          } else if(brief.excerptRevision) throw Error("Remove the expired document approval.");
          if (brief.teamRevision !== this.teamRevision(o))
            throw Error("Your team changed. Reload before assigning work.");
          if (needsOutcome(brief.goal))
            throw Error("Describe the result you want before assigning work.");
          if (
            !this.c
              .people(o)
              .some(
                (e) =>
                  e.role === "Researcher" &&
                  (!brief.employee || brief.employee === e.id),
              )
          )
            throw Error("Choose an active specialist in Team first.");
        }
        if (a.skills && !a.checklist && !a.reviewedGrants)
          throw Error("Review the current checklist assignments first.");
        if(a.writerChoice!==undefined){
          if(selection || this.localChatOnly) throw Error("Model suggestions are unavailable here.");
          assignWriter(this,o,a);
        } else if(a.backup!==undefined){
          if(!this.localDrafts||this.localChatOnly||selection) throw Error("Local backup is unavailable for this project.");
          this.localDrafts.arm(this,o,a);
        } else this.start(o, a, selection);
        break;
      }
      case "change": {
        const p = this.view(o).projects.find((x) => x.id === a.id);
        if ((a.correction || a.finding) && (!p || !a.impactKey || this.localChatOnly))
          throw Error("Review the current assignment before requesting changes.");
        if (a.impactKey !== undefined && (!p || p.impactKey!==a.impactKey))
          throw Error("The work changed. Review the latest assignment and queued instructions before confirming.");
        if (
          p?.running &&
          !["pause", "replace", "queue"].includes(String(a.op)) &&
          a.op !== "cancel" &&
          a.op !== "revokeLoan" &&
          a.op !== "revokeDocument"
        )
          throw Error("Wait for this step to finish or cancel the project.");
        if (a.backup !== undefined) {
          if (!this.localDrafts || this.localChatOnly || a.op !== "approvePlan")
            throw Error("Backup unavailable for this action.");
          this.localDrafts.arm(this,o,a);
        } else if (a.op === "appendTask") {
          if (this.localChatOnly) throw Error("AI work is off in this sample.");
          this.appendTask(o,a);
        } else this.change(o, a);
        if (p && a.op === "cancel") {
          this.c.r.stop(o, "talk-" + p.step);
          const backup=this.activeBackup(o,p);
          if(backup)this.c.r.stop(o,backup);
        }
        break;
      }
      default:
        throw Error("Unknown request.");
    }
    if (
      autoStarted ||
      a.kind === "monitor" ||
      a.kind === "start" ||
      a.kind === "change" ||
      a.kind === "answerQuestion"
    )
      void this.resume(o);
    return this.view(o);
  }
  override async advance(o:Office,p:import("../projects/projects.ts").Project){
    await super.advance(o,p);
    await this.localDrafts?.afterPrimary(this,o,p.id);
  }
  resume(scope = "*") {
    return this.dispatch.wake(scope, (scopes) => this.scan(scopes));
  }
  private async scan(scopes: ReadonlySet<string>) {
    if (this.paused()) return;
    try {
      this.reconcile();
      const scope = scopes.has("*") ? null : JSON.stringify([...scopes]);
      this.flagMissed(scope);
      for (let pass = 0; pass < 40 && !this.paused(); pass++) {
        let progress = this.ongoingGoals.step(this, scopes);
        const queued = this.c.r.db
          .prepare(
            "SELECT office,body FROM projects WHERE (? IS NULL OR office IN (SELECT value FROM json_each(?))) AND json_extract(body,'$.state') IN ('Assigned','Planning','Review') ORDER BY rowid",
          )
          .all(scope, scope);
        const priority = (row: (typeof queued)[number]) => {
          const p = JSON.parse(String(row.body));
          return rank[
            this.c.r.settings.get(String(row.office), p.actor, route(p))
              .priority
          ];
        };
        queued.sort((a, b) => priority(b) - priority(a));
        const candidates: { office: Office; project: import("../projects/projects.ts").Project }[] = [];
        const seen = new Set<string>();
        const now = Date.now();
        for (const row of queued) {
          if (this.paused()) return;
          const office = String(row.office) as Office;
          if (this.c.r.holds.state(office).held) continue;
          const p = JSON.parse(String(row.body)) as import("../projects/projects.ts").Project;
          const key = office + ":" + p.id;
          if (seen.has(key)) continue;
          if (p.stepRecovery?.nextRetryAt && p.stepRecovery.nextRetryAt > now) {
            this.scheduleRetry(office, p.id, p.stepRecovery.nextRetryAt);
            continue;
          }
          if (
            this.unmetDependencies(office, p).some(
              (dep) => dep.state !== "Canceled",
            )
          )
            continue;
          const current = this.c.r.db
            .prepare("SELECT revision FROM projects WHERE office=? AND id=?")
            .get(office, p.id);
          if (current?.revision !== p.revision) continue;
          seen.add(key);
          candidates.push({ office, project: p });
        }
        // Group into bounded parallel waves of up to 3 independent projects.
        const remaining = [...candidates];
        while (remaining.length && !this.paused()) {
          const wave: typeof candidates = [];
          const enforcedOfficesInWave = new Set<string>();
          for (let i = 0; i < remaining.length && wave.length < 3; ) {
            const item = remaining[i];
            const enforced = this.c.r.capacity(item.office).enforced;
            if (enforced && enforcedOfficesInWave.has(item.office)) {
              i++;
              continue;
            }
            if (enforced) enforcedOfficesInWave.add(item.office);
            wave.push(item);
            remaining.splice(i, 1);
          }
          if (!wave.length) break;
          const settled = await Promise.allSettled(
            wave.map(async ({ office, project: p }) => {
              const before = p.revision;
              try {
                await this.advance(office, p);
              } catch (error) {
                const changed = this.c.r.db
                  .prepare("SELECT revision FROM projects WHERE office=? AND id=?")
                  .get(office, p.id);
                if (
                  changed?.revision !== before &&
                  error instanceof Error &&
                  error.message.startsWith("Work changed")
                ) {
                  return true;
                }
                const detail =
                  error instanceof Error
                    ? error.message.replace(/[\r\n]+/g, " ").slice(0, 180)
                    : "unknown error";
                console.warn(
                  `Project step failed for ${office}/${p.id} (${detail}); continuing other pending work.`,
                );
                return false;
              }
              return before !== p.revision;
            }),
          );
          for (const outcome of settled) {
            if (outcome.status === "fulfilled" && outcome.value) {
              progress = true;
            }
          }
        }
        if (this.ongoingGoals.step(this, scopes)) progress = true;
        if (!progress) break;
      }
    } catch {
      console.warn(
        "Project changed during execution. Pending work will be checked again.",
      );
    }
  }
}
