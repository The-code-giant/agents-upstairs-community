import { staffDepartments } from "./managerRuns.ts";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import { needsOutcome } from "../../src/team/specialties.ts";
import { outputKey } from "../../src/projects/taskScope.ts";
import { missed } from "../../src/projects/milestone.ts";
import { MANAGER_CONTINUATION_RUN_CAP, ONGOING_RUN_CAP } from "../../src/operations/ongoingRunCaps.ts";
import type { Conversations } from "../conversation/conversations.ts";
import { projectMemory } from "../knowledge/projectMemory.ts";
import { route, type Project } from "../projects/projects.ts";
import { previousGoalDraft, type PreviousGoalDraft } from "../projects/previousGoalDrafts.ts";
import { runnerFailureDetails } from "../runtime/runnerFailures.ts";
import { screenNote } from "../workspace/vault.ts";
import { hasOpenGoalSeat } from "../team/organization.ts";

export const MAX_ONGOING_ASSIGNMENTS = 3 as const;
export { ONGOING_RUN_CAP };
const HOUR_MS = 60 * 60 * 1000;
const draftShortfall = "The remaining runs cannot cover drafting and the required reviews. Check the project allowance.";
const repeatedDraftFailure = "The specialist could not produce a draft after manager guidance. Work stopped to avoid a repeated question. Review the assignment or change the specialist.";

export type OngoingSlot = 1 | 2 | 3;
export type OngoingGoalStatus = "Active" | "Completed" | "Stopped" | "Paused";

export type OngoingGoalRecord = {
  ownerSupplied?: true;
  escalation?: { source: string; revision: number; child: string };
  correction?: { source: string; revision: number; child: string };
  id: string;
  goal: string;
  success?: string;
  homepage?: string;
  status: OngoingGoalStatus;
  maxAssignments: number;
  runCap: number;
  projects: string[];
  previousGoalId?: string;
  sourceGoalIds?: string[];
  previousGoalDrafts?: PreviousGoalDraft[];
  managerContinuation?: true;
  managerRuns?: true;
  coverDepartments?: true;
  localCrm?: boolean;
  departmentCards?: string[];
  chainDepth?: number;
  createdAt: number;
  updatedAt: number;
  nextAssignmentAt?: number;
  stoppedAt?: number;
  completedAt?: number;
  reason?: string;
};

export type OngoingHost = {
  readonly c: Conversations;
  readonly paused: () => boolean;
  readonly localChatOnly: boolean;
  start: (
    o: Office,
    input: unknown,
    selection?: Project["websiteSelection"],
    ongoing?: Project["ongoing"],
    dependsOnProjects?: string[],
  ) => void;
  waitingFor: (o: Office, p: Project) => string | undefined;
  restoreWorkerQuestion?: (o:Office,p:Project)=>boolean;
  recoverSavedGuidance?: (o: Office, p: Project) => boolean;
  recoverBlockedProject?: (o: Office, p: Project, fromHeartbeat?: boolean) => boolean;
  currentReview: (o: Office, p: Project) => string | undefined;
};

const startAction = z
  .object({
    kind: z.literal("ongoingGoal").optional(),
    op: z.literal("start"),
    id: z.string().uuid(),
    goal: z.string().trim().min(1).max(1500),
    success: z.string().trim().min(1).max(1500).optional(),
    homepage: z.string().url().max(320).optional(),
    previousGoalId: z.string().uuid().optional(),
    managerRuns: z.literal(true).optional(),
    coverDepartments: z.literal(true).optional(),
    localCrm: z.boolean().optional(),
    managerContinuation: z.literal(true).optional(),
    assignmentCount: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    cadence: z.enum(["sequential", "hourly"]).default("sequential"),
    confirm: z.literal(true),
  })
  .strict();

const stopAction = z
  .object({
    kind: z.literal("ongoingGoal").optional(),
    op: z.literal("stop"),
    id: z.string().uuid(),
    version: z.number().int().nonnegative(),
  })
  .strict();

const actionSchema = z.discriminatedUnion("op", [startAction, stopAction]);

export function ongoingProjectId(
  office: Office,
  goalId: string,
  slot: OngoingSlot,
) {
  const bytes = createHash("sha256")
    .update(`ongoing-goal-v1:${office}:${goalId}:${slot}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function isReplenishableQuota(budget: { reason: string; nextCheck: number }) {
  return !!budget.reason && budget.nextCheck > 0;
}

function compactText(text: string | undefined, max: number) {
  return (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

const GOAL_STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "then",
  "any", "all", "are", "was", "our", "its", "not", "can", "use", "using",
  "will", "have", "has", "been", "should", "would", "could", "about",
  "their", "there", "these", "those", "based", "also", "only",
]);

const PHASE_BUCKETS: [string, RegExp][] = [
  ["plan", /\b(plan|planning|strategy|blueprint|roadmap|scope)\b/i],
  ["research", /\b(research|discover|discovery|competitor|market|audit|prospect|prospects)\b/i],
  ["design", /\b(design|wireframe|mockup|ux|ui|prototype|brand|branding)\b/i],
  ["build", /\b(build|implement|develop|development|code|mvp|app|application|website|crm|feature)\b/i],
  ["verify", /\b(test|testing|qa|verify|verification|review|check|benchmark)\b/i],
  ["operate", /\b(outreach|campaign|launch|deploy|release|publish|sales|acquisition)\b/i],
];

function leadPhase(s: string): string | undefined {
  const head = s.trim().slice(0, 48);
  for (const [bucket, re] of PHASE_BUCKETS) {
    if (re.test(head)) return bucket;
  }
  return undefined;
}

export function goalSimilarity(a: string, b: string): number {
  const ka = outputKey(a);
  const kb = outputKey(b);
  if (ka && ka === kb) return 1;
  const tokenize = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 3 && !GOAL_STOPWORDS.has(token)),
    );
  const sa = tokenize(a);
  const sb = tokenize(b);
  if (!sa.size || !sb.size) return 0;
  let intersection = 0;
  for (const token of sa) {
    if (sb.has(token)) intersection++;
  }
  const union = sa.size + sb.size - intersection;
  const score = union ? intersection / union : 0;
  const pa = leadPhase(a);
  const pb = leadPhase(b);
  if (pa && pb && pa !== pb && score < 0.85) return Math.min(score, 0.45);
  return score;
}

export class OngoingGoals {
  constructor(private readonly c: Conversations) {
    c.r.db.exec(
      "CREATE TABLE IF NOT EXISTS ongoing_goals(office TEXT PRIMARY KEY,version INTEGER NOT NULL,body TEXT NOT NULL)",
    );
  }

  get(o: Office): { version: number; record: OngoingGoalRecord } | undefined {
    const row = this.c.r.db
      .prepare("SELECT version,body FROM ongoing_goals WHERE office=?")
      .get(o);
    if (!row) return undefined;
    return {
      version: Number(row.version),
      record: JSON.parse(String(row.body)) as OngoingGoalRecord,
    };
  }

  successor(o: Office, p: Project) {
    const record = p.ongoing && this.get(o)?.record;
    const link = record?.escalation?.source === p.id ? record.escalation : record?.correction;
    return link?.source === p.id && link.revision === p.revision ? link.child : undefined;
  }

  view(
    o: Office,
    projects: {
      id: string;
      goal: string;
      state: Project["state"];
      used: number;
      limit: number;
      reason?: string;
      summary?: string;
      running?: boolean;
      acceptedInternally?: boolean;
      tickets: { id: string; task: string; accepted?: boolean }[];
    }[],
  ) {
    const current = this.get(o);
    if (!current) return null;
    const { version, record } = current;
    const byId = new Map(projects.map((p) => [p.id, p]));
    const ids = [...record.projects,...(record.departmentCards ?? [])];
    const items = ids.map((id, index) => {
      const p = byId.get(id);
      return {
        slot: (index + 1) as OngoingSlot,
        id,
        state: p?.state ?? ("Missing" as const),
        task: p?.tickets.at(-1)?.task,
        used: p?.used ?? 0,
        limit: p?.limit ?? record.runCap,
        running: !!p?.running,
        acceptedInternally: !!p?.acceptedInternally,
        reason: p?.reason,
        summary: p?.summary,
      };
    });
    const inFlight = items.some((item) =>
      ["Planning", "Assigned", "Review"].includes(item.state),
    );
    return {
      ...record,
      version,
      assignedCount: ids.length,
      maxAssignments: record.maxAssignments + (record.departmentCards?.length ?? 0),
      inFlight,
      items,
    };
  }

  private staffReady(o: Office, authorizeHire = false) {
    const people = this.c.people(o);
    const manager = people.find((e) => e.role === "Manager");
    if (!manager || this.c.r.holds.employee(o, manager.id).held)
      return "An active, unpaused manager is required.";
    const researcher = people.find(
      (e) =>
        e.role === "Researcher" &&
        this.c.r.team.authorized(o, e.id) &&
        !this.c.r.holds.employee(o, e.id).held,
    );
    if (!researcher && !(authorizeHire && hasOpenGoalSeat(this.c, o)))
      return "At least one active, unpaused specialist is required.";
    return "";
  }

  private transition(
    o: Office,
    version: number,
    record: OngoingGoalRecord,
    status: OngoingGoalStatus,
    reason?: string,
  ) {
    const now = Date.now();
    const next: OngoingGoalRecord = {
      ...record,
      status,
      reason,
      updatedAt: now,
      ...(status === "Stopped" ? { stoppedAt: now } : {}),
      ...(status === "Completed" ? { completedAt: now } : {}),
    };
    return this.c.r.db
      .prepare(
        "UPDATE ongoing_goals SET version=version+1,body=? WHERE office=? AND version=?",
      )
      .run(JSON.stringify(next), o, version);
  }

  private setWaitingReason(
    o: Office,
    version: number,
    record: OngoingGoalRecord,
    reason?: string,
  ) {
    if ((record.reason ?? undefined) === reason) return;
    const next: OngoingGoalRecord = {
      ...record,
      updatedAt: Date.now(),
    };
    if (reason) next.reason = reason;
    else delete next.reason;
    this.c.r.db
      .prepare(
        "UPDATE ongoing_goals SET version=version+1,body=? WHERE office=? AND version=?",
      )
      .run(JSON.stringify(next), o, version);
  }

  pauseForHold(scope: string) {
    const db = this.c.r.db;
    const rows = db
      .prepare(
        "SELECT office,version,body FROM ongoing_goals WHERE (?='*' OR office=?) AND json_extract(body,'$.status')='Active'",
      )
      .all(scope, scope);
    const reason =
      scope === "*"
        ? "Paused because workspace runs were put on hold. No new assignment will start."
        : "Paused because this company was put on hold. No new assignment will start.";
    for (const row of rows) {
      const record = JSON.parse(String(row.body)) as OngoingGoalRecord;
      this.transition(
        String(row.office) as Office,
        Number(row.version),
        record,
        "Paused",
        reason,
      );
    }
  }

  act(
    host: OngoingHost,
    o: Office,
    raw: unknown,
    homepageEvidence?: { selection: NonNullable<Project["websiteSelection"]>; attachment: string },
    followUpRunCap?: number,
    chainDepth?: number,
    sourceGoalIds?: string[],
  ): { started: boolean; projectId?: string } {
    const a = actionSchema.parse(raw);
    const db = this.c.r.db;
    if (a.op === "stop") {
      db.exec("SAVEPOINT ongoing_goal_stop");
      try {
        const current = this.get(o);
        if (
          !current ||
          current.record.id !== a.id ||
          current.version !== a.version
        )
          throw Error(
            "Ongoing goal changed. Refresh Work and check its status.",
          );
        if (current.record.status === "Active" || (current.record.managerRuns && current.record.status === "Paused")) {
          const now = Date.now();
          const next: OngoingGoalRecord = {
            ...current.record,
            status: "Stopped",
            stoppedAt: now,
            updatedAt: now,
            reason: current.record.managerRuns ? "Stopped by owner. No further manager-controlled runs will start." :
              "Stopped by owner. No new assignment will start. Any in-flight project continues under its own Work controls.",
          };
          const updated = db
            .prepare(
              "UPDATE ongoing_goals SET version=version+1,body=? WHERE office=? AND version=?",
            )
            .run(JSON.stringify(next), o, current.version);
          if (!updated.changes)
            throw Error("Ongoing goal changed. Refresh Work.");
        }
        db.exec("RELEASE ongoing_goal_stop");
        return { started: false };
      } catch (e) {
        db.exec("ROLLBACK TO ongoing_goal_stop; RELEASE ongoing_goal_stop");
        throw e;
      }
    }

    if (host.localChatOnly) throw Error("AI work is off in this sample.");
    const followUp = followUpRunCap !== undefined;
    if ((a.managerRuns && ((!a.managerContinuation && !followUpRunCap) || this.c.r.capacity(o).enforced)) ||
        (a.coverDepartments && (!a.managerRuns || (!followUp && a.previousGoalId) || a.homepage)))
      throw Error("Review the manager run settings and local limits.");
    const maxAssignments = followUp ? 1 : a.assignmentCount ?? MAX_ONGOING_ASSIGNMENTS;
    const runCap = followUpRunCap ??
      (a.managerContinuation ? MANAGER_CONTINUATION_RUN_CAP : ONGOING_RUN_CAP);
    if (host.paused() || this.c.r.holds.state(o).held)
      throw Error(
        "Resume the workspace and company before starting an ongoing goal.",
      );
    screenNote(a.goal);
    if (a.success) screenNote(a.success);
    if (needsOutcome(a.goal))
      throw Error("Describe a concrete internal outcome for the ongoing goal.");
    const staffProblem = this.staffReady(o, a.managerContinuation);
    if (staffProblem) throw Error(staffProblem);

    const existing = this.get(o);
    if (existing && existing.record.id === a.id) {
      if (
        existing.record.goal !== a.goal ||
        (existing.record.success ?? undefined) !== a.success ||
        existing.record.homepage !== a.homepage ||
        existing.record.previousGoalId !== a.previousGoalId ||
        existing.record.managerContinuation !== a.managerContinuation ||
        existing.record.managerRuns !== a.managerRuns ||
        existing.record.coverDepartments !== a.coverDepartments ||
        Boolean(existing.record.localCrm) !== Boolean(a.localCrm) ||
        ((followUp || a.assignmentCount !== undefined) && existing.record.maxAssignments !== maxAssignments) ||
        (existing.record.nextAssignmentAt !== undefined) !== (a.cadence === "hourly")
      )
        throw Error("Ongoing goal ID already exists with different settings.");
      return {
        started: existing.record.status === "Active",
        projectId: existing.record.projects[0],
      };
    }
    if (existing && existing.record.status === "Active")
      throw Error("Stop the active ongoing goal before starting another.");

    if (a.homepage && a.homepage !== homepageEvidence?.selection.url)
      throw Error("The approved homepage must have a source receipt before starting.");

    const manager = this.c.people(o).find((person) => person.role === "Manager");
    const budget = this.c.r.admissionFor(o, manager?.id);
    if (budget.reason) throw Error(budget.reason);

    const p1Id = ongoingProjectId(o, a.id, 1);
    db.exec("SAVEPOINT ongoing_goal_start");
    try {
      const fresh = this.get(o);
      if (fresh && fresh.record.id === a.id) {
        if (
          fresh.record.goal !== a.goal ||
          (fresh.record.success ?? undefined) !== a.success ||
          fresh.record.homepage !== a.homepage ||
          fresh.record.previousGoalId !== a.previousGoalId ||
          fresh.record.managerContinuation !== a.managerContinuation ||
          fresh.record.managerRuns !== a.managerRuns ||
          fresh.record.coverDepartments !== a.coverDepartments ||
          Boolean(fresh.record.localCrm) !== Boolean(a.localCrm) ||
          ((followUp || a.assignmentCount !== undefined) && fresh.record.maxAssignments !== maxAssignments) ||
          (fresh.record.nextAssignmentAt !== undefined) !== (a.cadence === "hourly")
        )
          throw Error("Ongoing goal ID already exists with different settings.");
        db.exec("RELEASE ongoing_goal_start");
        return {
          started: fresh.record.status === "Active",
          projectId: fresh.record.projects[0],
        };
      }
      if (fresh && fresh.record.status === "Active")
        throw Error("Stop the active ongoing goal before starting another.");

      let previousGoalDrafts: PreviousGoalDraft[] | undefined;
      if (a.previousGoalId) {
        if (fresh?.record.id !== a.previousGoalId || fresh.record.status !== "Completed")
          throw Error("The previous goal changed. Refresh Work before sharing its drafts.");
        previousGoalDrafts = fresh.record.projects.slice(0, MAX_ONGOING_ASSIGNMENTS)
          .flatMap((id) => {
            const draft = previousGoalDraft(this.c, o, id);
            return draft ? [{ project: id, revision: draft.revision }] : [];
          });
        if (!previousGoalDrafts.length)
          throw Error("The previous goal has no current reviewed drafts eligible to share.");
      }

      const normalizedSourceGoalIds = [
        ...new Set(
          (sourceGoalIds ?? []).filter(
            (id) => typeof id === "string" && id.trim().length > 0 && id !== a.id,
          ),
        ),
      ].slice(0, 4);

      const alreadyExists = !!db
        .prepare("SELECT 1 FROM projects WHERE office=? AND id=?")
        .get(o, p1Id);
      if (!alreadyExists) {
        host.start(
          o,
          {
            id: p1Id,
            goal: a.goal,
            ...(a.success ? { success: a.success } : {}),
            due: "",
            employee: "",
            limit: runCap,
            recall: false,
            ...(homepageEvidence ? { attachment: homepageEvidence.attachment } : {}),
          },
          homepageEvidence?.selection,
          {
            goalId: a.id,
            slot: 1,
            ...(a.managerRuns ? {managerRuns:true as const} : {}),
            maxAssignments,
            ...(a.managerContinuation && !followUp ? { authorizeHire: true } : {}),
            ...((a.managerContinuation || a.managerRuns) && maxAssignments === 1 ? { authorizeFollowUp: true } : {}),
            ...(normalizedSourceGoalIds.length ? { sourceGoalIds: normalizedSourceGoalIds } : {}),
            ...(previousGoalDrafts
              ? { previousGoalId: a.previousGoalId, previousGoalDrafts }
              : {}),
          },
        );
      }
      const p1Row = db
        .prepare("SELECT body FROM projects WHERE office=? AND id=?")
        .get(o, p1Id);
      if (!p1Row) throw Error("Could not create the first assignment.");
      const p1 = JSON.parse(String(p1Row.body)) as Project;
      if (p1.state === "Needs input")
        throw Error(
          p1.reason ||
            "Describe a concrete internal outcome for the ongoing goal.",
        );

      const now = Date.now();
      const record: OngoingGoalRecord = {
        ...(!followUp ? { ownerSupplied: true } : {}),
        id: a.id,
        goal: a.goal,
        ...(a.success ? { success: a.success } : {}),
        ...(a.homepage ? { homepage: a.homepage } : {}),
        status: "Active",
        maxAssignments,
        ...(a.managerContinuation ? { managerContinuation: true } : {}),
        ...(a.managerRuns ? {managerRuns:true as const} : {}),
        ...(a.coverDepartments ? {coverDepartments:true as const} : {}),
        ...(a.localCrm !== undefined ? { localCrm: a.localCrm } : {}),
        ...(chainDepth ? { chainDepth } : {}),
        runCap,
        projects: [p1Id],
        ...(normalizedSourceGoalIds.length ? { sourceGoalIds: normalizedSourceGoalIds } : {}),
        ...(previousGoalDrafts ? { previousGoalId: a.previousGoalId, previousGoalDrafts } : {}),
        createdAt: now,
        updatedAt: now,
        ...(a.cadence === "hourly" ? { nextAssignmentAt: now + HOUR_MS } : {}),
      };
      if (fresh) {
        const updated = db
          .prepare(
            "UPDATE ongoing_goals SET version=version+1,body=? WHERE office=? AND version=?",
          )
          .run(JSON.stringify(record), o, fresh.version);
        if (!updated.changes)
          throw Error("Ongoing goal changed. Refresh Work.");
      } else {
        db.prepare(
          "INSERT INTO ongoing_goals(office,version,body) VALUES(?,0,?)",
        ).run(o, JSON.stringify(record));
      }
      if (!followUp && a.managerRuns && a.localCrm) {
        const manager = this.c.people(o).find((e) => e.role === "Manager");
        if (manager && !this.c.r.holds.employee(o, manager.id).held) {
          this.c.r.companyTools.grantLocalCrm(o, manager.id, true);
        }
      }
      db.exec("RELEASE ongoing_goal_start");
      return { started: true, projectId: p1Id };
    } catch (e) {
      db.exec("ROLLBACK TO ongoing_goal_start; RELEASE ongoing_goal_start");
      throw e;
    }
  }

  step(host: OngoingHost, scopes: ReadonlySet<string>, now = Date.now()): boolean {
    if (host.paused()) return false;
    const db = this.c.r.db;
    const scope = scopes.has("*") ? null : JSON.stringify([...scopes]);
    const rows = db
      .prepare(
        `SELECT office,version,body FROM ongoing_goals
         WHERE (? IS NULL OR office IN (SELECT value FROM json_each(?)))
         AND json_extract(body,'$.status') IN ('Active','Paused')`,
      )
      .all(scope, scope);
    let launched = false;
    for (const row of rows) {
      if (host.paused()) break;
      const o = String(row.office) as Office;
      const version = Number(row.version);
      const record = JSON.parse(String(row.body)) as OngoingGoalRecord;
      if (!record.projects.length) continue;

      // Repair only the previous dispatcher’s exact repeated-question stop.
      // An independent department must not wait for another team's revision.
      if(record.managerRuns && record.ownerSupplied && !host.localChatOnly && host.restoreWorkerQuestion &&
         (record.status==="Active" || record.reason==="Paused because assignment "+record.projects.length+" needs input: "+repeatedDraftFailure)){
        let restored=false;
        for(const id of [record.projects.at(-1)!,...(record.departmentCards??[])]){
          const saved=db.prepare("SELECT body FROM projects WHERE office=? AND id=? AND json_extract(body,'$.state')='Needs input'").get(o,id);
          if(!saved)continue;
          db.exec("SAVEPOINT manager_question");
          try{
            const card=JSON.parse(String(saved.body)) as Project;
            if(card.ongoing?.goalId===record.id && host.restoreWorkerQuestion(o,card)){
              if(record.status==="Paused" && id===record.projects.at(-1) &&
                 !this.transition(o,version,record,"Active",undefined).changes)throw Error("Goal changed");
              restored=true;
            }
            db.exec("RELEASE manager_question");
          }catch{
            db.exec("ROLLBACK TO manager_question; RELEASE manager_question");
          }
        }
        if(restored){launched=true;continue;}
      }
      if (record.status === "Paused") {
        const slot = record.projects.length as OngoingSlot;
        const failure = runnerFailureDetails("malformed-output")?.label;
        const pausedFor = `Paused because assignment ${slot} needs input: `;
        const repeated = record.reason === pausedFor + repeatedDraftFailure;
        if (record.escalation && (repeated || record.reason === pausedFor + "Could not confirm this step. Check the assignee and response before resuming.")) {
          const saved = db.prepare("SELECT body FROM projects WHERE office=? AND id=?").get(o,record.escalation.child);
          if (saved && host.recoverSavedGuidance?.(o,JSON.parse(String(saved.body)))) { launched=true; continue; }
        }
        // General recovery for paused goals whose blocked card(s) can be safely auto-recovered.
        const isManualHoldOrBudgetPause =
          !!record.reason &&
          (record.reason.includes("put on hold") ||
            record.reason.includes("is on hold") ||
            record.reason.startsWith("Paused during assignment") ||
            record.reason.includes("quota or budget limit") ||
            record.reason.includes("repeated the previous assignment") ||
            record.reason.includes("repeated an earlier assignment"));
        if (
          !host.localChatOnly &&
          !this.c.r.holds.state(o).held &&
          !isManualHoldOrBudgetPause &&
          host.recoverBlockedProject
        ) {
          const trackedIds = [
            record.projects.at(-1)!,
            ...(record.departmentCards ?? []),
          ];
          let recoveredAny = false;
          for (const id of trackedIds) {
            const saved = db
              .prepare(
                "SELECT body FROM projects WHERE office=? AND id=? AND json_extract(body,'$.state')='Needs input'",
              )
              .get(o, id);
            if (!saved) continue;
            const card = JSON.parse(String(saved.body)) as Project;
            if (card.ownerPause || card.question) continue;
            if (host.recoverBlockedProject(o, card, false)) {
              recoveredAny = true;
            }
          }
          if (recoveredAny) {
            const primaryRow = db
              .prepare("SELECT body FROM projects WHERE office=? AND id=?")
              .get(o, record.projects.at(-1)!);
            const primary = primaryRow
              ? (JSON.parse(String(primaryRow.body)) as Project)
              : undefined;
            if (
              primary &&
              ["Planning", "Assigned", "Review", "Ready", "Complete"].includes(
                primary.state,
              ) &&
              !primary.ownerPause &&
              !primary.question &&
              this.transition(o, version, record, "Active").changes
            ) {
              launched = true;
              continue;
            }
            if (recoveredAny) {
              launched = true;
              continue;
            }
          }
        }
        if (
          record.managerRuns &&
          !this.c.r.capacity(o).enforced &&
          !host.localChatOnly &&
          !this.c.r.holds.state(o).held &&
          !isManualHoldOrBudgetPause &&
          record.reason?.startsWith("Paused because assignment ") &&
          !this.c.r.officeAdmission(o).reason
        ) {
          const trackedCards = [
            record.projects.at(-1)!,
            ...(record.departmentCards ?? []),
          ].map((id) => {
            const saved = db
              .prepare("SELECT body FROM projects WHERE office=? AND id=?")
              .get(o, id);
            return saved ? (JSON.parse(String(saved.body)) as Project) : undefined;
          });
          const allHealthy =
            trackedCards.length > 0 &&
            trackedCards.every(
              (card) =>
                !!card &&
                ["Planning", "Assigned", "Review", "Ready", "Complete"].includes(
                  card.state,
                ) &&
                !card.ownerPause &&
                !card.question &&
                !this.c.r.holds.recovery.blocked(o, "project", card.id) &&
                !missed(card.watch) &&
                !projectMemory(this.c, o, card).stale &&
                !host.waitingFor(o, card),
            );
          if (allHealthy && this.transition(o, version, record, "Active").changes) {
            launched = true;
            continue;
          }
        }
        const shortfall = record.reason === pausedFor + draftShortfall;
        // Never retry a denied operation. Only reconcile an already reviewed
        // replacement after explicit instructions on the blocked ticket.
        const rescoped = record.managerContinuation &&
          record.reason === pausedFor + runnerFailureDetails("sandbox-denied")?.label;
        const returned = record.managerContinuation && record.runCap === MANAGER_CONTINUATION_RUN_CAP &&
          record.reason?.startsWith(pausedFor) &&
          /^Reviewers returned this task [2-9] times\. The latest draft is saved\. Give instructions for a revision, change the specialist or cancel\.$/.test(record.reason.slice(pausedFor.length));
        if (!shortfall && !repeated && !rescoped && !returned && record.reason !== pausedFor + failure) continue;
        if ((shortfall || repeated || rescoped || returned) && record.projects[slot - 1] !== ongoingProjectId(o, record.id, slot))
          continue;
        const row = db.prepare("SELECT body FROM projects WHERE office=? AND id=?")
          .get(o, record.projects[slot - 1]);
        if (!row || this.c.r.holds.state(o).held) continue;
        const p = JSON.parse(String(row.body)) as Project;
        const review = p.receipts?.at(-1);
        if (shortfall || repeated || rescoped || returned) {
          const ticket = p.tickets.at(-1)?.id;
          const activity = [...p.log].reverse();
          const blocked = activity.findIndex((entry) =>
            entry.kind === "blocked" && entry.person === "System" &&
            pausedFor + entry.text === record.reason &&
            entry.ticket === ticket);
          if (p.id !== record.projects[slot - 1] || p.ongoing?.slot !== slot ||
              !ticket || blocked < 0 || !review ||
              !activity.slice(0, blocked).some((entry) =>
                entry.person === "Owner" && entry.ticket === ticket && entry.at <= review.at &&
                (!rescoped || !!entry.text.trim()) &&
                (shortfall
                  ? entry.kind === "settings" &&
                    /^Approved [1-9]\d* additional project runs for the draft and review · [1-9]\d* total\. Unused runs expire at the next project stop\.$/.test(entry.text)
                  : entry.kind === (returned ? "revise" : "continue"))) ||
              !host.currentReview(o, p))
            continue;
        }
        if (
          p.ongoing?.goalId === record.id &&
          p.state === "Ready" &&
          review?.stage === "Review" &&
          review.actor === p.manager &&
          review.result === "Ready for owner" &&
          !this.c.r.holds.recovery.blocked(o, "project", p.id) &&
          !missed(p.watch) &&
          !projectMemory(this.c, o, p).stale &&
          this.transition(o, version, record, "Active").changes
        ) {
          launched = true;
          continue;
        }
        continue;
      }

      if (this.c.r.holds.state(o).held) {
        this.transition(
          o,
          version,
          record,
          "Paused",
          "Paused because this company is on hold. No new assignment will start.",
        );
        continue;
      }

      const slot = record.projects.length;
      const currentId = record.projects[slot - 1];
      const pRow = db
        .prepare("SELECT body FROM projects WHERE office=? AND id=?")
        .get(o, currentId);
      if (!pRow) {
        this.transition(
          o,
          version,
          record,
          "Paused",
          `Paused because assignment ${slot} is unavailable.`,
        );
        continue;
      }
      const p = JSON.parse(String(pRow.body)) as Project;

      if (p.state === "Canceled") {
        this.transition(
          o,
          version,
          record,
          "Stopped",
          `Stopped because assignment ${slot} was canceled. No new assignment will start.`,
        );
        continue;
      }

      if (record.coverDepartments && record.managerRuns && !record.departmentCards &&
          !p.ownerPause && !this.c.r.holds.recovery.blocked(o,"project",p.id) && !projectMemory(this.c,o,p).stale && p.tickets.length && !host.localChatOnly && !this.c.r.capacity(o).enforced &&
          !this.c.r.holds.state(o).held && !this.c.r.holds.employee(o,p.manager).held) {
        db.exec("SAVEPOINT department_cards");
        try {
          const deptHost: OngoingHost =
            record.sourceGoalIds?.length || record.previousGoalId
              ? Object.assign(Object.create(host), {
                  start: (
                    office: Office,
                    input: unknown,
                    selection?: Project["websiteSelection"],
                    ongoing?: Project["ongoing"],
                    dependsOnProjects?: string[],
                  ) =>
                    host.start(
                      office,
                      input,
                      selection,
                      ongoing
                        ? {
                            ...ongoing,
                            ...(record.sourceGoalIds?.length
                              ? { sourceGoalIds: record.sourceGoalIds }
                              : {}),
                            ...(record.previousGoalId
                              ? { previousGoalId: record.previousGoalId }
                              : {}),
                          }
                        : ongoing,
                      dependsOnProjects,
                    ),
                })
              : host;
          staffDepartments(deptHost, o, record, p);
          if (!db.prepare("UPDATE ongoing_goals SET body=?,version=version+1 WHERE office=? AND version=?")
            .run(JSON.stringify(record),o,version).changes) throw Error("Goal changed");
          db.exec("RELEASE department_cards");
          launched=true;
        } catch {
          db.exec("ROLLBACK TO department_cards; RELEASE department_cards");
          delete record.departmentCards;
          this.transition(o,version,record,"Paused","Check department names and staffing before continuing.");
        }
        continue;
      }
      if (record.departmentCards?.length && !host.localChatOnly && host.recoverBlockedProject) {
        let deptRecovered = false;
        for (const deptId of record.departmentCards) {
          const dRow = db
            .prepare(
              "SELECT body FROM projects WHERE office=? AND id=? AND json_extract(body,'$.state')='Needs input'",
            )
            .get(o, deptId);
          if (!dRow) continue;
          const deptCard = JSON.parse(String(dRow.body)) as Project;
          if (deptCard.ownerPause || deptCard.question) continue;
          if (host.recoverBlockedProject(o, deptCard, false)) {
            deptRecovered = true;
          }
        }
        if (deptRecovered) launched = true;
      }
      if (p.state === "Needs input") {
        if (
          !host.localChatOnly &&
          !p.ownerPause &&
          !p.question &&
          host.recoverBlockedProject?.(o, p, false)
        ) {
          launched = true;
          continue;
        }
        const detail = compactText(p.reason, 180);
        this.transition(
          o,
          version,
          record,
          "Paused",
          detail
            ? `Paused because assignment ${slot} needs input: ${detail}`
            : `Paused because assignment ${slot} needs input.`,
        );
        continue;
      }

      if (
        p.state === "Planning" ||
        p.state === "Assigned" ||
        p.state === "Review"
      ) {
        if (this.c.r.holds.recovery.blocked(o, "project", p.id)) {
          this.transition(
            o,
            version,
            record,
            "Paused",
            `Paused because assignment ${slot} is on recovery hold.`,
          );
          continue;
        }
        const waiting = host.waitingFor(o, p);
        if (waiting) {
          this.transition(
            o,
            version,
            record,
            "Paused",
            `Paused because ${waiting} is paused in Team.`,
          );
          continue;
        }
        if (missed(p.watch)) {
          this.transition(
            o,
            version,
            record,
            "Paused",
            `Paused because assignment ${slot} missed a checkpoint.`,
          );
          continue;
        }
        if (projectMemory(this.c, o, p).stale) {
          this.transition(
            o,
            version,
            record,
            "Paused",
            `Paused because saved notes changed during assignment ${slot}.`,
          );
          continue;
        }
        const stepRow = db
          .prepare("SELECT body FROM work WHERE office=? AND event=?")
          .get(o, "talk-" + p.step);
        const job = stepRow
          ? (JSON.parse(String(stepRow.body)) as { state?: string })
          : undefined;
        if (job?.state === "Running") continue;
        const budget = this.c.r.admissionFor(o, p.actor, route(p));
        if (
          job?.state === "Waiting for quota" ||
          job?.state === "Budget paused"
        ) {
          if (!budget.reason) {
            this.setWaitingReason(o, version, record, undefined);
            continue;
          }
          if (isReplenishableQuota(budget)) {
            this.setWaitingReason(
              o,
              version,
              record,
              `Waiting for capacity during assignment ${slot}: ${budget.reason}`,
            );
            continue;
          }
          this.transition(
            o,
            version,
            record,
            "Paused",
            `Paused because assignment ${slot} reached a quota or budget limit.`,
          );
          continue;
        }
        if (budget.reason) {
          if (isReplenishableQuota(budget)) {
            this.setWaitingReason(
              o,
              version,
              record,
              `Waiting for capacity during assignment ${slot}: ${budget.reason}`,
            );
            continue;
          }
          this.transition(
            o,
            version,
            record,
            "Paused",
            `Paused during assignment ${slot}: ${budget.reason}`,
          );
          continue;
        }
        if (record.reason) {
          this.setWaitingReason(o, version, record, undefined);
        }
        continue;
      }

      if (slot >= record.maxAssignments) {
        if (p.state === "Ready" || p.state === "Complete") {
          const assignments = [...record.projects,...(record.departmentCards ?? [])].map((id) => {
            const saved = db.prepare("SELECT body FROM projects WHERE office=? AND id=?").get(o, id);
            return saved ? JSON.parse(String(saved.body)) as Project : undefined;
          });
          const blockedDept = assignments.some(
            (card) =>
              card &&
              record.departmentCards?.includes(card.id) &&
              card.state === "Needs input",
          );
          if (
            !blockedDept &&
            assignments.some(
              (card) =>
                card &&
                record.departmentCards?.includes(card.id) &&
                ["Planning", "Assigned", "Review"].includes(card.state),
            )
          )
            continue;
          // Only a matching successor can stand in for its rejected source.
          const incomplete = assignments.findIndex((project, i) => {
            const link = record.escalation?.source === project?.id ? record.escalation : record.correction;
            if (link && project?.id === link.source) {
              const next = assignments[i+1];
              return project.revision !== link.revision || project.state !== "Needs input" ||
                next?.id !== link.child || next.manager !== project.manager ||
                next.tickets[0]?.employee !== project.tickets[0]?.employee ||
                next.tickets[0]?.task !== project.tickets[0]?.task ||
                this.c.r.holds.recovery.blocked(o, "project", project.id) ||
                projectMemory(this.c,o,project).stale;
            }
            return (
            !project || !["Ready", "Complete"].includes(project.state) ||
            !project.summary?.trim() || !project.tickets.length ||
            !project.tickets.every((ticket) => ticket.accepted && ticket.output?.trim()) ||
            this.c.r.holds.recovery.blocked(o, "project", project.id) ||
            projectMemory(this.c, o, project).stale);
          });
          if (incomplete !== -1) {
            this.transition(o, version, record, "Paused",
              `Assignment ${incomplete + 1} needs a current reviewed deliverable before this goal can complete.`);
            continue;
          }
          if (record.homepage && !assignments.some((project) =>
            project?.websiteSelection?.url === record.homepage &&
            !!project?.websiteSelection?.lines.length)) {
            this.transition(o, version, record, "Paused",
              "The approved homepage has no saved source receipt. Review the source before closing the goal.");
            continue;
          }
          const phase2NextGoal = assignments
            .filter(
              (card): card is Project =>
                !!card &&
                !!card.dependsOnProjects?.length &&
                !!card.ongoing?.followUpGoal,
            )
            .at(-1)?.ongoing?.followUpGoal;
          const nextGoal = phase2NextGoal || p.ongoing?.followUpGoal;
          const managedFollowUp = !!(
            record.managerRuns && !this.c.r.capacity(o).enforced
          );
          const nextKey = nextGoal ? outputKey(nextGoal) : "";
          const priorGoalTexts = nextKey
            ? [
                record.goal,
                ...db
                  .prepare(
                    "SELECT json_extract(body,'$.goal') g FROM projects WHERE office=? AND json_extract(body,'$.ongoing.goalId') IS NOT NULL",
                  )
                  .all(o)
                  .map((r) => String(r.g ?? "")),
              ].filter(Boolean)
            : [];
          const priorOngoingGoals = priorGoalTexts.map((g) => outputKey(g));
          const repeatedSemantically =
            !!nextGoal &&
            priorGoalTexts.some((prior) => goalSimilarity(nextGoal, prior) >= 0.55);
          const followUpAuthorized = !!(
            (record.managerContinuation && p.ongoing?.authorizeFollowUp) ||
            managedFollowUp
          );
          if (
            followUpAuthorized &&
            nextGoal &&
            (record.chainDepth ?? 0) < 10 &&
            !needsOutcome(nextGoal) &&
            nextKey !== outputKey(record.goal) &&
            !priorOngoingGoals.includes(nextKey) &&
            !repeatedSemantically &&
            !assignments.some((item) =>
              item?.tickets.some((ticket) => outputKey(ticket.task) === nextKey),
            )
          ) {
            const budget = this.c.r.admissionFor(o, p.manager);
            if (budget.reason && isReplenishableQuota(budget)) {
              this.setWaitingReason(o, version, record, "Waiting for capacity to start the manager’s follow-up goal.");
              continue;
            }
            const staffProblem = this.staffReady(o);
            if (budget.reason || staffProblem) {
              this.transition(o, version, record, "Paused", budget.reason || staffProblem);
              continue;
            }
            db.exec("SAVEPOINT manager_follow_up");
            try {
              if (!this.transition(o, version, record, "Completed", "The manager started a follow-up goal.").changes)
                throw Error("Ongoing goal changed.");
              const shareDrafts = record.projects.some((id) => previousGoalDraft(this.c, o, id));
              const nextSourceGoalIds = [
                ...new Set(
                  [record.id, ...(record.sourceGoalIds ?? [])].filter(Boolean),
                ),
              ].slice(0, 4);
              this.act(host, o, {
                op: "start",
                id: ongoingProjectId(o, p.id, 1),
                goal: nextGoal,
                success: "Advance the original internal goal: " + compactText(record.goal, 600),
                ...(shareDrafts ? { previousGoalId: record.id } : {}),
                ...(managedFollowUp
                  ? {
                      managerContinuation: true,
                      managerRuns: true,
                      ...(record.coverDepartments
                        ? { coverDepartments: true }
                        : {}),
                      ...(record.localCrm ? { localCrm: true } : {}),
                    }
                  : {}),
                cadence: "sequential",
                confirm: true,
              }, undefined, record.runCap, (record.chainDepth ?? 0) + 1, nextSourceGoalIds);
              db.exec("RELEASE manager_follow_up");
              launched = true;
            } catch {
              db.exec("ROLLBACK TO manager_follow_up; RELEASE manager_follow_up");
              this.transition(o, version, record, "Paused", "The manager could not start the follow-up goal. The reviewed work is still available.");
            }
            continue;
          }
          const doneMessage =
            followUpAuthorized && nextGoal && repeatedSemantically
              ? "Completed: skipped a semantically repeated follow-up goal. Review saved artifacts or set a new objective."
              : record.maxAssignments === 2
                ? "Both sequential assignments are ready for your review."
                : record.maxAssignments === 1
                  ? "The CEO reviewed the follow-up assignment."
                  : `All ${record.maxAssignments} sequential assignments are ready for your review.`;
          this.transition(o, version, record, "Completed", doneMessage);
        }
        continue;
      }

      const nextSlot = (slot + 1) as OngoingSlot;
      if (nextSlot > MAX_ONGOING_ASSIGNMENTS) {
        if (p.state === "Ready" || p.state === "Complete") {
          this.transition(
            o,
            version,
            record,
            "Completed",
            `All ${record.projects.length} sequential assignments are ready for your review.`,
          );
        }
        continue;
      }

      if (p.state === "Ready" || (p.state === "Complete" && record.nextAssignmentAt !== undefined)) {
        if (this.c.r.holds.recovery.blocked(o, "project", p.id)) {
          this.transition(
            o,
            version,
            record,
            "Paused",
            `Paused before assignment ${nextSlot}: assignment ${slot} is on recovery hold.`,
          );
          continue;
        }
        if (projectMemory(this.c, o, p).stale) {
          this.transition(
            o,
            version,
            record,
            "Paused",
            `Paused before assignment ${nextSlot}: saved notes changed.`,
          );
          continue;
        }
        if (record.nextAssignmentAt !== undefined && now < record.nextAssignmentAt) {
          continue;
        }
        const staffProblem = this.staffReady(o);
        if (staffProblem) {
          this.transition(
            o,
            version,
            record,
            "Paused",
            `Paused before assignment ${nextSlot}: ${staffProblem}`,
          );
          continue;
        }
        const budget = this.c.r.admissionFor(o, p.manager);
        if (budget.reason) {
          if (isReplenishableQuota(budget)) {
            this.setWaitingReason(
              o,
              version,
              record,
              `Waiting for capacity before assignment ${nextSlot}: ${budget.reason}`,
            );
            continue;
          }
          this.transition(
            o,
            version,
            record,
            "Paused",
            `Paused before assignment ${nextSlot}: ${budget.reason}`,
          );
          continue;
        }
        const priorTask = compactText(
          p.tickets.map((t) => t.task).join(" / "),
          240,
        );
        const priorSummary = compactText(p.summary, 400);
        if (
          !priorTask ||
          !priorSummary ||
          !p.tickets.every((t) => t.accepted && t.output?.trim())
        ) {
          this.transition(
            o,
            version,
            record,
            "Paused",
            `Paused before assignment ${nextSlot}: assignment ${slot} is missing an accepted task or review summary.`,
          );
          continue;
        }
        const completedTasks: string[] = [];
        for (const prevId of record.projects) {
          if (prevId === p.id) {
            completedTasks.push(priorTask);
            continue;
          }
          const prevRow = db
            .prepare("SELECT body FROM projects WHERE office=? AND id=?")
            .get(o, prevId);
          if (!prevRow) continue;
          const prevProject = JSON.parse(String(prevRow.body)) as Project;
          const prevTask = compactText(
            prevProject.tickets.map((t) => t.task).join(" / "),
            240,
          );
          if (prevTask) completedTasks.push(prevTask);
        }
        try {
          screenNote(priorTask);
          screenNote(priorSummary);
          for (const task of completedTasks) screenNote(task);
        } catch {
          this.transition(
            o,
            version,
            record,
            "Paused",
            `Paused before assignment ${nextSlot}: review assignment ${slot} for sensitive text before continuing.`,
          );
          continue;
        }

        const nextId = ongoingProjectId(o, record.id, nextSlot);
        db.exec("BEGIN IMMEDIATE");
        try {
          const fresh = db
            .prepare("SELECT version,body FROM ongoing_goals WHERE office=?")
            .get(o);
          if (!fresh || Number(fresh.version) !== version) {
            db.exec("ROLLBACK");
            continue;
          }
          const freshRecord = JSON.parse(
            String(fresh.body),
          ) as OngoingGoalRecord;
          if (
            freshRecord.status !== "Active" ||
            freshRecord.projects.length !== slot ||
            freshRecord.projects[slot - 1] !== p.id ||
            this.c.r.holds.state(o).held ||
            host.paused()
          ) {
            db.exec("ROLLBACK");
            continue;
          }
          const alreadyExists = !!db
            .prepare("SELECT 1 FROM projects WHERE office=? AND id=?")
            .get(o, nextId);
          if (!alreadyExists) {
            host.start(
              o,
              {
                id: nextId,
                goal: freshRecord.goal,
                ...(freshRecord.success ? { success: freshRecord.success } : {}),
                due: "",
                employee: "",
                limit: freshRecord.runCap,
                recall: false,
              },
              undefined,
              {
                goalId: freshRecord.id,
                slot: nextSlot,
                ...(freshRecord.managerRuns ? {managerRuns:true as const} : {}),
                maxAssignments: freshRecord.maxAssignments,
                ...(freshRecord.managerContinuation && nextSlot === freshRecord.maxAssignments
                  ? { authorizeFollowUp: true } : {}),
                ...(freshRecord.sourceGoalIds?.length ? { sourceGoalIds: freshRecord.sourceGoalIds } : {}),
                prior: {
                  projectId: p.id,
                  task: priorTask,
                  summary: priorSummary,
                },
                ...(completedTasks.length ? { completedTasks } : {}),
                ...(freshRecord.previousGoalDrafts
                  ? {
                      ...(freshRecord.previousGoalId ? { previousGoalId: freshRecord.previousGoalId } : {}),
                      previousGoalDrafts: freshRecord.previousGoalDrafts,
                    }
                  : {}),
              },
            );
          }
          freshRecord.projects = freshRecord.projects.includes(nextId)
            ? freshRecord.projects
            : [...freshRecord.projects, nextId];
          delete freshRecord.reason;
          freshRecord.updatedAt = Date.now();
          if (freshRecord.nextAssignmentAt !== undefined) {
            freshRecord.nextAssignmentAt = now + HOUR_MS;
          }
          const updated = db
            .prepare(
              "UPDATE ongoing_goals SET version=version+1,body=? WHERE office=? AND version=?",
            )
            .run(JSON.stringify(freshRecord), o, version);
          if (!updated.changes) throw Error("Concurrent ongoing goal update");
          db.exec("COMMIT");
          launched = true;
        } catch (e) {
          try {
            db.exec("ROLLBACK");
          } catch {}
          const msg =
            e instanceof Error
              ? e.message
              : `Could not start assignment ${nextSlot}.`;
          if (msg !== "Concurrent ongoing goal update") {
            this.transition(
              o,
              version,
              record,
              "Paused",
              `Paused before assignment ${nextSlot}: ${compactText(msg, 180)}`,
            );
          }
        }
        continue;
      }

      if (p.state === "Complete") {
        this.transition(
          o,
          version,
          record,
          "Paused",
          `Paused because assignment ${slot} was already completed before assignment ${nextSlot} started.`,
        );
      }
    }
    return launched;
  }
}
