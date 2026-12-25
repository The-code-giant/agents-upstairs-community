import {newInternalQuestion} from "../team/internalQuestion.ts";
import {outputKey,taskScopeIssue,correctionCost} from "../../src/projects/taskScope.ts";
import { staffing } from "../team/staffing.ts";
import {reportPeriod} from "../../src/reports/reportPeriod.ts";
import { initLessons, library, matching } from "../knowledge/lessons.ts";
import { checkPeerAllowance, readAllowance } from "../../src/research/readAllowance.ts";
import { projectMemory, outdated } from "../knowledge/projectMemory.ts";
import { evidence, type ReviewMark } from "../research/reviewEvidence.ts";
import type { PreviousGoalDraft } from "./previousGoalDrafts.ts";
import { addRuns, authorizeRuns, closeGrant, consent } from "../runtime/runOffer.ts";
import { missed, milestoneLabel, type Milestone } from "../../src/projects/milestone.ts";
import { CompanyGoals, goalRef } from "../operations/companyGoals.ts";
import {
  requests,
  createReads,
  newRead,
  reading,
  intact,
  settleReads,
  readEvents,
  type ReadTask,
} from "../research/independentReads.ts";
import {
  approveExcerpt,
  documentInput,
  documentSchema,
  privateReview,
  type DocumentReceipt,
} from "../knowledge/documentAccess.ts";
import { PageReader } from "../research/publicPage.ts";
import { screenNote } from "../workspace/vault.ts";
import { ManagerSkills, matches } from "../extensions/managerSkills.ts";
import { loanItem, loanRequest, type Loan } from "./projectAccess.ts";
import { recommendation } from "../team/staffing.ts";
import { CompanyArtifacts } from "./artifacts.ts";
import { ArtifactVerifications } from "./artifactVerifier.ts";

import { validate, type Choices, preferences } from "../runtime/runSettings.ts";
import { Registry } from "../extensions/extensions.ts";
import { z } from "zod";
import { randomUUID, createHash } from "node:crypto";
import type { Office } from "../../src/contracts.ts";
import type { Conversations } from "../conversation/conversations.ts";
import { chart } from "../team/organization.ts";

const sentence = z.string().trim().min(1).max(1500);
export const ticket = z.object({
  employee: z.string().min(1),
  task: sentence,
  criteria: sentence,
});
type Ticket = z.infer<typeof ticket> & {
  id: string;
  assignedBy?: string;
  firstWriter?: string;
  reviewRoute?: string[];
  needsReplacement?: boolean;
  dependsOn?: string;
  output?: string;
  accepted?: boolean;
  reviewers?: string[];
  automaticCorrection?: boolean | "confirmed";
  original?: string;
  correction?: string;
  feedback?: string;
};
const routing = z
  .object({
    Planning: preferences.optional(),
    Assigned: preferences.optional(),
    Review: preferences.optional(),
  })
  .strict();
function checked(value: unknown) {
  const result = routing.parse(value ?? {});
  for (const v of Object.values(result)) validate(v);
  return result;
}
export function route(p: Project) {
  if((p.clarification || p.leadConsultation) && p.actor===p.manager)return {...p.settings,...p.routing?.Review};
  if(p.state==="Assigned" && p.writerChoice?.step===p.step && p.writerChoice?.employee===p.actor)
    return p.writerChoice.settings;
  const state =
    p.state === "Planning" || p.state === "Assigned" ? p.state : "Review";
  if (p.state === "Needs input") {
    const last = p.tickets.at(-1);
    const next = p.ownerPause ?? (last && !last.accepted ? (last.output ? "Review" : "Assigned") : "Planning");
    return { ...p.settings, ...p.routing?.[next] };
  }
  return { ...p.settings, ...p.routing?.[state] };
}
type LeadQuestion = {
  stage: "Planning" | "Review";
  lead: string;
  binding: string;
  text: string;
  at: number;
};
type Question = {
  reportMonth?:string;
  id: string;
  actor: string;
  stage: "Planning" | "Review" | "Assigned";
  ticket?: string;
  text: string;
  supervisor: string;
  asked: number;
};
type Activity = {
  handover?: {from:string; to:string};
  mark?: ReviewMark;
  replyTo?: Question;
  returned?: boolean;
  at: number;
  person: string;
  text: string;
  actorName?: string;
  revision?: number;
  event?: string;
  ticket?: string;
  digest?: string;
  kind?:
    | "revisePlan"
    | "pause"
    | "replace"
    | "queued"
    | "research"
    | "goal"
    | "assignment"
    | "planning"
    | "draft"
    | "review"
    | "blocked"
    | "settings"
    | "comment"
    | "continue"
    | "accept"
    | "cancel"
    | "delegate"
    | "revise";
};
export const hashText = (text: string) =>
  createHash("sha256").update(text).digest("hex");
export function grantDigest(grants: { employee: string; nonce: string }[]) {
  return hashText(
    JSON.stringify(grants.map((x) => x.employee + ":" + x.nonce).sort()),
  );
}
export function reviewDigest(office: Office, p: Project) {
  return digestAt(office, p, Date.now());
}
export function acceptedDraft(office: Office, p: Project) {
  const a = p.approval;
  return (
    !!a &&
    p.state === "Complete" &&
    a.scope === "internal" &&
    a.revision + 1 === p.revision &&
    digestAt(office, { ...p, state: "Ready", revision: a.revision }, a.at) ===
      a.digest
  );
}
function digestAt(office: Office, p: Project, at: number) {
  if (
    !intact(office, p) ||
    reading(p) ||
    p.state !== "Ready" ||
    !p.reviewUntil ||
    p.reviewUntil <= at ||
    !p.summary?.trim() ||
    !p.tickets.length ||
    p.tickets.some(
      (t) => !t.accepted || !t.output?.trim() || !evidence(office, p, t).valid,
    )
  )
    return;
  return hashText(
    JSON.stringify([
      "internal-v3",
      ...(p.receipts?.some((r) => r.memory?.length)
        ? [
            [
              "memory-v1",
              p.receipts
                .filter((r) => r.memory?.length)
                .map((r) => [r.actor, r.event, r.memory]),
            ],
          ]
        : []),
      ...p.log.flatMap((e,i)=>e.handover ? [["handover-v1",i,e.ticket,e.revision,e.handover.from,e.handover.to,e.text]] : []),
      p.log.filter((e) => e.kind === "review").map((e) => e.mark?.proof),
      p.reviewUntil,
      office,
      p.id,
      p.revision,
      p.manager,
      p.goal,
      ...(p.ongoing ? [["ongoing-v1", p.ongoing]] : []),
      ...(p.followUp ? [["follow-up-v1", p.followUp]] : []),
      ...(p.success ? [["success-v1", p.success, p.due, p.limit]] : []),
      p.attachment,
      ...(p.websiteSelection ? [["website-selection-v1",p.origin,p.websiteSelection]] : []),
      p.summary,
      ...(p.reads
        ? [
            [
              "reads-v1",
              p.reads.map((t) => [
                t.employee,
                t.question,
                t.step,
                t.pin,
                t.digest,
                t.result,
              ]),
            ],
          ]
        : []),
      ...(p.document?.state === "Released"
        ? [
            [
              "source-v1",
              p.document.employee,
              p.document.fileHash,
              p.document.first,
              p.document.last,
              p.document.excerptHash,
              p.document.releasedHash,
              p.document.page?.url,
              p.document.page?.at,
              p.document.page?.sample,
              p.document.page?.hash,
            ],
          ]
        : []),
      p.tickets.map((t) => [
        t.id,
        t.employee,
        t.dependsOn,
        t.task,
        t.criteria,
        t.output,
        t.reviewers,
      ]),
    ]),
  );
}
const conversationOrigin = z
  .object({
    person: z.string().min(1).max(160),
    message: z.string().uuid().optional(),
  })
  .strict();
export type Project = {
  publicResearch?: true;
  webSearch?: true;
  researchReassignments?: string[];
  researchRetries?: number;
  writerChoice?: {permission:string;step:string;employee:string;proof:string;settings:Choices};
  backupApproval?: {id:string;step:string;expires:number};
  baseLimit?: number;
  planFirst?: boolean;
  proposal?: z.infer<typeof ticket> & {
    evidenceKey?: string;
    reason: string;
    team: string;
    digest: string;
    reviewers: string[];
  };
  watch?: Milestone;
  question?: Question;
  leadConsultation?: LeadQuestion;
  leadDirection?: LeadQuestion & { source: "manager" | "standing" };
  leadRounds?: string[];
  clarification?: { ticket: string; worker: string; text: string; at?: number };
  direction?: { ticket: string; worker: string; text: string; at?: number; source?: "manager" | "standing" | "owner" };
  stepRecovery?: {
    step: string;
    attempts: number;
    code?: string;
    detail?: string;
    nextRetryAt?: number;
  };
  success?: string;
  followUp?: string;
  reads?: ReadTask[];
  afterStep?: { text: string; at: number };
  ownerPause?: "Planning" | "Assigned" | "Review";
  reviewPause?: { ticket: string; digest: string; unchanged?: boolean };
  origin?: z.infer<typeof conversationOrigin>;
  handoffRequired?: boolean;
  indirectDepartures?: string[];
  reviewUntil?: number;
  approval?: {
    scope: "internal";
    digest: string;
    revision: number;
    at: number;
  };

  routing?: z.infer<typeof routing>;
  receipts?: {
    webSearchCount?: number;
    memory?: string[];
    previousGoalDrafts?: PreviousGoalDraft[];
    stage: string;
    actor: string;
    at: number;
    settings?: Choices;
    tokens?: number;
    usage?: import("../runtime/cli.ts").Usage;
    result: string;
    event: string;
  }[];

  id: string;
  goal: string;
  manager: string;
  due: string;
  limit: number;
  used: number;
  revision: number;
  state:
    | "Planning"
    | "Assigned"
    | "Review"
    | "Needs input"
    | "Ready"
    | "Complete"
    | "Canceled";
  actor: string;
  step: string;
  tickets: Ticket[];
  queuedRevisions?: Ticket[];
  log: Activity[];
  briefing?: { from: string; to: string; task: string; criteria: string }[];
  managerPermission?: string;
  managerOutcome?: string;
  loan?: Loan;
  grants?: string[];
  checklist?: string;
  staleSkills?: boolean;
  settings?: Choices;
  lessonIds?: string[];
  recall: boolean;
  summary?: string;
  reason?: string;
  document?: DocumentReceipt;
  attachment?: string;
  dependsOnProjects?: string[];
  websiteSelection?: {url:string;at:number;digest:string;lines:{line:number;text:string}[]};
  ongoing?: {
    managerRuns?: true;
    department?: string;
    goalId: string;
    sourceGoalIds?: string[];
    previousGoalId?: string;
    slot: 1 | 2 | 3;
    maxAssignments?: number;
    prior?: { projectId: string; task: string; summary: string };
    completedTasks?: string[];
    previousGoalDrafts?: PreviousGoalDraft[];
    authorizeHire?: true;
    authorizeFollowUp?: true;
    followUpGoal?: string;
  };
};
export {outputKey};
const checkpoint = z
  .object({
    target: z.enum(["draft", "ready"]),
    deadline: z.number().int().positive().max(8640000000000000),
  })
  .strict();
const create = z.object({
  publicResearch: z.literal(true).optional(),
  webSearch: z.literal(true).optional(),
  planFirst: z.boolean().optional(),
  watch: checkpoint.optional(),
  companyGoal: goalRef.optional(),
  success: sentence.optional(),
  followUp: sentence.optional(),
  reads: requests.optional(),
  origin: conversationOrigin.optional(),
  routing: routing.optional(),
  settings: preferences.optional(),
  id: z.string().uuid(),
  goal: sentence,
  document: documentInput.optional(),
  attachment: z.string().max(3000).optional(),
  due: z.union([z.literal(""), z.iso.date()]),
  limit: z.number().int().min(1).max(20),
  employee: z.string(),
  managerPermission: z.string().uuid().optional(),
  loan: loanRequest.optional(),
  skills: z.boolean().optional(),
  checklist: z.string().min(1).max(96).optional(),
  reviewedGrants: z.string().length(64).optional(),
  lessonId: z.string().max(60).optional(),
  recall: z.boolean(),
});
export class Projects {
  readonly pages: PageReader;
  readonly companyGoals: CompanyGoals;
  readonly artifacts: CompanyArtifacts;
  readonly verifications: ArtifactVerifications;
  constructor(readonly c: Conversations) {
    this.artifacts = new CompanyArtifacts(c.r.db);
    this.verifications = new ArtifactVerifications(c.r.db);
    this.companyGoals = new CompanyGoals(
      c,
      (o, p) => acceptedDraft(o, p) && !projectMemory(c, o, p).stale,
    );
    c.r.db.exec(
      "CREATE TABLE IF NOT EXISTS projects(office TEXT,id TEXT,revision INTEGER,body TEXT,PRIMARY KEY(office,id))",
    );
    c.r.db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS project_question ON projects(office,json_extract(body,'$.origin.message')) WHERE json_extract(body,'$.origin.message') IS NOT NULL",
    );
    initLessons(c);
    documentSchema(c.r.db);
    this.pages = new PageReader(c.r.lab.examples, (o) => c.r.holds.state(o));
  }
  list(o: Office) {
    return this.c.r.db
      .prepare("SELECT body FROM projects WHERE office=? ORDER BY rowid DESC")
      .all(o)
      .map((row) => JSON.parse(String(row.body)) as Project);
  }
  unmetDependencies(
    o: Office,
    p: Project,
  ): { id: string; label: string; state: string }[] {
    if (!p.dependsOnProjects?.length) return [];
    const unmet: { id: string; label: string; state: string }[] = [];
    const stmt = this.c.r.db.prepare(
      "SELECT body FROM projects WHERE office=? AND id=?",
    );
    for (const id of p.dependsOnProjects) {
      const row = stmt.get(o, id);
      if (!row) continue;
      const upstream = JSON.parse(String(row.body)) as Project;
      if (upstream.state !== "Ready" && upstream.state !== "Complete") {
        unmet.push({
          id,
          label: upstream.ongoing?.department || "Primary assignment",
          state: upstream.state,
        });
      }
    }
    return unmet;
  }
  person(o: Office, id: string) {
    const e = this.c.people(o).find((p) => p.id === id);
    if (!e) throw Error("Choose a current employee.");
    return e;
  }
  supervisor(o: Office, id: string) {
    const name = this.person(o, id).name;
    const lead = chart(this.c, o).find((s) => s.name === name)?.lead;
    return (
      this.c.people(o).find((e) => e.name === lead)?.id ||
      this.c.people(o).find((e) => e.role === "Manager")!.id
    );
  }
  firstInvalid(o: Office, p: Project) {
    const stale = p.tickets.findIndex((ticket) => {
      if (!ticket.accepted || !evidence(o, p, ticket).valid) return true;
      let prior = ticket.employee;
      const reviewers = ticket.reviewers ?? [];
      if (!reviewers.length || reviewers.at(-1) !== p.manager) return true;
      const ceoEscalationOverride =
        reviewers.length === 1 &&
        reviewers[0] === p.manager &&
        p.log.some(
          (e) =>
            e.ticket === ticket.id &&
            e.kind === "settings" &&
            (e.text.startsWith("Escalated repeated department review returns") ||
              e.text.startsWith("Manager recovery escalated paused review to ")),
        );
      if (ceoEscalationOverride) {
        try {
          this.person(o, p.manager);
          return false;
        } catch {
          return true;
        }
      }
      try {
        for (const reviewer of reviewers) {
          if (reviewer === prior || this.supervisor(o, prior) !== reviewer)
            return true;
          this.person(o, reviewer);
          prior = reviewer;
        }
      } catch {
        return true;
      }
      return false;
    });
    return stale;
  }
  revisionStart(o: Office, p: Project) {
    const stale = this.firstInvalid(o, p);
    return stale < 0 ? p.tickets.length - 1 : stale;
  }
  currentReview(o: Office, p: Project) {
    if (
      p.queuedRevisions?.length ||
      this.firstInvalid(o, p) !== -1 ||
      projectMemory(this.c, o, p).stale
    )
      return;

    return reviewDigest(o, p);
  }
  log(
    p: Project,
    person: string,
    text: string,
    kind: NonNullable<Activity["kind"]>,
    digest?: string,
  ) {
    p.log.push({
      at: Date.now(),
      person,
      text,
      kind,
      digest,
      ticket: p.tickets.at(-1)?.id,
    });
  }
  stamp(o: Office, p: Project) {
    const roster = this.c.r.team.get(o).employees;
    for (let i = p.log.length - 1; i >= 0; i--) {
      const item = p.log[i];
      if (!item.kind || item.revision !== undefined) break;
      item.revision = p.revision;
      item.actorName = roster.find((e) => e.id === item.person)?.name;
      if (p.receipts?.at(-1)?.event === "talk-" + p.step)
        item.event = "talk-" + p.step;
    }
  }
  reviewRoute(o: Office, writer: string, manager: string) {
    const route: string[] = [];
    let id = writer;
    while (id !== manager) {
      id = this.supervisor(o, id);
      if (id === writer || route.includes(id))
        throw Error("Invalid reporting chain.");
      route.push(id);
    }
    return route;
  }
  validPlanner(o: Office, p: Project) {
    if (p.actor === p.manager) return true;
    try {
      let from = p.manager;
      for (const link of p.briefing ?? []) {
        if (
          link.from !== from ||
          this.supervisor(o, link.to) !== from ||
          link.to === p.manager
        )
          return false;
        from = link.to;
      }
      return (
        from === p.actor &&
        chart(this.c, o).some((s) => s.lead === this.person(o, from).name)
      );
    } catch {
      return false;
    }
  }
  assign(o: Office, p: Project, data: unknown, author: string) {
    const t = ticket.parse(data);
    this.c.r.holds.requireAvailable(o, t.employee);
    if (this.person(o, t.employee).role !== "Researcher")
      throw Error("Select a specialist for the work.");
    const previous = p.tickets.at(-1);
    if (previous && !previous.accepted)
      throw Error("Previous task still open.");
    const reviewRoute = this.reviewRoute(o, t.employee, p.manager);
    if (
      author !== "Owner" &&
      (author !== p.actor ||
        (author !== p.manager &&
          (previous ||
            p.state !== "Planning" ||
            !this.validPlanner(o, p) ||
            reviewRoute[0] !== author)))
    )
      throw Error("Only the assigned lead can assign a direct report.");
    p.tickets.push({
      ...t,
      id: randomUUID(),
      assignedBy: author,
      firstWriter: t.employee,
      reviewRoute,
      dependsOn: previous?.id,
    });
    p.state = "Assigned";
    p.actor = t.employee;
    this.log(
      p,
      author,
      "Assigned to " + this.person(o, t.employee).name + " · " + t.task,
      "assignment",
    );
  }
  taskOptions(o: Office, p: Project) {
    if (p.state !== "Ready" || !this.currentReview(o, p)) return;
    if (
      p.document ||
      p.loan ||
      p.grants?.length ||
      p.checklist ||
      p.managerPermission ||
      p.staleSkills ||
      p.reads?.length ||
      p.recall ||
      p.lessonIds?.length ||
      p.receipts?.some((r) => r.memory?.length)
    )
      return {
        reason:
          "Start a fresh brief to review access to sources, notes or skills separately.",
        choices: [],
      };
    if (missed(p.watch) || this.c.r.holds.state(o).held)
      return {
        reason: "Resolve the checkpoint or office pause first.",
        choices: [],
      };
    const team = this.planRoster(o);
    const choices = this.c.people(o).flatMap((person) => {
      if (!this.c.r.team.authorized(o, person.id)) return [];
      const reviewers = this.reviewRoute(o, person.id, p.manager);
      if (
        !reviewers.length ||
        [person.id, ...reviewers].some(
          (id) => this.c.r.holds.employee(o, id).held,
        )
      )
        return [];
      const runs = 1 + reviewers.length;
      const extra = Math.max(0, p.used + runs - p.limit);
      if (p.limit + extra > 20) return [];
      const scope = hashText(
        JSON.stringify([
          team,
          p.id,
          p.revision,
          p.step,
          p.used,
          p.limit,
          person.id,
          reviewers,
          extra,
        ]),
      );
      return [{ employee: person.id, reviewers, runs, extra, scope }];
    });
    return {
      reason: choices.length
        ? ""
        : p.used >= 19
          ? "Project limit reached. Start a fresh brief."
          : "No available specialist and review chain fits within 20 runs.",
      choices,
    };
  }
  appendTask(o: Office, input: unknown) {
    const a = ticket
      .extend({
        kind: z.literal("change"),
        op: z.literal("appendTask"),
        id: z.string().uuid(),
        revision: z.number().int(),
        digest: z.string().length(64),
        scope: z.string().length(64),
        extra: z.number().int().min(0).max(20),
        confirm: z.literal(true),
      })
      .strict()
      .parse(input);
    const p = this.list(o).find((x) => x.id === a.id);
    if (
      !p ||
      p.revision !== a.revision ||
      this.currentReview(o, p) !== a.digest
    )
      throw Error("Review the latest project before adding work.");
    const quote = this.taskOptions(o, p)?.choices.find(
      (q) => q.employee === a.employee,
    );
    if (!quote || quote.scope !== a.scope || quote.extra !== a.extra)
      throw Error(
        "The team, access or allowance changed. Review the assignment again.",
      );
    const issue = taskScopeIssue(p.goal, p.tickets, a.task, a.criteria);
    if (issue) throw Error(issue);
    addRuns(p, quote.extra);
    delete p.summary;
    delete p.reviewUntil;
    this.assign(o, p, a, "Owner");
    this.log(
      p,
      "Owner",
      "Approved one dependent task and its review chain. Additional runs: " +
        quote.extra +
        ". Internal only.",
      "settings",
      a.digest,
    );
    this.save(o, p);
  }
  managerSkills() {
    const { db, team } = this.c.r;
    return new ManagerSkills(db, team, new Registry(db, team));
  }
  planRoster(o: Office) {
    return hashText(
      JSON.stringify([
        o,
        this.c.people(o).map((e) => [e.id, e.name, e.role, e.specialty]),
        chart(this.c, o),
      ]),
    );
  }
  planEvidence(p: Project) {
    return p.websiteSelection
      ? hashText(JSON.stringify([p.origin, p.websiteSelection, p.attachment]))
      : undefined;
  }
  proposalBlock(o: Office, p: Project) {
    const plan = p.proposal;
    if (!plan) return;
    if (plan.evidenceKey !== this.planEvidence(p))
      return "The public evidence changed. Cancel and choose the source lines again.";
    if (plan.team !== this.planRoster(o))
      return "The team changed. Ask for a new plan.";
    if (
      [plan.employee, ...plan.reviewers].some(
        (id) => this.c.r.holds.employee(o, id).held,
      )
    )
      return "A teammate is paused. Resume them in Team or ask for a new plan.";
    if (missed(p.watch)) return "Resolve the missed milestone first.";
    if (this.c.r.holds.state(o).held)
      return "Resume the office before assigning work.";
  }
  private decidePlan(o: Office, p: Project, input: unknown) {
    const decision = z
      .object({
        kind: z.literal("change").optional(),
        id: z.literal(p.id),
        revision: z.literal(p.revision),
        op: z.enum(["approvePlan", "replan"]),
        increase: consent.optional(),
        digest: z.string(),
        text: sentence.optional(),
      })
      .strict()
      .parse(input);
    const plan = p.proposal;
    if (
      !plan ||
      !p.planFirst ||
      plan.digest !== decision.digest ||
      p.state !== "Needs input" ||
      p.actor !== p.manager ||
      p.document ||
      p.afterStep ||
      p.reads ||
      p.question ||
      p.reviewPause ||
      p.handoffRequired ||
      p.tickets.length
    )
      throw Error("Review the current plan first.");
    if (decision.op === "approvePlan") {
      const issue = this.proposalBlock(o, p);
      if (issue) throw Error(issue);
      if (decision.text)
        throw Error("Ask for a new plan to change instructions.");
      authorizeRuns(this, o, p, decision.increase);
      if (p.limit > 20 || p.used + 1 + plan.reviewers.length > p.limit)
        throw Error(
          "Insufficient project runs for this draft and review chain.",
        );
      this.log(
        p,
        "Owner",
        "Approved one internal assignment and its review chain. No additional permissions.",
        "settings",
        plan.digest,
      );
      this.assign(o, p, plan, "Owner");
    } else {
      if (decision.increase)
        throw Error("A new plan cannot spend a draft increase.");
      if (!decision.text) throw Error("Describe what should change.");
      if (p.used >= p.limit)
        throw Error(
          "No planning runs left. Cancel and start with a new allowance.",
        );
      screenNote(decision.text);
      this.log(p, "Owner", decision.text, "revisePlan", plan.digest);
      p.state = "Planning";
    }
    delete p.proposal;
    delete p.reason;
    this.save(o, p);
  }
  protected excerptRevision(o: Office, employee: string, overrides: Choices = {}) {
    const r = this.c.r;
    const person = this.c.people(o).find(e => e.id === employee);
    const { model, effort } = r.settings.get(o, employee, overrides);
    return hashText(JSON.stringify([o, employee, person?.name, r.scope(), model, effort]));
  }
  start(
    o: Office,
    input: unknown,
    selection?: Project["websiteSelection"],
    ongoing?: Project["ongoing"],
    dependsOnProjects?: string[],
  ) {
    const a = create.parse(input);
    if (a.publicResearch) {
      if (a.employee || a.planFirst || a.reads || a.attachment || a.document || a.loan ||
          a.recall || a.lessonId || a.managerPermission || a.skills || a.checklist ||
          a.reviewedGrants || a.origin || a.followUp || a.companyGoal || selection || ongoing || dependsOnProjects?.length || a.limit < 3)
        throw Error("Public research needs a standalone manager goal, at least three runs and no private material or connected tools.");
      screenNote([a.goal, a.success].filter(Boolean).join(" "));
    }
    if (
      a.planFirst &&
      (a.employee ||
        a.reads ||
        a.document ||
        a.loan ||
        a.managerPermission ||
        a.skills ||
        a.checklist ||
        a.reviewedGrants ||
        a.followUp ||
        a.recall ||
        a.limit < 3)
    )
      throw Error(
        "Plan first requires a manager, one internal result, at least three runs and no additional permissions.",
      );
    if (a.employee) this.c.r.holds.requireAvailable(o, a.employee);
    if (
      a.followUp &&
      (!outputKey(a.followUp) || outputKey(a.followUp) === outputKey(a.goal))
    )
      throw Error(
        "Name a separate follow-up result, different from the project goal.",
      );
    if (
      a.followUp &&
      this.c.people(o).filter((e) => e.role === "Researcher").length < 2
    )
      throw Error("Add a second specialist or remove the follow-up.");
    if (a.origin) {
      const { person, message } = a.origin;
      if (!["Manager", "Researcher"].includes(this.person(o, person).role))
        throw Error("Choose an active chat or remove the chat link.");
      if (
        message &&
        !this.c.r.db
          .prepare(
            "SELECT 1 FROM dialogue WHERE office=? AND person=? AND id=? AND state='Answered' AND length(trim(reply))>0 AND NOT EXISTS(SELECT 1 FROM dialogue_scope s WHERE s.office=dialogue.office AND s.id=dialogue.id)",
          )
          .get(o, person, message)
      )
        throw Error(
          "The original reply is unavailable. Remove the chat link to continue.",
        );
    }
    const manager = this.c.people(o).find((e) => e.role === "Manager")!.id;
    const validDependsOn = dependsOnProjects
      ? [...new Set(dependsOnProjects.filter((id) => id && id !== a.id))]
      : [];
    const cleanSourceGoalIds = ongoing?.sourceGoalIds
      ? [
          ...new Set(
            ongoing.sourceGoalIds.filter(
              (id) =>
                typeof id === "string" &&
                id.trim().length > 0 &&
                id !== ongoing.goalId,
            ),
          ),
        ].slice(0, 4)
      : [];
    const normalizedOngoing: Project["ongoing"] = ongoing
      ? (() => {
          const { sourceGoalIds: _sourceGoalIds, ...rest } = ongoing;
          return cleanSourceGoalIds.length
            ? { ...rest, sourceGoalIds: cleanSourceGoalIds }
            : rest;
        })()
      : undefined;
    const p: Project = {
      ...(a.publicResearch ? {publicResearch:true as const} : {}),
      ...(a.webSearch ? {webSearch:true as const} : {}),
      planFirst: a.planFirst,
      origin: a.origin,
      success: a.success,
      followUp: a.followUp,
      attachment: a.attachment,
      ...(selection ? {websiteSelection:selection}:{}),
      ...(normalizedOngoing ? { ongoing: normalizedOngoing } : {}),
      ...(validDependsOn.length ? { dependsOnProjects: validDependsOn } : {}),
      routing: checked(a.routing),
      settings: a.settings ? validate(a.settings) : undefined,
      id: a.id,
      goal: a.goal,
      due: a.due,
      limit: a.limit,
      used: 0,
      revision: 0,
      manager,
      actor: manager,
      state: "Planning",
      tickets: [],
      step: randomUUID(),
      log: [],
      recall: a.recall,
    };
    if (a.lessonId) {
      const l = library(this.c, o).find((l) => l.id === a.lessonId && l.usable);
      if (
        !l ||
        l.goal !== p.goal ||
        (l.success ?? "") !== (p.success ?? "") ||
        (l.followUp ?? "") !== (p.followUp ?? "") ||
        a.document ||
        a.planFirst ||
        a.reads ||
        (a.employee && a.employee !== manager && l.employee !== a.employee)
      )
        throw Error("Select a current lesson for this assignment.");
      p.lessonIds = [a.lessonId];
    }
    if (a.watch) p.watch = this.watchFor(o, p, a.watch, a.employee);
    if (a.reads) {
      if (
        a.document ||
        a.managerPermission ||
        a.loan ||
        a.skills ||
        a.checklist ||
        a.reviewedGrants ||
        a.recall
      )
        throw Error(
          "Use only shared reference material with independent reads.",
        );
      createReads(this.c.r, o, p, a.employee, a.reads);
      const minimum = readAllowance(
        a.reads.length,
        this.reviewRoute(o, a.employee, p.manager),
      );
      if (p.limit < minimum)
        throw Error(
          "Independent reads, writing and the review chain require at least " +
            minimum +
            " runs.",
        );
    }
    if (a.document) {
      if (a.attachment || this.person(o, a.employee).role !== "Researcher")
        throw Error("Choose one specialist and remove shared material first.");
      p.document = approveExcerpt(a.document, a.employee);
      p.document.processor = this.excerptRevision(o, a.employee, {
        ...p.settings, ...p.routing?.Assigned
      });
      if (a.document.pageToken)
        p.document.page = this.pages.verify(
          o,
          a.document.pageToken,
          p.document,
          a.document.text,
        );
    }
    if (a.managerPermission) {
      const permission = this.managerSkills()
        .list(o)
        .find((x) => x.token === a.managerPermission);
      if (
        !permission ||
        !matches(permission, p.goal) ||
        a.employee ||
        a.skills ||
        a.loan ||
        a.checklist ||
        a.reviewedGrants
      )
        throw Error("Review manager access and the project goal again.");
      p.managerPermission = permission.token;
      this.log(
        p,
        "Owner",
        "Allowed one manager installation of " +
          permission.title +
          " v" +
          permission.version +
          " for " +
          this.person(o, permission.employee).name,
        "settings",
      );
    }
    if (a.loan) {
      const { id, hash, employee } = a.loan;
      const item = loanItem(
        new Registry(this.c.r.db, this.c.r.team),
        o,
        a.loan,
      );
      if (
        !item ||
        employee !== a.employee ||
        a.skills ||
        a.checklist ||
        a.reviewedGrants ||
        item.employee === employee ||
        item.shares.some((x) => x.employee === employee)
      )
        throw Error(
          "Checklist access changed. Choose the specialist and review the checklist again.",
        );
      p.loan = {
        id,
        hash,
        employee,
        title: item.spec.title,
        version: item.spec.version,
        nonce: randomUUID(),
      };
    }
    if (a.skills) {
      const available = new Registry(this.c.r.db, this.c.r.team).checklists(o);
      const selected = a.checklist
        ? available.filter(
            (x) => x.employee === a.employee && x.nonce === a.checklist,
          )
        : available;
      if (
        (a.checklist && !selected.length) ||
        (a.reviewedGrants !== undefined &&
          a.reviewedGrants !== grantDigest(available))
      )
        throw Error("Checklist access changed. Review the project again.");
      p.checklist = a.checklist;
      p.grants = selected.map((x) => x.employee + ":" + x.nonce);
    }
    this.log(p, "Owner", p.goal, "goal");
    if (p.loan)
      this.log(
        p,
        "Owner",
        "Project-only checklist · " +
          p.loan.title +
          " v" +
          p.loan.version +
          " for " +
          this.person(o, p.loan.employee).name +
          " · " +
          p.loan.hash,
        "settings",
      );
    if (a.employee && a.employee !== manager)
      this.assign(
        o,
        p,
        {
          task: p.goal,
          employee: a.employee,
          criteria:
            a.success ??
            "Deliver the requested result with supporting evidence and gaps.",
        },
        "Owner",
      );
    if (p.lessonIds && p.tickets.length && !matching(this.c, o, p).length)
      throw Error(
        "Check the assignment and success criteria against the selected lesson.",
      );
    const lookup =
      !p.tickets.length &&
      !a.attachment &&
      recommendation(this.c.r, o, p.goal, this.c.people(o));
    if (lookup) {
      p.state = "Needs input";
      p.reason =
        lookup +
        " To assign work, add instructions and choose Resume. Otherwise cancel the project.";
      this.log(p, manager, p.reason, "blocked");
    }
    this.stamp(o, p);
    const db = this.c.r.db;
    db.exec("SAVEPOINT new_project");
    try {
      const inserted = db
        .prepare("INSERT OR IGNORE INTO projects VALUES(?,?,0,?)")
        .run(o, p.id, JSON.stringify(p));
      if (
        !inserted.changes &&
        a.origin?.message &&
        db
          .prepare(
            "SELECT 1 FROM projects WHERE office=? AND json_extract(body,'$.origin.message')=?",
          )
          .get(o, a.origin.message)
      )
        throw Error("Already linked to work. Open the project from chat.");
      if (!inserted.changes && a.origin)
        throw Error("Project ID already exists. Refresh Work before retrying.");
      if (p.document && a.document) {
        if (!inserted.changes) throw Error("Project already exists.");
        db.prepare("INSERT INTO private_excerpts VALUES(?,?,?,?,NULL)").run(
          o,
          p.id,
          p.document.nonce,
          a.document.text,
        );
      }
      if (a.companyGoal) {
        if (!inserted.changes) throw Error("Project already exists.");
        this.companyGoals.act(o, {
          op: "link",
          ...a.companyGoal,
          project: p.id,
          attach: true,
        });
      }
      db.exec("RELEASE new_project");
      if (a.document?.pageToken) this.pages.consume(a.document.pageToken);
    } catch (e) {
      db.exec("ROLLBACK TO new_project; RELEASE new_project");
      throw e;
    }
  }
  private interrupt(
    o: Office,
    p: Project,
    op: "queue" | "pause" | "replace",
    text?: string,
    queuedAt?: number,
  ) {
    const stage = p.state;
    if (stage !== "Planning" && stage !== "Assigned" && stage !== "Review")
      throw Error("The step ended. Check the current draft or decision.");
    const db = this.c.r.db,
      event = "talk-" + p.step;
    const events = readEvents(p);
    if (op !== "pause" && !text) throw Error("Enter instructions first.");
    if (text) screenNote(text);
    if (op === "replace" && queuedAt !== p.afterStep?.at)
      throw Error(
        "The queued note changed. Review it before replacing instructions.",
      );
    if (op === "queue") {
      if (p.document?.state === "Approved")
        throw Error("Review or revoke private access first.");
      // Keep the worker's exact revision and access pins valid. One writer wins.
      const result = db
        .prepare(
          `UPDATE projects SET body=json_set(body,'$.afterStep',json(?))
      WHERE office=? AND id=? AND revision=? AND json_extract(body,'$.step')=?
      AND json_extract(body,'$.afterStep') IS NULL
      AND EXISTS(SELECT 1 FROM work WHERE office=? AND event IN (SELECT value FROM json_each(?)) AND json_extract(body,'$.state')='Running')`,
        )
        .run(
          JSON.stringify({ text, at: Date.now() }),
          o,
          p.id,
          p.revision,
          p.step,
          o,
          JSON.stringify(events.length ? events : [event]),
        );
      if (!result.changes)
        throw Error(
          "The step ended or an instruction is already queued. Refresh the project.",
        );
      return;
    }
    if (events.length) settleReads(this, o, p, true);
    this.chargeInterruptedStep(o, p);
    const privateInput = p.document?.state === "Approved";
    if (op === "replace" && (privateInput || p.used >= p.limit))
      throw Error(
        "Pause first. Check private access and remaining runs before continuing.",
      );
    if (privateInput) p.document!.state = "Revoked";
    this.withdrawInstall(p);
    if (p.afterStep) {
      this.log(
        p,
        "Owner",
        "Withdrew queued instruction · " + p.afterStep.text,
        "settings",
      );
      delete p.afterStep;
    }
    if(p.clarification){
      p.actor=p.clarification.worker;
      delete p.clarification;
    }
    if (p.leadConsultation) {
      p.actor = p.leadConsultation.lead;
      delete p.leadConsultation;
    }
    if(op==="replace") delete p.direction;
    if (op === "pause") {
      p.ownerPause = stage;
      p.state = "Needs input";
      p.reason =
        "Paused by you. Give instructions to resume." +
        (privateInput
          ? " Private access ended. Resuming will omit the excerpt."
          : "");
      this.log(p, "Owner", p.reason, "pause");
    } else {
      this.log(p, "Owner", text!, "replace");
      if (stage === "Assigned" && p.tickets.length) {
        delete p.tickets.at(-1)!.feedback;
        delete p.tickets.at(-1)!.automaticCorrection;
      }
    }
    this.save(o, p);
    this.c.r.stop(o, event);
    for (const e of events) this.c.r.stop(o, e);
  }
  protected withdrawInstall(p: Project) {
    if (!p.managerPermission) return;
    delete p.managerPermission;
    p.managerOutcome =
      "Instructions changed. No checklist will be installed under the original request.";
    this.log(p, "System", p.managerOutcome, "settings");
  }
  protected chargeInterruptedStep(o: Office, p: Project, source: Pick<Project, "actor"|"state"> = p) {
    if (!["Planning", "Assigned", "Review"].includes(source.state)) return;
    const event = "talk-" + p.step;
    const row = this.c.r.db
      .prepare("SELECT body FROM work WHERE office=? AND event=?")
      .get(o, event);
    if (!row || p.receipts?.some((r) => r.event === event)) return;
    const job = JSON.parse(String(row.body)) as import("../runtime/runner").Job;
    if (!job.attempts.length || job.employee !== source.actor) return;
    p.used += job.attempts.length;
    (p.receipts ??= []).push({
      event,
      at: Date.now(),
      stage: source.state,
      actor: source.actor,
      settings: job.settings,
      result: job.state==="Waiting for quota" ? "Provider limit" : "Interrupted",
      usage: job.attempts.length===1 ? job.attempts[0].usage : undefined,
      tokens: job.attempts.every((a) => a.tokens !== undefined)
        ? job.attempts.reduce((n, a) => n + a.tokens!, 0)
        : undefined,
    });
  }
  protected standingDirection(p: Project, request: NonNullable<Project["clarification"]>) {
    p.actor = request.worker;
    delete p.clarification;
    p.direction={...request,source:"standing",text:"Use a clear internal format, including a compact appendix if helpful. State assumptions and missing evidence. Do not invent facts, expand scope or take external action. Return the best supported draft for review."};
    this.log(p,"System","Applied standing drafting rules to reserve the remaining runs for writing and manager review.","settings");
  }
  // Only internal drafting choices. Permissions and the final review are unchanged.
  protected consultManager(o: Office, p: Project, text: string) {
    const task = p.tickets.at(-1);
    if (!task || p.state !== "Assigned" || task.employee !== p.actor || p.actor===p.manager || p.document ||
        p.clarification || task.output || task.accepted || task.needsReplacement ||
        !task.reviewRoute?.length || task.reviewRoute.at(-1)!==p.manager ||
        JSON.stringify(task.reviewRoute)!==JSON.stringify(this.reviewRoute(o,p.actor,p.manager)))
      throw Error("Check the current assignment before consulting the manager.");
    screenNote(text);
    const reserve = 1 + task.reviewRoute.length;
    const remaining = p.limit - p.used;
    if (p.direction?.ticket===task.id && p.direction.worker===p.actor &&
        !(newInternalQuestion(p,text) && !this.c.r.capacity(o).enforced && remaining>reserve) &&
        !(p.publicResearch && remaining > reserve && (p.researchRetries ?? 0) < 2)) {
      p.state="Needs input";
      p.reason="The specialist could not produce a draft after manager guidance. Work stopped to avoid a repeated question. Review the assignment or change the specialist.";
      this.log(p, "System", p.reason, "blocked");
      return;
    }
    if (p.publicResearch && p.direction?.ticket === task.id) {
      p.researchRetries = (p.researchRetries ?? 0) + 1;
      delete p.direction;
    }
    this.log(p,p.actor,"Asked the manager · "+text,"settings");
    const request = { ticket: task.id, worker: p.actor, text, at: Date.now() };
    if (remaining <= reserve) {
      if (remaining < reserve) {
        p.state="Needs input";
        p.reason="The remaining runs cannot cover drafting and the required reviews. Check the project allowance.";
        this.log(p,"System",p.reason,"blocked");
        return;
      }
      // Save the last runs for the author and every required reviewer.
      this.standingDirection(p, request);
      return;
    }
    p.clarification=request;
    p.actor=p.manager;
  }
  askOwner(o: Office, p: Project, text: string,reportMonth?:string) {
    const stage = p.state;
    if (
      !["Planning", "Review", "Assigned"].includes(stage) ||
      !text.trim() ||
      p.document?.state === "Private draft" ||
      p.document?.state === "Approved"
    )
      throw Error("Not a project question");
    screenNote(text);
    const q: Question = {
      ...(reportMonth?{reportMonth}:{}),
      id: randomUUID(),
      actor: p.actor,
      stage: stage as Question["stage"],
      ticket: p.tickets.at(-1)?.id,
      text,
      supervisor: this.supervisor(o, p.actor),
      asked: Date.now(),
    };
    if (p.managerPermission) {
      delete p.managerPermission;
      p.managerOutcome =
        "Planning stopped for a question. No new checklist will be installed.";
      this.log(p, p.manager, p.managerOutcome, "settings");
    }
    p.question = q;
    p.state = "Needs input";
    p.reason = text;
    this.log(p, q.actor, text, "blocked", q.id);
  }
  replacementOptions(o: Office, input: unknown) {
    const a = z.object({
      kind: z.literal("replacementOptions"),
      project: z.string().uuid(),
      revision: z.number().int().nonnegative(),
      ticket: z.string().uuid(),
    }).strict().parse(input);
    const p = this.list(o).find(x => x.id === a.project && x.revision === a.revision);
    if (!p?.handoffRequired || p.state !== "Needs input")
      throw Error("Refresh to get the latest work.");
    const index = this.revisionStart(o,p);
    const ticket = p.tickets[index];
    if (!ticket || ticket.id !== a.ticket)
      throw Error("Refresh to get the latest task.");
    const r = this.c.r;
    const pool = this.c.people(o).filter(e => {
      if (e.role !== "Researcher" || !r.team.authorized(o,e.id) ||
          (!index && p.reads?.some(x => x.employee === e.id))) return false;
      try {
        return this.reviewRoute(o,e.id,p.manager).every(id =>
          (id === p.manager || r.team.authorized(o,id)) && !r.holds.employee(o,id).held);
      } catch { return false; }
    });
    const fit = staffing(r,o,ticket.task,pool,p.id);
    if (!fit) return [];
    return fit.workers.filter(w => fit.best.includes(w.name)).slice(0,3).map(w => ({
      id:w.id, name:w.name, active:w.active,
      reason: [fit.target + (w.duty ? " duties" : " match"),
        w.match.length ? w.match.join(", ") : "",
        fit.compare ? w.firstPass+" of "+w.accepted+" comparable drafts accepted on first pass" : "",
      ].filter(Boolean).join(" · "),
    }));
  }
  protected reportAlternates(o:Office,p:Project){
    const q=p.question;
    if(!q?.reportMonth || q.stage!=="Assigned" || p.document || p.loan || p.reads || p.recall ||
        p.checklist || p.grants?.length || p.handoffRequired || p.reviewPause || p.afterStep ||
        p.tickets.at(-1)?.output || this.firstInvalid(o,p)!==p.tickets.length-1) return [];
    const r=this.c.r;
    const eligible=this.c.people(o).filter(e=>e.id!==q.actor && e.role==="Researcher" &&
      !r.holds.employee(o,e.id).held && r.team.authorized(o,e.id));
    const fit=staffing(r,o,p.goal+" "+q.text,eligible,p.id);
    return eligible.map(e=>({id:e.id,name:e.name,specialty:e.specialty,
      recommended:!!fit?.best.includes(e.name)})).sort((a,b)=>Number(b.recommended)-Number(a.recommended));
  }
  peerProcessor(o: Office,p: Project,id: string) {
    return this.excerptRevision(o,id,p.settings);
  }
  protected peerRetries(o: Office,p: Project) {
    if (p.state!=="Needs input" || p.reads?.length!==1 || p.reads[0].result) return;
    const t=p.tickets[0], r=this.c.r;
    if(!t) return [];
    return this.c.people(o).filter(e=>e.role==="Researcher" && e.id!==t.employee &&
      !t.reviewRoute?.includes(e.id) && !r.holds.employee(o,e.id).held && r.team.authorized(o,e.id))
      .map(e=>({id:e.id,name:e.name,processor:this.peerProcessor(o,p,e.id),
        model:r.settings.get(o,e.id,p.settings).model,effort:r.settings.get(o,e.id,p.settings).effort}));
  }
  protected peerChoices(o: Office,p: Project) {
    const q=p.question, task=p.tickets[0], r=this.c.r;
    if(!q || q.stage!=="Assigned" || q.reportMonth || q.actor!==p.actor ||
      !p.attachment?.trim() || p.document || p.reads || p.recall || p.loan || p.grants?.length ||
      p.checklist || p.lessonIds?.length || p.managerPermission || p.handoffRequired ||
      p.reviewPause || p.afterStep || p.ownerPause || p.staleSkills || p.tickets.length!==1 ||
      !task?.reviewRoute || task.employee!==q.actor || task.output || task.original || task.automaticCorrection ||
      q.ticket!==task.id || r.holds.employee(o,q.actor).held || !r.team.authorized(o,q.actor)) return;
    try {
      const reviewers=this.reviewRoute(o,q.actor,p.manager);
      if(JSON.stringify(reviewers)!==JSON.stringify(task.reviewRoute)) return;
      for(const value of [p.goal,p.attachment,q.text]) screenNote(value);
      const allowance=checkPeerAllowance(p.used,reviewers.length,p.limit);
      if(!allowance.ok) return;
      const candidates=this.c.people(o).filter(e=>e.role==="Researcher" && e.id!==q.actor &&
        !reviewers.includes(e.id) && !r.holds.employee(o,e.id).held && r.team.authorized(o,e.id));
      const fit=staffing(r,o,q.text,candidates,p.id);
      const options=candidates.map(e=>{
        const settings=r.settings.get(o,e.id,p.settings);
        const proof=hashText(JSON.stringify([o,p.id,p.revision,q,p.goal,p.attachment,p.limit,p.used,
          reviewers,e.specialty,this.excerptRevision(o,e.id,p.settings)]));
        return {id:e.id,name:e.name,specialty:e.specialty,model:settings.model,effort:settings.effort,
          proof,recommended:!!fit?.best.includes(e.name)};
      }).sort((a,b)=>Number(b.recommended)-Number(a.recommended));
      if(options.length) return {options,runs:allowance.needed-p.used};
    } catch {return;}
  }
  answerOwner(o: Office, input: unknown) {
    const a = z
      .object({
        kind: z.literal("answerQuestion"),
        manager: z.literal(true).optional(),
        id: z.string().uuid(),
        revision: z.number().int(),
        question: z.string().uuid(),
        actor: z.string(),
        text: sentence.optional(),
        peer:z.object({id:z.string().min(1),proof:z.string().length(64),confirm:z.literal(true)}).strict().optional(),
        reassign:z.string().min(1).optional(),
        report: documentInput.omit({pageToken:true}).strict().optional(),
        excerptRevision:z.string().optional(),
        extra: z.number().int().min(1).max(3).optional(),
      })
      .strict()
      .parse(input);
    const p = this.list(o).find((x) => x.id === a.id);
    if (!p || p.revision !== a.revision || !p.question)
      throw Error(
        "This question changed or was already resolved. Refresh the project.",
      );
    if (projectMemory(this.c, o, p).stale) throw Error(outdated);
    const q = p.question;
    const t = p.tickets.at(-1);
    if (
      p.state !== "Needs input" ||
      p.actor !== a.actor ||
      q.actor !== a.actor ||
      q.id !== a.question ||
      q.text !== p.reason ||
      q.ticket !== t?.id ||
      p.handoffRequired ||
      p.reviewPause ||
      p.ownerPause ||
      p.afterStep ||
      p.staleSkills ||
      p.document?.state === "Private draft" ||
      p.document?.state === "Approved" ||
      !intact(o, p) ||
      reading(p) ||
      this.supervisor(o, q.actor) !== q.supervisor ||
      (q.stage === "Planning" &&
        q.actor !== p.manager &&
        (p.briefing?.at(-1)?.to !== q.actor ||
          p.briefing.at(-1)?.from !== q.supervisor)) ||
      (q.stage === "Assigned" && t?.employee !== q.actor) ||
      (q.stage === "Review" &&
        (!t?.output ||
          this.supervisor(o, t.reviewers?.at(-1) ?? t.employee) !== q.actor))
    )
      throw Error(
        "The question or reporting line changed. Check Work before continuing.",
      );
    if(a.manager){
      const reviews=t?.reviewRoute?.length??1;
      const increase=p.limit-p.used<1+reviews ? 2+reviews-(p.limit-p.used) : 0;
      if(q.stage!=="Assigned" || q.reportMonth || p.document || a.peer || a.reassign || a.report ||
        a.text!==undefined || a.excerptRevision!==undefined || !t || p.direction?.ticket===t.id ||
        (a.extra??0)!==increase || increase>3 || p.limit+increase>20) throw Error("Review the current question and allowance.");
      this.c.r.holds.requireAvailable(o,q.actor);
      this.c.r.holds.requireAvailable(o,p.manager);
      if(increase){
        addRuns(p,increase);
        this.log(p,"Owner","Approved "+increase+" additional runs for manager guidance, drafting and review.","settings");
      }
      p.state="Assigned";
      delete p.reason;
      delete p.question;
      this.consultManager(o,p,q.text);
      this.save(o,p);
      return;
    }
    if(a.peer){
      const choice=this.peerChoices(o,p)?.options.find(e=>e.id===a.peer!.id && e.proof===a.peer!.proof);
      if(!choice || a.reassign!==undefined || a.extra!==undefined || a.text!==undefined ||
        a.report || a.excerptRevision!==undefined) throw Error("Review this question and the available specialists again.");
      p.reads=[{...newRead(o,p,{employee:choice.id,question:q.text},1),processor:this.peerProcessor(o,p,choice.id)}];
      p.state="Assigned";
      delete p.question;
      delete p.reason;
      this.log(p,"Owner","Asked "+choice.name+" to check the shared reference for "+this.person(o,q.actor).name+".","assignment",q.id);
      this.save(o,p);
      return;
    }
    if(a.reassign){
      const next=this.reportAlternates(o,p).find(e=>e.id===a.reassign);
      if(!next || !t || !q.reportMonth || a.text!==undefined || a.report || a.extra || a.excerptRevision)
        throw Error("Review the current report assignment again.");
      const route=this.reviewRoute(o,next.id,p.manager);
      t.reviewRoute=route;
      t.employee=next.id;
      t.assignedBy="Owner";
      delete t.automaticCorrection;
      delete t.correction;
      delete t.original;
      delete t.reviewers;
      delete t.feedback;
      p.actor=next.id;
      const note="Report request reassigned to "+next.name+". No file shared.";
      this.log(p,"Owner",note,"assignment");
      p.question={...q,actor:next.id,id:randomUUID(),supervisor:this.supervisor(o,next.id),asked:Date.now(),
        text:"Select the "+q.reportMonth+" report for the new specialist."};
      p.reason=p.question.text;
      this.save(o,p);
      return;
    }
    if(a.report){
      if(!q.reportMonth || q.stage!=="Assigned" || p.document || a.text!==undefined ||
         !reportPeriod(a.report.text,q.reportMonth) ||
         this.person(o,q.actor).role!=="Researcher" ||
         a.excerptRevision!==this.excerptRevision(o,q.actor,route(p)))
        throw Error("Review the requested month, recipient and processing settings again.");
      this.c.r.holds.requireAvailable(o,q.actor);
      const receipt=approveExcerpt(a.report,q.actor);
      p.document={...receipt,name:"monthly-report.txt",reportMonth:q.reportMonth,processor:a.excerptRevision};
    }else{
      if(!a.text || a.excerptRevision!==undefined || q.reportMonth) throw Error("Answer the current request.");
      screenNote(a.text);
    }
    if (p.used >= p.limit + (a.extra ?? 0))
      throw Error("Approve additional runs before answering.");
    if (a.extra) {
      if (p.used < p.limit || p.limit + a.extra > 20)
        throw Error("Check the project allowance.");
      addRuns(p, a.extra);
      this.log(
        p,
        "Owner",
        "Approved " +
          a.extra +
          " additional runs to answer a project question.",
        "settings",
      );
    }

    p.state = q.stage;
    delete p.reason;
    delete p.question;
    delete p.stepRecovery;
    if(a.report && p.document){
      this.log(p,"Owner","Report received for "+q.reportMonth+". Waiting for specialist validation.","settings",q.id);
      const db=this.c.r.db;
      db.exec("SAVEPOINT supply_report");
      try{
        this.save(o,p);
        db.prepare("INSERT INTO private_excerpts VALUES(?,?,?,?,NULL)").run(o,p.id,p.document.nonce,a.report.text);
        db.exec("RELEASE supply_report");
      }catch(e){
        db.exec("ROLLBACK TO supply_report; RELEASE supply_report");
        throw e;
      }
      return;
    }
    this.log(p, "Owner", a.text!, "continue", q.id);
    p.log.at(-1)!.replyTo = q;
    this.save(o, p);
  }
  private watchFor(
    o: Office,
    p: Project,
    input: z.infer<typeof checkpoint>,
    employee?: string,
  ): Milestone {
    if (input.deadline <= Date.now())
      throw Error("Choose a future checkpoint.");
    if (input.target === "draft" && p.log.some((e) => e.kind === "draft"))
      throw Error("A draft already exists. Choose the review milestone.");
    const writer = employee || p.tickets.at(-1)?.employee;
    const lead = writer ? this.supervisor(o, writer) : p.manager;
    return { ...input, id: randomUUID(), lead };
  }
  monitor(o: Office, input: unknown) {
    const a = z
      .object({
        kind: z.literal("monitor"),
        id: z.string().uuid(),
        revision: z.number().int(),
        prior: z.string().uuid().nullable(),
        watch: checkpoint.optional(),
        confirm: z.literal(true),
      })
      .strict()
      .parse(input);
    const p = this.list(o).find((x) => x.id === a.id);
    if (
      !p ||
      p.revision !== a.revision ||
      (p.watch?.id ?? null) !== a.prior ||
      ["Ready", "Complete", "Canceled"].includes(p.state) ||
      p.afterStep
    )
      throw Error("Refresh and review this project again.");
    if (p.watch && missed(p.watch))
      this.log(
        p,
        "System",
        "Missed " +
          milestoneLabel(p.watch.target) +
          " · " +
          new Date(p.watch.deadline).toISOString() +
          " · Recovery lead " +
          (this.c.people(o).find((e) => e.id === p.watch!.lead)?.name ??
            "Former employee"),
        "blocked",
      );
    if (a.watch) {
      if (p.watch && missed(p.watch) && p.watch.delivered)
        throw Error("A late result is here. Review it before continuing.");
      p.watch = this.watchFor(o, p, a.watch);
    } else {
      if (!p.watch || p.watch.released) throw Error("No active checkpoint.");
      p.watch.released = Date.now();
    }
    this.log(
      p,
      "Owner",
      a.watch
        ? milestoneLabel(a.watch.target) +
            " checkpoint set for " +
            new Date(a.watch.deadline).toISOString()
        : "Checkpoint removed. Existing limits and approvals still apply.",
      "settings",
    );
    this.save(o, p, true);
  }
  // This is a durable inbox condition, not an inference or a new task.
  // Never invalidate a live worker's step or revision when time crosses a deadline.
  flagMissed(scope: string | null, now = Date.now()) {
    this.c.r.db
      .prepare(
        `UPDATE projects SET body=json_set(body,'$.watch.raised',?)
     WHERE (? IS NULL OR office IN (SELECT value FROM json_each(?)))
     AND json_extract(body,'$.watch.deadline')<=?
     AND json_extract(body,'$.watch.raised') IS NULL
     AND json_extract(body,'$.watch.released') IS NULL
     AND json_extract(body,'$.watch.delivered') IS NULL
     AND json_extract(body,'$.state') NOT IN ('Canceled','Complete')`,
      )
      .run(now, scope, scope, now);
  }
  save(o: Office, p: Project, keepStep = false) {
    if (p.leadConsultation && (p.state !== p.leadConsultation.stage || p.actor !== p.manager)) {
      if (p.state === "Needs input" && p.actor === p.manager && !p.handoffRequired)
        p.actor = p.leadConsultation.lead;
      delete p.leadConsultation;
    }
    if (p.leadDirection && (p.actor !== p.leadDirection.lead || p.state !== p.leadDirection.stage))
      delete p.leadDirection;
    if(p.clarification && (p.state!=="Assigned" || p.actor!==p.manager || p.tickets.at(-1)?.id!==p.clarification.ticket)){
      if(p.state==="Needs input" && p.actor===p.manager)p.actor=p.clarification.worker;
      delete p.clarification;
    }
    if(p.direction && (p.tickets.at(-1)?.id!==p.direction.ticket || p.tickets.at(-1)?.employee!==p.direction.worker || p.state==="Canceled"))delete p.direction;
    if (["Needs input", "Ready", "Complete", "Canceled"].includes(p.state))
      closeGrant(this, p);
    if (["Ready", "Complete", "Canceled"].includes(p.state))
      delete p.stepRecovery;
    const w = p.watch;
    if (w && !w.released) {
      const at = Date.now();
      const old = this.c.r.db
        .prepare(
          "SELECT json_extract(body,'$.watch.raised') raised FROM projects WHERE office=? AND id=? AND json_extract(body,'$.watch.id')=?",
        )
        .get(o, p.id, w.id);
      if (old?.raised) w.raised = Number(old.raised);
      if (
        !w.delivered &&
        (w.target === "ready"
          ? p.state === "Ready"
          : p.log.some((e) => e.kind === "draft"))
      )
        w.delivered = at;
      if (missed(w, at)) w.raised ??= at;
    }
    if (
      p.question &&
      (p.state !== "Needs input" ||
        p.reason !== p.question.text ||
        p.actor !== p.question.actor ||
        p.handoffRequired)
    )
      delete p.question;
    if (p.afterStep) {
      this.log(
        p,
        "Owner",
        "Withdrew queued instruction · " + p.afterStep.text,
        "settings",
      );
      delete p.afterStep;
    }
    if (p.state !== "Needs input" || p.handoffRequired) delete p.ownerPause;
    if (p.state !== "Needs input") delete p.indirectDepartures;
    // A settings change, refusal or owner intervention can retire a waiting
    // checkpoint before the usual supervisor receipt is created.
    if(!keepStep && !p.receipts?.some(item=>item.event==="talk-"+p.step)) {
      const previous=this.c.r.db.prepare(`SELECT json_extract(p.body,'$.state') stage,
        json_extract(p.body,'$.actor') actor FROM projects p JOIN work w
        ON w.office=p.office AND w.event='talk-'||json_extract(p.body,'$.step')
        WHERE p.office=? AND p.id=? AND p.revision=? AND json_extract(p.body,'$.step')=?
        AND json_extract(w.body,'$.state') IN ('Waiting for quota','Budget paused','Quiet hours')
        AND json_array_length(w.body,'$.attempts')>0`).get(o,p.id,p.revision,p.step);
      if(previous) {
        this.chargeInterruptedStep(o, p, {
          state: previous.stage as Project["state"],
          actor: String(previous.actor),
        });
      }
    }
    const rev = p.revision++;
    this.stamp(o, p);
    if (!keepStep) p.step = randomUUID();
    if (
      !this.c.r.db
        .prepare(
          "UPDATE projects SET revision=?,body=? WHERE office=? AND id=? AND revision=?",
        )
        .run(p.revision, JSON.stringify(p), o, p.id, rev).changes
    )
      throw Error("Work changed. Refresh before editing.");
  }
  activeBackup(o:Office,p:Project){
    const last=p.receipts?.at(-1);
    if(last?.result!=="Local attempt reserved")return;
    if(this.c.r.db.prepare("SELECT 1 FROM work WHERE office=? AND event=? AND json_extract(body,'$.state')='Running'").get(o,last.event))return last.event;
  }
  managerCorrection(o:Office,p:Project) {
    const t=p.tickets.at(-1), pause=p.reviewPause;
    if(!pause || missed(p.watch) || this.c.r.holds.recovery.blocked(o,"project",p.id) || pause.unchanged || !t?.output || t.output.length>6000 || p.state!=="Needs input" ||
       p.document || p.handoffRequired || p.staleSkills || p.afterStep || p.queuedRevisions?.length ||
       p.question || p.ownerPause || p.actor!==p.manager || t.id!==pause.ticket || t.accepted ||
       t.needsReplacement || this.revisionStart(o,p)!==p.tickets.length-1 ||
       this.c.r.holds.state(o).held || projectMemory(this.c,o,p).stale || !intact(o,p))return;
    const proof=evidence(o,p,t);
    const version=proof.versions.at(-1), index=version?.findings.at(-1);
    if(!proof.bound || version?.hash!==pause.digest || index===undefined ||
       p.log.filter(e=>e.returned && e.ticket===t.id).length!==1)return;
    const finding=p.log[index];
    if(!finding.returned || finding.person!==p.manager || !finding.mark ||
       !finding.text.trim() || finding.text.length>1500 || p.log[version.entry].person!==t.employee)return;
    try {
      const route=this.reviewRoute(o,t.employee,p.manager);
      if(!route.length || JSON.stringify(route)!==JSON.stringify(t.reviewRoute))return;
      for(const id of [t.employee,...route])this.c.r.holds.requireAvailable(o,id);
      screenNote(finding.text);
      screenNote(t.output);
      const runs=1+route.length;
      const extra=runs-(p.limit-p.used);
      if(extra<1 || extra>3 || p.limit+extra>20)return;
      return {proof:finding.mark.proof,feedback:finding.text,runs,extra,writer:t.employee};
    } catch { return; }
  }
  change(o: Office, input: unknown) {
    const a = z
      .object({
        id: z.string().uuid(),
        revision: z.number().int(),
        digest: z.string().optional(),
        finding: z.string().length(64).optional(),
        correction: z.object({
          proof: z.string().length(64),
          runs: z.number().int().positive().max(20),
          extra: z.number().int().min(0).max(20),
        }).strict().optional(),
        queuedAt: z.number().int().optional(),
        peerProcessor: z.string().length(64).optional(),
        readers: z.array(z.string()).min(1).max(3).optional(),
        increase: consent.optional(),
        readIncrease: z.number().int().min(0).max(4).optional(),
        extraRuns: z.number().int().min(1).max(3).optional(),
        release: z.string().trim().min(1).max(6000).optional(),
        ticket: z.string().optional(),
        routing: routing.optional(),
        op: z.enum([
          "approvePlan",
          "replan",
          "queue",
          "pause",
          "replace",
          "settings",
          "revokeLoan",
          "revokeDocument",
          "releaseDraft",
          "cancel",
          "accept",
          "comment",
          "revise",
          "delegate",
          "continue",
        ]),
        settings: preferences.optional(),
        text: sentence.optional(),
        employee: z.string().optional(),
      })
      .parse(input);
    const p = this.list(o).find(
      (x) => x.id === a.id && x.revision === a.revision,
    );
    if (!p || ["Complete", "Canceled"].includes(p.state))
      throw Error("Refresh to get the latest work.");
    if (a.op!=="cancel" && this.activeBackup(o,p)) throw Error("Wait for the local draft or cancel the project.");
    if (
      !["cancel", "revokeDocument", "revokeLoan", "pause"].includes(a.op) &&
      projectMemory(this.c, o, p).stale
    )
      throw Error(outdated);
    const selected = a.correction ? p.tickets.findIndex(t => t.id === a.ticket) : this.revisionStart(o,p);
    if (a.finding) {
      const offer=this.managerCorrection(o,p);
      if(!offer || a.op!=="revise" || a.text!==undefined || a.employee!==offer.writer ||
         a.extraRuns!==offer.extra || a.finding!==offer.proof || a.correction || a.increase ||
         a.readIncrease || a.release || a.readers || a.routing || a.settings ||
         a.ticket!==p.reviewPause?.ticket || a.digest!==p.reviewPause?.digest)
        throw Error("Review the current manager feedback and allowance.");
      a.text=offer.feedback;
    }
    if (a.correction) {
      if (!["revise","delegate"].includes(a.op) || !a.text || !a.employee ||
          selected < 0 || this.currentReview(o,p) !== a.correction.proof ||
          this.c.r.holds.state(o).held || a.extraRuns || a.increase || a.readIncrease)
        throw Error("Review the latest task and its dependencies before changing it.");
      const chain = this.reviewRoute(o,a.employee,p.manager);
      const cost = correctionCost(p,selected,chain.length);
      if (cost.ceiling || cost.extra !== a.correction.extra || cost.runs !== a.correction.runs)
        throw Error("Check the allowance for every affected draft and review.");
      for (const id of new Set([a.employee,...chain,...p.tickets.slice(selected+1).flatMap(t=>[t.employee,...(t.reviewers??[])])]))
        this.c.r.holds.requireAvailable(o,id);
    }
    if (a.op === "approvePlan" || a.op === "replan")
      return this.decidePlan(o, p, input);
    if (a.increase && a.op !== "continue")
      throw Error("Review the selected action first.");
    if (p.proposal && a.op !== "cancel")
      throw Error("Review the proposed plan before continuing.");
    if (p.question && a.op === "continue")
      throw Error("Answer the current question to resume this project.");
    if (
      p.handoffRequired &&
      (a.op === "continue" ||
        (["revise", "delegate"].includes(a.op) && !a.employee))
    )
      throw Error("Choose the next specialist before continuing.");
    if (a.op === "pause" || a.op === "queue" || a.op === "replace")
      return this.interrupt(o, p, a.op, a.text, a.queuedAt);
    if (
      p.afterStep &&
      !["cancel", "revokeLoan", "revokeDocument"].includes(a.op)
    )
      throw Error("Pause or replace the queued instruction first.");
    let handover: Activity["handover"];
    const events = readEvents(p);
    if (
      p.reads &&
      (a.op === "revise" || a.op === "delegate") &&
      selected === 0 &&
      p.reads.some((t) => t.employee === a.employee)
    )
      throw Error("Choose a writer who is not a reader.");
    if (events.length) {
      if (a.op === "cancel") settleReads(this, o, p, true);
      else if (a.op === "continue" && p.state === "Needs input") {
        const writer = p.tickets[0]?.employee;
        const assigned = a.readers ?? p.reads!.map((t) => t.employee);
        if (assigned.length !== p.reads!.length || new Set([...assigned, writer]).size !== assigned.length + 1)
          throw Error("Choose a different specialist for each read and a separate writer.");
        for (const [index, t] of p.reads!.entries()) {
          if (t.result && t.employee !== assigned[index])
            throw Error("Completed observations cannot be reassigned.");
          if (t.result) continue;
          this.c.r.holds.requireAvailable(o, assigned[index]);
          if (!this.c.r.team.authorized(o, assigned[index]))
            throw Error("Select a replacement for each unavailable reader.");
          if (p.reads!.length===1) {
            const peer=this.peerRetries(o,p)?.find(e=>e.id===assigned[index] && e.processor===a.peerProcessor);
            if(!peer) throw Error("Review the specialist and processing settings before resuming.");
            t.processor=peer.processor;
          }
          if (t.employee !== assigned[index]) {
            const replacement = {
              employee: assigned[index],
              question: t.question,
            };
            Object.assign(t, newRead(o, p, replacement));
            this.log(
              p,
              "Owner",
              "Reassigned read to " + this.person(o, replacement.employee).name,
              "assignment",
            );
          }
        }
        const increase = Math.max(
          0,
          p.used +
            readAllowance(events.length, p.tickets[0]?.reviewRoute) -
            p.limit,
        );
        if ((a.readIncrease ?? 0) !== increase || p.limit + increase > 20)
          throw Error(
            "Check the additional runs needed for the remaining reads.",
          );
        addRuns(p, increase);
        if (increase)
          this.log(
            p,
            "Owner",
            "Allowed " +
              increase +
              " additional project runs for remaining work.",
            "settings",
          );
      }
    }
    const d = p.document;
    if (a.op === "releaseDraft") {
      const t = p.tickets.at(-1);
      if (
        !d ||
        d.state !== "Private draft" ||
        p.state !== "Needs input" ||
        !a.release ||
        !a.digest ||
        a.digest !== d.draftHash ||
        !t ||
        t.employee !== d.employee ||
        !privateReview(this.c.r.db, o, p.id, p.revision).draft
      )
        throw Error("Review the private draft first.");
      if (
        JSON.stringify(t.reviewRoute) !==
        JSON.stringify(this.reviewRoute(o, t.employee, p.manager))
      )
        throw Error(
          "Reporting lines changed. Revoke the document before reassigning work.",
        );
      screenNote(a.release);
      d.releasedHash = hashText(a.release);
      d.state = "Released";
      t.output = a.release;
      t.reviewers = [];
      t.feedback = undefined;
      this.log(p, "Owner", a.release, "draft", d.releasedHash);
      this.log(
        p,
        "Owner",
        "Approved text for team review",
        "settings",
        d.releasedHash,
      );
      p.state = "Review";
      p.actor = this.supervisor(o, d.employee);
      delete p.reason;
      this.save(o, p);
      return;
    }
    if (a.op === "revokeDocument") {
      if (!d || !["Approved", "Private draft"].includes(d.state))
        throw Error("Document access ended.");
      const event = "talk-" + p.step;
      this.chargeInterruptedStep(o, p);
      d.state = "Revoked";
      p.state = "Needs input";
      p.reason = "Document access revoked. Resume without the excerpt.";
      this.log(p, "Owner", p.reason, "blocked");
      this.save(o, p);
      this.c.r.stop(o, event);
      return;
    }
    if (d?.state === "Private draft" && a.op !== "cancel")
      throw Error("Review or discard the private draft first.");
    if (a.op === "revokeLoan") {
      if (!p.loan) throw Error("Project access already ended.");
      const event = "talk-" + p.step;
      this.chargeInterruptedStep(o, p);
      this.log(
        p,
        "Owner",
        "Revoked project-only access to " + p.loan.title,
        "settings",
      );
      delete p.loan;
      if (["Planning", "Assigned", "Review"].includes(p.state)) {
        p.state = "Needs input";
        p.reason =
          "Project checklist revoked. Give instructions to continue without it.";
      }
      this.save(o, p);
      this.c.r.stop(o, event);
      return;
    }
    const index = selected;
    const correcting = a.op === "revise" || a.op === "delegate";
    // An explicit manual revision can separately authorize extra runs with its own instructions.
    if (a.extraRuns && (!p.reviewPause || !correcting || (!a.finding && !a.text?.trim())))
      throw Error("Only a paused correction can add runs here.");
    if (p.reviewPause) {
      const pause = p.reviewPause;
      if (a.op === "continue" || a.op === "accept")
        throw Error("Review the feedback and request a specific revision.");
      if (correcting) {
        const rejected = p.tickets.find((t) => t.id === pause.ticket);
        if (
          p.state !== "Needs input" ||
          !rejected?.output ||
          a.digest !== pause.digest ||
          hashText(rejected.output) !== pause.digest ||
          a.ticket !== p.tickets[index]?.id ||
          !a.text
        )
          throw Error(
            "Check the current draft and add correction instructions.",
          );
        const required =
          1 +
          this.reviewRoute(
            o,
            a.employee || p.tickets[index].employee,
            p.manager,
          ).length;
        const remaining = p.limit - p.used;
        const increase = a.extraRuns ?? 0;
        if (
          (increase && remaining >= required) ||
          remaining + increase < required ||
          p.limit + increase > 20
        )
          throw Error(
            "Allow enough runs for the correction and review, within the 20 run project limit.",
          );
        if (increase) {
          addRuns(p, increase);
          this.log(
            p,
            "Owner",
            "Allowed " +
              increase +
              " additional project runs for correction and review.",
            "settings",
          );
        }
        delete p.reviewPause;
      } else if (a.op === "cancel") delete p.reviewPause;
    }
    const t = p.tickets.at(-1);
    if (a.op === "settings") {
      p.settings = validate(a.settings);
      if (a.routing) p.routing = checked(a.routing);
      this.log(p, "Owner", "Updated settings for future steps.", "settings");
      this.save(o, p);
      return;
    }
    if (a.op === "cancel") {
      this.chargeInterruptedStep(o, p);
      delete p.proposal;
      delete p.stepRecovery;
      p.state = "Canceled";
    } else if (a.op === "accept" && p.state === "Ready") {
      const digest = this.currentReview(o, p);
      if (!digest || digest !== a.digest)
        throw Error("Review the current drafts before accepting this result.");
      p.approval = {
        scope: "internal",
        revision: p.revision,
        digest,
        at: Date.now(),
      };
      p.state = "Complete";
    } else if (a.op === "comment" && a.text) {
      this.log(p, "Owner", a.text, "comment");
    } else if (a.op === "continue" && p.state === "Needs input" && a.text) {
      if (p.staleSkills) {
        delete p.loan;
        p.grants = [];
        p.checklist = undefined;
        p.staleSkills = false;
      }
      if (!events.length) authorizeRuns(this, o, p, a.increase);
      else if (a.increase) throw Error("Use the read allowance instead.");
      p.reason = undefined;
      delete p.stepRecovery;
      if (p.used >= p.limit)
        throw Error("Run ceiling reached. Start a new project.");
      const stage = p.ownerPause;
      p.state =
        stage ??
        (t && !t.accepted ? (t.output ? "Review" : "Assigned") : "Planning");
      if (
        stage !== "Planning" ||
        !this.c.people(o).some((x) => x.id === p.actor)
      )
        p.actor =
          p.state === "Assigned"
            ? t!.employee
            : p.state === "Review"
              ? this.supervisor(o, t!.reviewers?.at(-1) ?? t!.employee)
              : p.manager;
      if (p.state === "Planning" && p.actor === p.manager) delete p.briefing;
    } else if ((a.op === "revise" || a.op === "delegate") && t && a.text) {
      const target = p.tickets[index];
      if ((a.ticket && a.ticket !== target.id) || (target !== t && !a.ticket))
        throw Error("The review chain changed. Refresh before revising.");
      if (a.correction?.extra) {
        addRuns(p,a.correction.extra);
        this.log(p,"Owner","Approved "+a.correction.extra+" additional runs for task "+(index+1)+" and its dependent reviews.","settings");
      }
      p.queuedRevisions = [
        ...p.tickets.splice(index + 1),
        ...(p.queuedRevisions ?? []),
      ];
      const id = a.employee || target.employee;
      this.c.r.holds.requireAvailable(o, id);
      if (this.person(o, id).role !== "Researcher")
        throw Error("Choose a specialist.");
      // No return context survives a manual rewrite or a change of writer.
      delete target.automaticCorrection;
      if (target.output && target.employee === id) {
        target.original = target.output;
        target.correction = a.text;
      } else {
        target.original = undefined;
        target.correction = undefined;
      }
      if (
        p.state === "Ready" &&
        p.watch?.target === "ready" &&
        p.watch.delivered &&
        missed(p.watch)
      ) {
        p.watch.released = Date.now();
        this.log(
          p,
          "Owner",
          "Reviewed the late result and released its checkpoint for revision.",
          "settings",
        );
      }
      if (p.handoffRequired && target.employee!==id)
        handover={from:target.employee,to:id};
      delete p.handoffRequired;
      delete target.needsReplacement;
      target.accepted = false;
      delete p.reviewUntil;
      delete target.reviewers;
      const nextRoute = this.reviewRoute(o, id, p.manager);
      if (
        d?.state === "Approved" &&
        (d.employee !== id ||
          JSON.stringify(nextRoute) !== JSON.stringify(target.reviewRoute))
      ) {
        d.state = "Revoked";
        this.log(
          p,
          "System",
          "Document access ended because the assignment changed.",
          "settings",
        );
      }
      target.reviewRoute = nextRoute;
      target.employee = id;
      if(a.finding)target.automaticCorrection="confirmed";
      target.feedback = a.text;
      target.output = undefined;
      p.summary = undefined;
      p.actor = id;
      p.state = "Assigned";
      p.reason = undefined;
      delete p.stepRecovery;
    } else throw Error("Choose an available action.");
    if (a.op === "cancel" || a.op === "accept") {
      delete p.loan;
      if (d && ["Approved", "Private draft"].includes(d.state))
        d.state = "Closed";
    }
    if (a.op !== "comment")
      this.log(
        p,
        "Owner",
        a.op === "accept"
          ? "Accepted for internal use only"
          : a.op === "cancel"
            ? "Canceled remaining work"
            : a.finding ? "Approved the manager’s correction for the same writer and review team." : a.text || a.op,
        a.op,
      );

    if (handover) p.log.at(-1)!.handover=handover;
    this.save(o, p);
    if (a.op === "cancel") for (const event of events) this.c.r.stop(o, event);
  }
}
