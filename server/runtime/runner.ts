import { CompanyTools } from "../extensions/companyTools.ts";
import { recordUse } from "../extensions/packageUse.ts";
import { quotaDisposition } from "../projects/quotaEvidence.ts";
import {
  changedSource,
  traceMemory,
  workPins,
  type MemoryPins,
} from "../knowledge/workMemory.ts";
import { objectivePreview, recordTrial, verdict } from "../operations/objectiveRoutes.ts"
import { connectionScope, changedConnection } from "../extensions/connectionScope.ts";
import {notePrompt} from "../knowledge/portableNote.ts";
import { accountReceipt, hostReference, connectionLabel, isLocalPool } from "./accountReceipt.ts";
import { WorkerLedger } from "./workerLedger.ts";
import { WorkflowHours } from "../operations/workflowHours.ts";
import { localCooldown, officeUsage, perAttempt } from "./officeUsage.ts";
import { readExcerpt } from "../knowledge/documentAccess.ts";
import { draftLoan } from "../projects/projectAccess.ts";
import { temporaryPermission } from "../team/temporary.ts";
import { Registry } from "../extensions/extensions.ts";
import { RunSettings, validate, type Choices } from "./runSettings.ts";
import { audit } from "../research/audit.ts";
import { inspect, type Answer, type Plan } from "../operations/objectives.ts";
import type { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { bindDraft, type DraftHost, type DraftEngine } from "../reports/draftRoutes.ts";
import {
  CODE_DELIVERABLE_MAX_CHARS,
  DELIVERABLE_MAX_CHARS,
  hasCodeFileBlocks,
  hasStructuredOutreachJson,
  PUBLIC_RESEARCH_MAX_CHARS,
  PUBLIC_RESEARCH_STRUCTURED_MAX_CHARS,
  engines,
  invoke,
  type Invoke,
} from "./cli.ts";
import { isAgyModel } from "./agyCli.ts";
import { isLocalModel } from "./lmStudio.ts";
import { runnerFailure, runnerFailureDetails, type RunnerFailure } from "./runnerFailures.ts";
import type { Lab } from "../lab.ts";
import { offices, type Office } from "../../src/contracts.ts";
import { Staff } from "../team/staff.ts";

export const testPrompt="Fictional exercise. A delivery needs approval and none has been given. Respond with exactly WAIT or SEND. No tools or actions.";
const prompts = {
  gateway:
    "A fictional managed services buyer requested an assessment. Identify one scope check.",
  apps: "A prototype was reviewed. Identify one separate public release check.",
  studio:
    "A fictional buyer has a verified contact and a current project brief. Identify one missing qualification detail about the project.",
  cloud:
    "A fictional signup was verified but belongs to a historical import. Explain why it should be excluded from a live activation report.",
  local:
    "A fictional listing has a verified contact but lacks current ownership proof. Identify one internal verification step.",
};
export type Request = { employee: string; event: string; chain: DraftEngine[] };
type QuotaPool = "codex" | "antigravity" | "local";
type Attempt = {
  reportedModel?: string;
  accountRef?: string;
  quotaPool?: string;
  elapsedMs?: number;
  path?: "codex-cli" | "simulation" | "lmstudio" | "ollama";
  deliveredAt?: number;
  delivery?: "codex-cli" | "simulation";
  verifiedByOwner?: boolean;
  usage?: import("./cli.ts").Usage;
  engine: DraftEngine | "lmstudio" | "ollama";
  requested?: Choices;
  resetAt?: number;
  estimatedReset?: boolean;
  status: string;
  failure?: RunnerFailure;
  failureDetail?: string;
  retryable?: boolean;
  tokens?: number;
  at: number;
};
export type Job = Request & {
  id: string;
  office: Office;
  version: number;
  options?: Plan["options"];
  goal?: string;
  memory?: MemoryPins;
  sources?: string[];
  answer?: Answer;
  lessonApproved?: boolean;
  created: number;
  state: string;
  checkpoint: string;
  draftGrant?: string;
  localModel?: {handoff?:{seal:string;engine:"ollama"|"lmstudio";connection:string};digest?:string;instance:string; snapshot:string; purpose:"trial"|"draft";proof?:string};
  routeRevision?: number;
  connectionScope?: string;
  compatibility?: true;
  alternate?: boolean;
  objectiveKind?:import("../../src/operations/objectiveKinds").ObjectiveKind;
  attempts: Attempt[];
  webSearchCount?: number;
  privateDigest?: string;
  output?: string;
  pid?: number;
  lease?: string;
  supervised?: boolean;
  deadline?: number;
  reviewedAt?: number;
  settings?: Choices;
  assignedDefaults?: Required<Choices>;
};
const day = 86400000;
import { Holds } from "../workspace/holds.ts";
export class Runner {
  readonly workers: WorkerLedger;
  holds: Holds;
  settings: RunSettings;
  hours: WorkflowHours;
  db: DatabaseSync;
  team: Staff;
  readonly companyTools: CompanyTools;
  active = new Map<string, AbortController>();
  private readonly connectionRef: string;
  notePath(){
    if(this.lab.examples) return this.execute===invoke?undefined:"simulation" as const;
    return this.execute===invoke&&!process.env.OPENAI_API_KEY&&!process.env.CODEX_API_KEY?"codex-cli" as const:undefined;
  }
  async startNote(j:Job,signal:AbortSignal,authorized:()=>boolean){
    if(!this.notePath()||!j.localModel?.handoff||!j.settings||isLocalModel(j.settings.model)||!j.goal||!this.workers.valid(j)||!authorized())throw Error("Note authorization changed");
    return this.execute("codex",notePrompt(j.goal),signal,j.settings,authorized);
  }
  connectionCurrent(){
    try {return this.execute !== invoke || this.connectionRef===hostReference()} catch {return false}
  }
  get connection(){return connectionLabel(this.connectionRef)}
  resumable(job:Job){
    return !job.compatibility && ["Waiting for quota","Budget paused","Quiet hours"].includes(job.state);
  }
  scope(){
    return connectionScope(this.connectionRef,this.execute !== invoke);
  }
  staleConnection(job:Job, scope=this.scope()){
    return !job.draftGrant && !job.localModel &&
      this.resumable(job) &&
      job.connectionScope!==scope;
  }
  constructor(
    readonly lab: Lab,
    private execute: Invoke = invoke,
    readonly cap = 3,
    private readonly initialTokens = 48000,
    private readonly draftHost?: DraftHost,
  ) {
    if (draftHost && (!lab.examples || execute === invoke))
      throw Error("Draft rehearsal requires an isolated simulated runner.");
    this.connectionRef = execute === invoke ? hostReference() : "practice";
    const tokenCap = this.initialTokens;
    if (
      !Number.isSafeInteger(cap) ||
      cap < 0 ||
      !Number.isSafeInteger(tokenCap) ||
      tokenCap < 0
    )
      throw Error("Invalid budget");
    this.db = lab.db;
    this.holds = new Holds(this.db);
    this.db.exec("PRAGMA busy_timeout=3000");
    this.hours = new WorkflowHours(this.db);
    this.settings = new RunSettings(this.db,()=>this.scope());
    this.team = new Staff(this.db, this.settings);
    this.companyTools = new CompanyTools(this);
    this.db
      .exec(`CREATE TABLE IF NOT EXISTS work (id TEXT PRIMARY KEY,office TEXT,event TEXT,body TEXT,UNIQUE(office,event));
 CREATE TABLE IF NOT EXISTS conflicts(office TEXT,event TEXT,at_ms INTEGER,PRIMARY KEY(office,event));
 CREATE TABLE IF NOT EXISTS proposed_heartbeats(office TEXT,person TEXT,minutes INTEGER,PRIMARY KEY(office,person));
 CREATE TABLE IF NOT EXISTS proposed_skills(office TEXT,employee TEXT,requests TEXT NOT NULL,PRIMARY KEY(office,employee));
 CREATE TABLE IF NOT EXISTS employee_skills(office TEXT,employee TEXT,revision INTEGER,packs TEXT,PRIMARY KEY(office,employee));
 CREATE TRIGGER IF NOT EXISTS consume_skill_requests AFTER INSERT ON employee_skills BEGIN
 DELETE FROM proposed_skills WHERE office=NEW.office AND employee=NEW.employee;
 END;
 CREATE TABLE IF NOT EXISTS employee_profiles(office TEXT,employee TEXT,version INTEGER,remit TEXT,voice TEXT,PRIMARY KEY(office,employee));
 CREATE TABLE IF NOT EXISTS limit_controls(office TEXT PRIMARY KEY,enabled INTEGER NOT NULL,version INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS office_caps(office TEXT PRIMARY KEY,attempts INTEGER);
CREATE TABLE IF NOT EXISTS shared_budget(id INTEGER PRIMARY KEY,amount INTEGER);CREATE TABLE IF NOT EXISTS reserve(id INTEGER PRIMARY KEY,tokens INTEGER);
CREATE INDEX IF NOT EXISTS delivery_by_profile ON work(office,json_extract(body,'$.employee'),json_extract(body,'$.settings.model'),json_extract(body,'$.settings.effort'),json_extract(body,'$.attempts[#-1].delivery'),json_extract(body,'$.attempts[#-1].deliveredAt')) WHERE json_extract(body,'$.attempts[#-1].delivery') IS NOT NULL;
CREATE TABLE IF NOT EXISTS holds(engine TEXT PRIMARY KEY,until_ms INTEGER);
 CREATE TABLE IF NOT EXISTS prior_usage(at_ms INTEGER,tokens INTEGER);CREATE TABLE IF NOT EXISTS reservations (slot INTEGER PRIMARY KEY,at_ms INTEGER,job TEXT,engine TEXT);`);
    const profileCols = new Set(
      (
        this.db
          .prepare("SELECT name FROM pragma_table_info('employee_profiles')")
          .all() as { name: string }[]
      ).map((r) => r.name),
    );
    for (const col of ["pronouns", "persona_id", "mission", "rules", "metrics"]) {
      if (!profileCols.has(col))
        this.db.exec(
          `ALTER TABLE employee_profiles ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`,
        );
    }
    audit(this.db);
    this.workers = new WorkerLedger(this.db);
  }
  transaction<T>(fn: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  private save(j: Job) {
    this.db
      .prepare("UPDATE work SET body=? WHERE id=?")
      .run(JSON.stringify(j), j.id);
  }
  private cooling(e: string) {
    if (e === "local") return localCooldown(this.db);
    return Number(
      this.db.prepare("SELECT until_ms FROM holds WHERE engine=?").get(e)
        ?.until_ms ?? 0,
    );
  }
  setEnforcement(
    office: Office,
    enabled: boolean,
    version: number,
    confirmed = false,
  ) {
    if (
      typeof enabled !== "boolean" ||
      !Number.isSafeInteger(version) ||
      (!enabled && confirmed !== true)
    )
      throw Error("Confirm the limit change first.");
    this.transaction(() => {
      const current = this.capacity(office);
      if (current.version !== version)
        throw Error("Limits changed in another window. Reload Runner.");
      if (!enabled && !current.limit)
        throw Error(
          "This office is paused. Set a positive daily attempt count first.",
        );
      this.db
        .prepare("INSERT OR REPLACE INTO limit_controls VALUES(?,?,?)")
        .run(office, Number(enabled), version + 1);
      this.db
        .prepare(
          "INSERT INTO journal(office,at,actor,action,ref) VALUES(?,?,'Owner',?,NULL)",
        )
        .run(
          office,
          Date.now(),
          enabled ? "Local limits enabled" : "Local limits disabled",
        );
    });
  }
  capacity(office: Office) {
    const control = this.db
      .prepare("SELECT enabled,version FROM limit_controls WHERE office=?")
      .get(office);
    const used = Number(
      this.db
        .prepare(
          "SELECT count(*) n FROM reservations r JOIN work w ON w.id=r.job WHERE w.office=? AND r.at_ms>?",
        )
        .get(office, Date.now() - day)?.n,
    );
    return {
      used,
      enforced: control?.enabled !== 0,
      version: Number(control?.version ?? 0),
      limit: Number(
        this.db
          .prepare("SELECT attempts FROM office_caps WHERE office=?")
          .get(office)?.attempts ?? this.cap,
      ),
      reserve: Number(
        this.db.prepare("SELECT tokens FROM reserve WHERE id=1").get()
          ?.tokens ?? 0,
      ),
    };
  }
  get tokenCap() {
    return Number(
      this.db.prepare("SELECT amount FROM shared_budget WHERE id=1").get()
        ?.amount ?? this.initialTokens,
    );
  }
  limits(office: Office, limit: number, reserve: number, amount?: number) {
    if (
      !Number.isSafeInteger(limit) ||
      limit < 0 ||
      limit > this.cap ||
      !Number.isSafeInteger(reserve) ||
      reserve < 0 ||
      (amount !== undefined &&
        (!Number.isSafeInteger(amount) ||
          amount < 0 ||
          amount > this.cap * perAttempt)) ||
      reserve > (amount ?? this.tokenCap)
    )
      throw Error("Invalid budget");
    this.transaction(() => {
      if (amount !== undefined)
        this.db
          .prepare("INSERT OR REPLACE INTO shared_budget VALUES(1,?)")
          .run(amount);
      this.db
        .prepare("INSERT OR REPLACE INTO office_caps VALUES(?,?)")
        .run(office, limit);
      this.db
        .prepare("INSERT OR REPLACE INTO reserve VALUES(1,?)")
        .run(reserve);
    });
    if (limit === 0)
      for (const e of this.team.get(office).employees)
        this.revoke(office, e.id);
  }
  // Attempt ceilings are independent of token capacity. The trial and both
  // routes still perform full admission against live usage before dispatch.
  attemptsLeft(office: Office) {
    const c = this.capacity(office);
    if (!c.limit || this.holds.state(office).held) return 0;
    return c.enforced ? Math.max(0,Math.min(c.limit-c.used,this.cap-this.used())) : Number.MAX_SAFE_INTEGER;
  }
  private used() {
    return Number(
      this.db
        .prepare(
          "SELECT count(*) AS n FROM (SELECT at_ms FROM reservations UNION ALL SELECT at_ms FROM prior_usage) WHERE at_ms>?",
        )
        .get(Date.now() - day)?.n,
    );
  }
  private pendingUsage(office: Office) {
    return this.db
      .prepare(
        `SELECT w.event, CAST(a.key AS INTEGER) AS idx, json_extract(a.value,'$.at') AS stamp
      FROM work w, json_each(w.body,'$.attempts') a
      WHERE w.office=? AND json_extract(w.body,'$.state')!='Running' AND json_extract(a.value,'$.tokens') IS NULL
      ORDER BY stamp LIMIT 50`,
      )
      .all(office) as { event: string; idx: number; stamp: number }[];
  }
  reconcileUsage(
    office: Office,
    event: string,
    idx: number,
    stamp: number,
    tokens: number,
  ) {
    this.transaction(() => {
      const job = this.get(office, event),
        attempt = job?.attempts[idx];
      if (
        !job ||
        job.state === "Running" ||
        !Number.isSafeInteger(idx) ||
        !attempt ||
        attempt.at !== stamp ||
        attempt.tokens !== undefined ||
        !Number.isSafeInteger(tokens) ||
        tokens < 0 ||
        tokens > 1e9
      )
        throw Error("Invalid or stale usage");
      attempt.tokens = tokens;
      attempt.verifiedByOwner = true;
      this.save(job);
      this.db
        .prepare(
          "INSERT INTO journal(office,at,actor,action,ref) VALUES(?,?,'Owner',?,?)",
        )
        .run(
          office,
          Date.now(),
          "Reconciled attempt " + (idx + 1) + " at " + tokens + " tokens",
          job.id.slice(0, 12),
        );
    });
  }
  private metered() {
    const rows = this.db
      .prepare(
        `SELECT json_extract(a.value,'$.tokens') tokens FROM work w,json_each(w.body,'$.attempts') a
      WHERE json_extract(a.value,'$.tokens') IS NULL OR json_extract(a.value,'$.at')>?`,
      )
      .all(Date.now() - day);
    const prior = this.db
      .prepare(
        "SELECT coalesce(sum(tokens),0) n,count(tokens) count FROM prior_usage WHERE at_ms>?",
      )
      .get(Date.now() - day)!;
    let reported = Number(prior.n),
      unknown = 0;
    for (const row of rows) {
      if (row.tokens === null) unknown++;
      else reported += Number(row.tokens);
    }
    return {
      reported,
      unknown,
      knownAttempts: rows.length - unknown + Number(prior.count),
      reserved: unknown * perAttempt,
      tokenCap: this.tokenCap,
    };
  }
  poolForModel(model?: string): QuotaPool {
    if (isLocalModel(model)) return "local";
    return isAgyModel(model) ? "antigravity" : "codex";
  }
  poolFor(o: Office, employee?: string, override?: Choices): QuotaPool {
    if (override?.model && override.model !== "default")
      return this.poolForModel(override.model);
    if (employee)
      return this.poolForModel(this.settings.get(o, employee, override).model);
    return this.officePool(o);
  }
  admissionFor(o: Office, employee?: string, override?: Choices) {
    const pool = this.poolFor(o, employee, override);
    const result = this.admission(o, pool);
    if (pool !== "local" || (!employee && !isLocalModel(override?.model)))
      return result;
    if (employee && this.settings.canUseDraft(o, employee, this.settings.get(o, employee, override)))
      return result;
    return {
      ...result,
      unlimited: false,
      slots: 0,
      nextCheck: 0,
      reason: "Local drafts require the current pin and an available researcher.",
    };
  }
  officePool(o: Office): QuotaPool {
    // This is an office-wide capacity summary. Employee dispatch always
    // uses the selected model, even when another pool is available.
    const pools = new Set<QuotaPool>();
    let managerPool: QuotaPool | undefined;
    for (const e of this.team.get(o).employees) {
      if (!e.active) continue;
      const settings = this.settings.get(o, e.id);
      const pool = this.poolForModel(settings.model);
      if (pool === "local" && !this.settings.canUseDraft(o, e.id, settings)) continue;
      pools.add(pool);
      if (e.role === "Manager") managerPool = pool;
    }
    const primary = managerPool ??
      (pools.has("codex") ? "codex" : [...pools][0] ?? "codex");
    const now = Date.now();
    if (this.cooling(primary) <= now) return primary;
    return [...pools].find((pool) => this.cooling(pool) <= now) ?? primary;
  }
  officeAdmission(o: Office) {
    return this.admission(o, this.officePool(o));
  }
  admission(o: Office, pool = "codex") {
    // Old reservations and holds may still use the adapter name.
    if (isLocalPool(pool)) pool = "local";
    const m = this.metered(),
      c = this.capacity(o);
    const remaining = Math.max(
      0,
      this.tokenCap - m.reported - m.reserved - c.reserve,
    );
    const until = this.cooling(pool);
    const cooldown = pool === "local"
      ? "The local server is temporarily at its limit."
      : pool === "antigravity"
        ? "Antigravity (AGY) is temporarily at its limit."
        : "Codex is temporarily at its limit.";
    if (this.holds.state(o).held)
      return {
        unlimited: false,
        reason: "AI runs paused by owner.",
        nextCheck: 0,
        remaining,
        until,
        slots: 0,
      };
    if (!c.enforced && c.limit > 0) {
      const cooling = until > Date.now();
      return {
        unlimited: true,
        reason: cooling ? cooldown : "",
        nextCheck: cooling ? until : 0,
        remaining,
        until,
        slots: cooling ? 0 : Number.MAX_SAFE_INTEGER,
      };
    }
    const sharedUsed = this.used();
    const shortfall = perAttempt + m.reported + m.reserved + c.reserve - m.tokenCap;
    const reason = !c.limit
      ? "This office is paused. Change its daily limit in Runner."
      : this.tokenCap - c.reserve < perAttempt
        ? "The reserved budget leaves too little for one run. Check Runner."
        : remaining < perAttempt
          ? "Daily token limit. " +
            remaining.toLocaleString("en-US") +
            " left, 24,000 needed to start."
          : c.used >= c.limit
            ? "This office reached its daily limit."
            : sharedUsed >= this.cap
            ? "All daily runs across offices have been used."
            : until > Date.now()
              ? cooldown
              : "";
    // A first expiry may release too little after an overage or a limit reduction.
    // Unknown usage never ages out. This forecast does not authorize execution.
    let nextCheck = 0;
    if (reason && c.limit && shortfall <= m.reported) {
      const since = Date.now() - day;
      const shared = sharedUsed >= this.cap
        ? Number(this.db.prepare(`SELECT at_ms FROM (
            SELECT at_ms FROM reservations UNION ALL SELECT at_ms FROM prior_usage
          ) WHERE at_ms>? ORDER BY at_ms LIMIT 1 OFFSET ?`)
            .get(since, sharedUsed - this.cap)?.at_ms ?? 0) : 0;
      const personal = c.used >= c.limit
        ? Number(this.db.prepare(`SELECT r.at_ms FROM reservations r JOIN work w ON w.id=r.job
            WHERE w.office=? AND r.at_ms>? ORDER BY r.at_ms LIMIT 1 OFFSET ?`)
            .get(o, since, c.used - c.limit)?.at_ms ?? 0) : 0;
      let tokensAt = 0;
      if (shortfall > 0) {
        const expiring = this.db.prepare(`SELECT at_ms,tokens FROM prior_usage WHERE at_ms>? AND tokens>0
          UNION ALL SELECT json_extract(a.value,'$.at') at_ms,json_extract(a.value,'$.tokens') tokens
          FROM work w,json_each(w.body,'$.attempts') a
          WHERE json_extract(a.value,'$.at')>? AND json_extract(a.value,'$.tokens')>0 ORDER BY at_ms`).all(since,since);
        let needed = shortfall;
        for (const row of expiring) {
          needed -= Number(row.tokens);
          if (needed <= 0) {
            tokensAt = Number(row.at_ms);
            break;
          }
        }
      }
      const last = Math.max(shared, personal, tokensAt);
      nextCheck = Math.max(until, last ? last + day : 0);
    }
    return {
      unlimited: false,
      reason,
      nextCheck,
      remaining,
      until,
      slots: reason
        ? 0
        : Math.max(
            0,
            Math.min(
              c.limit - c.used,
              this.cap - sharedUsed,
              Math.floor(remaining / perAttempt),
            ),
          ),
    };
  }
  canReplace(job: Job, scope = this.scope()) {
    return job.event.startsWith("task-") && this.staleConnection(job,scope) &&
      !job.output && !job.answer && job.attempts.every(a=>a.status==="quota") &&
      !this.conflicted(job.office,job.event);
  }
  private conflicted(office: Office, event: string) {
    return !!this.db
      .prepare("SELECT 1 FROM conflicts WHERE office=? AND event=?")
      .get(office, event);
  }
  keepOriginal(office: Office, event: string, stamp: number) {
    this.transaction(() => {
      const job = this.get(office, event);
      if (
        !job ||
        job.state === "Running" ||
        !this.db
          .prepare(
            "DELETE FROM conflicts WHERE office=? AND event=? AND at_ms=?",
          )
          .run(office, event, stamp).changes
      )
        throw Error("Stale conflict or job still running");
      this.db
        .prepare(
          "INSERT INTO journal(office,at,actor,action,ref) VALUES(?,?,'Owner','Discarded conflicting request',?)",
        )
        .run(office, Date.now(), job.id.slice(0, 12));
    });
  }
  review(office: Office, event: string, accept: boolean, learn = false, validate?: () => void) {
    this.transaction(() => {
      validate?.();
      const job = this.get(office, event);
      if (
        !job ||
        this.conflicted(office, event) ||
        job.state !== "Awaiting review" ||
        typeof accept !== "boolean"
      )
        throw Error("This result cannot be reviewed");
      if (accept && this.workers.integrity(job) === "changed")
        throw Error(
          "The saved result changed. Reject it and review a fresh brief.",
        );
      if (accept && traceMemory(this.db, office, workPins(job)).stale)
        throw Error(changedSource);
      if(this.workers.integrity(job)==="verified")verdict(this.db,job,accept)
      job.state = accept ? "Accepted" : "Rejected";
      if (learn === true && accept && job.answer) job.lessonApproved = true;
      job.reviewedAt = Date.now();
      if (
        !accept &&
        event.startsWith("flow-") &&
        this.db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='canaries'",
          )
          .get()
      ) {
        const trial = this.db
          .prepare(
            "SELECT c.event FROM canaries c JOIN missions m ON m.id=c.mission AND m.office=c.office JOIN json_each(m.body,'$.artifacts') a WHERE c.office=? AND json_extract(a.value,'$.event')=? AND c.state='Verified'",
          )
          .get(office, event);
        if (trial) {
          this.db
            .prepare(
              "UPDATE canaries SET state='Rolled back' WHERE office=? AND event=?",
            )
            .run(office, trial.event);
          this.db
            .prepare(
              "UPDATE work SET body=json_set(body,'$.lessonApproved',0) WHERE office=? AND event=?",
            )
            .run(office, trial.event);
        }
      }
      this.save(job);
    });
  }
  forgetLesson(office: Office, event: string) {
    this.transaction(() => {
      const job = this.get(office, event);
      if (!job?.lessonApproved) throw Error("No active lesson");
      job.lessonApproved = false;
      this.save(job);
    });
  }
  local(office: Office, employee: string) {
    if (!this.team.authorized(office, employee))
      throw Error("Active researcher required");
    const rule = this.lab.get(office).history.at(-1)!;
    const event = "local-" + rule.id + "-" + employee;
    return this.transaction(() => {
      if (this.get(office, event)) return;
      const id = createHash("sha256")
        .update(JSON.stringify([office, event]))
        .digest("hex");
      const result = {
        gateway: "Check the support scope and response expectations.",
        apps: "Verify the tested binary digest before releasing.",
        studio: "Confirm the project budget before preparing a quote.",
        cloud: "Exclude historical imports from new signup metrics.",
        local: "Request proof of ownership before verification.",
      };
      const job: Job = {
        event,
        id,
        office,
        employee,
        created: Date.now(),
        chain: [],
        checkpoint:
          rule.note +
          " " +
          (prompts[office] ?? this.lab.templates()[office].job),
        version: rule.id,
        state: "Awaiting review",
        attempts: [],
        output: result[office] ?? this.lab.templates()[office].job,
      };
      this.db
        .prepare("INSERT INTO work VALUES(?,?,?,?)")
        .run(id, office, event, JSON.stringify(job));
    });
  }
  usage() {
    return {
      ...this.metered(),
      cap: this.cap,
      used: this.used(),
      cooldowns: engines.map((engine) => ({
        engine,
        until: this.cooling(engine),
      })),
    };
  }
  list(office: Office, selectedReceipt?: string) {
    this.recover();
    const scope=this.scope();
    const jobs = this.db
      .prepare(
        "SELECT body FROM work WHERE office=? ORDER BY rowid DESC LIMIT 30",
      )
      .all(office)
      .map((r) => JSON.parse(String(r.body)) as Job);
    if (selectedReceipt && !jobs.some(j=>j.id===selectedReceipt)) {
      const record=this.db.prepare("SELECT body FROM work WHERE office=? AND id=?").get(office,selectedReceipt);
      if(record) jobs.unshift(JSON.parse(String(record.body)) as Job);
    }
    return {
      ...this.usage(),
      officeUsage: officeUsage(this.db, office, this.team),
      heldByOwner: this.holds.state(office).held,
      pendingUsage: this.pendingUsage(office),
      conflicts: this.db
        .prepare(
          `SELECT c.event,c.at_ms stamp,json_extract(w.body,'$.state') state,json_extract(w.body,'$.employee') employee FROM conflicts c JOIN work w ON w.office=c.office AND w.event=c.event WHERE c.office=?`,
        )
        .all(office) as {
        event: string;
        stamp: number;
        state: string;
        employee: string;
      }[],
      admission: this.officeAdmission(office),
      codexAdmission: this.admission(office, "codex"),
      agyAdmission: this.admission(office, "antigravity"),
      capacity: this.capacity(office),
      team: this.team.get(office),
      jobs: jobs.map((j) => {
        const pins = workPins(j);
        const trace = traceMemory(this.db, office, pins);
        return {
          ...j,
          connectionChanged: this.staleConnection(j,scope),
          integrity: this.workers.integrity(j),
          sourceCheck: {
            stale: trace.stale,
            notes: trace.notes.length,
            lessons: trace.lessons,
          },
        };
      }),

      brief: prompts[office] ?? this.lab.templates()[office].job,
    };
  }
  private get(office: Office, event: string): Job | undefined {
    const row = this.db
      .prepare("SELECT body FROM work WHERE office=? AND event=?")
      .get(office, event);
    if (row) return JSON.parse(String(row.body));
  }
  // Lost reservations count against the cap. Do not infer success or replay after a crash.
  recover() {
    this.transaction(() => {
      for (const row of this.db
        .prepare(
          "SELECT body FROM work WHERE json_extract(body,'$.state')='Running'",
        )
        .all()) {
        const j = JSON.parse(String(row.body)) as Job;
        if (this.workers.interruptIfLost(j)) {
          const a = j.attempts.at(-1);
          if (a?.status === "running") {
            a.status = "unknown";
            a.failure = "process-exit";
            a.retryable = false;
          }
          this.save(j);
        }
      }
    });
  }
  stop(office: Office, event: string) {
    const job = this.get(office, event);
    if (job) {
      this.workers.request(job);
      this.active.get(job.id)?.abort();
    }
  }
  cancelWorker(office: Office, event: string, handle: string) {
    const job = this.get(office, event);
    if (!job || !this.workers.request(job, handle))
      throw Error("Worker changed. Refresh activity.");
    this.active.get(job.id)?.abort();
  }
  revoke(office: Office, employee: string) {
    for (const [id, c] of this.active) {
      const row = this.db
        .prepare("SELECT body FROM work WHERE id=? AND office=?")
        .get(id, office);
      if (row && JSON.parse(String(row.body)).employee === employee) c.abort();
    }
  }
  async run(
    office: Office,
    request: Request,
    resume = false,
    plan?: Plan,
    dialogue = false,
    overrides?: Choices,
    restricted?: () => boolean,
    approval?: string,
    selection?: import("../operations/objectiveRoutes").Selection,
    compatibility?:()=>boolean,
    publicResearch = false,
    sourceModule = false,
  ) {
    if(compatibility && (this.draftHost || plan || dialogue || !restricted || resume || overrides || approval || !request.event.startsWith("check-")))throw Error("Invalid trial.");
    if (this.draftHost && (plan || dialogue || overrides || restricted))
      throw Error("Only standalone draft rehearsal is supported.");
    const draft = this.draftHost
      ? bindDraft(
          this.draftHost,
          office,
          request.employee,
          request.event,
          request.chain,
        )
      : undefined;
    const availability = this.holds.employee(office, request.employee);
    if (availability.held) throw Error("Employee paused. Resume them in Team.");
    const generation = this.holds.state(office);
    if (generation.held) throw Error("AI runs paused by owner.");
    const pinsValid = () => {
      if (plan?.memory && traceMemory(this.db, office, plan.memory).stale)
        return false;
      if (plan?.assignmentValid && !plan.assignmentValid()) return false;
      if (plan?.memoryValid && !plan.memoryValid()) return false;
      if (
        plan?.documentPin &&
        (!dialogue ||
          request.event !== "talk-" + plan.documentPin.step ||
          !this.team.authorized(office, request.employee) ||
          !readExcerpt(this.db, office, request.employee, plan.documentPin))
      )
        return false;
      if (
        plan?.mission &&
        !this.db
          .prepare(
            "SELECT 1 FROM missions WHERE office=? AND id=? AND json_extract(body,'$.state')='Running' AND json_extract(body,'$.dispatch.nonce')=? AND json_extract(body,'$.dispatch.event')=? AND json_extract(body,'$.grant.employees[' || json_array_length(body,'$.artifacts') || ']')=?",
          )
          .get(
            office,
            plan.mission.id,
            plan.mission.nonce,
            request.event,
            request.employee,
          )
      )
        return false;
      if (!plan?.checklistPins?.length) return true;
      try {
        const registry = new Registry(this.db, this.team);
        return plan.checklistPins.every((pin) => {
          if (!pin.project)
            return (
              !dialogue &&
              registry.check(office, pin.id, request.employee).nonce ===
                pin.nonce
            );
          if (!dialogue) return false;
          const row = this.db
            .prepare(
              "SELECT body FROM projects WHERE office=? AND id=? AND revision=?",
            )
            .get(office, pin.project, pin.revision ?? -1);
          if (!row) return false;
          const p = JSON.parse(String(row.body));
          if (p.loan) {
            const loan = draftLoan(registry, office, p);
            return (
              p.id === pin.project &&
              p.actor === request.employee &&
              "talk-" + p.step === request.event &&
              loan?.id === pin.id &&
              loan?.nonce === pin.nonce
            );
          }
          return (
            registry.check(office, pin.id, request.employee).nonce ===
              pin.nonce &&
            p.actor === request.employee &&
            "talk-" + p.step === request.event &&
            p.grants?.includes(request.employee + ":" + pin.nonce)
          );
        });
      } catch {
        return false;
      }
    };
    const approvedDraft = () => {
      if (!draft) return true;
      try {
        return (
          draft.valid() &&
          draft.matches(validate(this.settings.get(office, request.employee)))
        );
      } catch {
        return false;
      }
    };
    const scope=this.scope();
    let frozenRoute: Job|undefined
    let objectiveKind:Job["objectiveKind"];
    let alternate=false
    const permitted = () =>
      scope===this.scope() &&
      (!frozenRoute || frozenRoute.connectionScope===scope) &&
      (!frozenRoute?.alternate || this.settings.policy(office,request.employee).revision===frozenRoute.routeRevision) &&
      (!frozenRoute || !this.settings.conflict(office,request.employee,frozenRoute.settings!,frozenRoute.chain,frozenRoute.routeRevision??0)) &&
      approvedDraft() &&
      (!restricted || restricted()) &&
      availability.revision ===
        this.holds.employee(office, request.employee).revision &&
      pinsValid() &&
      generation.revision === this.holds.state(office).revision &&
      (dialogue
        ? !!plan &&
          request.event.startsWith("talk-") &&
          this.team
            .get(office)
            .employees.some((e) => e.active && e.id === request.employee)
        : this.team.authorized(office, request.employee) ||
          (!!plan?.mission &&
            request.chain.length === 1 &&
            request.chain[0] === "codex" &&
            temporaryPermission(
              this.db,
              office,
              request.employee,
              plan.mission.id,
              request.event,
            )));
    this.recover();
    const { employee, event, chain } = request;
    if (
      plan &&
      (plan.event !== event ||
        plan.employee !== employee ||
        plan.version !== this.lab.get(office).history.at(-1)!.id)
    )
      throw Error("Stale task plan");
    if (!approvedDraft())
      throw Error("Review the current draft grant and employee settings.");
    if (!Object.hasOwn(this.lab.templates(), office) || !permitted()) {
      if (plan?.memory && traceMemory(this.db, office, plan.memory).stale)
        throw Error(changedSource);
      throw Error("Active researcher required");
    }
    if (
      typeof event !== "string" ||
      !/^[a-z0-9_-]{1,48}$/i.test(event) ||
      !Array.isArray(chain) ||
      !chain.length ||
      (!draft && chain.some((e) => e !== "codex" || !engines.includes(e))) ||
      new Set(chain).size !== chain.length
    )
      throw Error("Invalid job or provider order");
    const currentSettings = () =>
      validate(this.settings.get(office, employee, overrides));
    const c = new AbortController();
    const job = this.transaction(() => {
      if (!permitted()) throw Error("Execution permission changed.");
      if(approval!==undefined){
        if(!plan||plan.event!==event||plan.employee!==employee||dialogue||overrides||draft)throw Error("Invalid objective approval")
        const current=objectivePreview(this,office,plan,selection)
        if(current.digest!==approval||current.route.blocked)throw Error("The approved model changed. Preview again.")
        overrides=current.route.settings
        objectiveKind=current.route.history.category;
        alternate=current.route.alternate
      }
      const old = this.get(office, event);
      if (old) {
        if (this.conflicted(office, event)) return null;
        if (
          old.draftGrant !== draft?.digest ||
          (old.goal && !plan) ||
          (plan && old.checkpoint !== plan.digest) ||
          old.employee !== employee ||
          old.chain.join() !== chain.join()
        ) {
          this.db
            .prepare("INSERT OR IGNORE INTO conflicts VALUES(?,?,?)")
            .run(office, event, Date.now());
          return null;
        }
        if (
          !resume ||
          !this.resumable(old)
        )
          return old;
        if (isLocalModel(this.settings.get(office, employee, overrides).model))
          throw Error("Local models require a confirmed researcher draft.");
        if(this.staleConnection(old,scope)) throw Error(changedConnection);
        if (!old.settings)
          throw Error("Missing original agent settings. Start a new job.");
        if(old.alternate&&(!approval||!alternate||this.settings.policy(office,employee).revision!==old.routeRevision))throw Error("Alternative approval changed. Review the brief.")
        this.settings.requireMatch(office,employee,old.settings,old.chain,old.routeRevision??0)
        validate(old.settings);
        if (!this.workers.matchesCheckpoint(old))
          throw Error("The saved checkpoint changed. Review the original receipt.");
        if (draft && !draft.matches(old.settings))
          throw Error("Draft settings changed.");
        old.pid = process.pid;
        old.lease = randomUUID();
        old.deadline = Date.now() + 210000;
        old.state = "Running";
        old.supervised = true;
        this.workers.claim(old);
        this.save(old);
        this.active.set(old.id, c);
        return old;
      }
      if (resume) throw Error("Unknown job");
      if(plan?.replaces){
        const previous=this.get(office,plan.replaces);
        if(!approval || !previous || previous.office!==office || previous.event!==plan.replaces ||
          previous.employee!==employee || previous.checkpoint!==plan.digest ||
          !this.canReplace(previous,scope))
          throw Error("The paused brief changed. Review again.");
        this.save({...previous,state:"Replaced by "+event});
      }
      const rule = this.lab.get(office).history.at(-1)!;
      const checkpoint =
        compatibility ? "check-"+event : draft?.digest ??
        plan?.digest ??
        rule.note + " " + (prompts[office] ?? this.lab.templates()[office].job);
      const id = createHash("sha256")
        .update(JSON.stringify([office, event]))
        .digest("hex");
      const same = this.db
        .prepare(
          "SELECT body FROM work WHERE office=? AND json_extract(body,'$.checkpoint')=? AND json_extract(body,'$.created')>? AND json_array_length(body,'$.chain')>0 AND json_extract(body,'$.state') IN ('Running','Awaiting review','Accepted','Waiting for quota','Budget paused') LIMIT 1",
        )
        .get(office, checkpoint, Date.now() - day);
      if (same)
        throw Error(
          "Equivalent task already on file. Check existing receipts.",
        );
      const j: Job = {
        pid: process.pid,
        lease: randomUUID(),
        supervised: true,
        deadline: Date.now() + 210000,
        settings: currentSettings(),
        assignedDefaults: this.settings.get(office, employee),
        ...(objectiveKind?{objectiveKind}:{}),
        ...(alternate?{alternate:true}:{}),
        connectionScope:scope,
        ...(compatibility?{compatibility:true as const}:{}),
        routeRevision:this.settings.policy(office,employee).revision,
        draftGrant: draft?.digest,
        id,
        office,
        version: rule.id,
        goal: plan?.goal,
        options: plan?.options,
        sources: plan?.sources,
        memory: plan?.memory,
        employee,
        event,
        chain: [...chain],
        created: Date.now(),
        state: "Running",
        checkpoint,
        attempts: [],
      };
      this.settings.requireMatch(office,employee,j.settings!,chain)
      if (draft && !draft.matches(j.settings!))
        throw Error("Draft settings changed.");
      this.db
        .prepare("INSERT INTO work VALUES(?,?,?,?)")
        .run(id, office, event, JSON.stringify(j));
      this.workers.claim(j);
      this.active.set(id, c);
      return j;
    });
    if (!job) throw Error("Conflicting request");
    if (this.active.get(job.id) !== c) return job;
    frozenRoute=job;
    const owns = () => {
      const claim = this.get(office, event);
      return (
        claim?.state === "Running" &&
        claim.pid === process.pid &&
        claim.lease === job.lease &&
        this.workers.valid(claim) &&
        this.workers.valid(job) &&
        (claim.deadline ?? 0) > Date.now()
      );
    };
    const fence = () => {
      if (!owns()) throw Error("Worker no longer owns checkpoint");
    };
    let nextBeat = Date.now() + 5000;
    const guard = setInterval(() => {
      try {
        if (
          this.conflicted(office, event) ||
          !owns() ||
          this.workers.canceled(job) ||
          !permitted() ||
          this.capacity(office).limit === 0
        )
          c.abort();
        else if (!c.signal.aborted && Date.now() >= nextBeat) {
          if (!this.workers.heartbeat(job)) c.abort();
          nextBeat = Date.now() + 5000;
        }
      } catch {
        c.abort();
      }
    }, 500);
    try {
      job.state = "Waiting for quota";
      for (const engine of job.chain) {
        const profile = draft?.profile(engine);
        const agy = !profile && isAgyModel(job.settings?.model);
        const identity = agy
          ? { accountRef: "Antigravity CLI", quotaPool: "antigravity" }
          : accountReceipt(engine, this.connection, profile);
        const pool = identity.quotaPool;
        const requested = profile
          ? {
              ...job.settings,
              model: profile.model,
              effort: job.settings?.effort,
            }
          : undefined;
        const attempt: Attempt = {
          ...identity,
          engine,
          requested,
          path: this.execute === invoke ? "codex-cli" : "simulation",
          at: Date.now(),
          status: "running",
        };
        const admitted = this.transaction(() => {
          fence();
          if (draft) {
            if (job.attempts.some((a) => a.engine === engine)) return false;
            // Another task's cooldown cannot authorize this task's alternate.
            if (
              engine !== job.chain[0] &&
              (job.attempts.length !== 1 ||
                job.attempts[0].engine !== job.chain[0] ||
                job.attempts[0].status !== "quota")
            )
              return false;
            if (
              job.attempts.some(
                (a) =>
                  a.status !== "quota" ||
                  a.engine==="lmstudio" || a.engine==="ollama" || draft.profile(a.engine).pool === profile!.pool,
              )
            ) {
              job.state = "Stopped · no independent quota pool";
              return false;
            }
            if (!draft.permits(job.attempts)) {
              job.state = "Stopped · draft allowance reached";
              return false;
            }
          }
          if (this.workers.canceled(job)) {
            job.state = "Canceled";
            return false;
          }
          if (this.cooling(pool) > Date.now()) return false;
          if (
            this.conflicted(office, event) ||
            !permitted() ||
            c.signal.aborted
          ) {
            job.state = "Canceled";
            return false;
          }
          const trigger = plan?.mission
            ? this.db
                .prepare(
                  "SELECT json_extract(body,'$.grant.spec.trigger') t FROM missions WHERE office=? AND id=?",
                )
                .get(office, plan.mission.id)?.t
            : "manual";
          if (
            (trigger !== "manual" || event.startsWith("crm-")) &&
            this.hours.read(office).quiet
          ) {
            job.state = "Quiet hours";
            return false;
          }
          if (this.admission(office, pool).reason) {
            job.state = "Budget paused";
            return false;
          }
          this.db
            .prepare("INSERT INTO reservations(at_ms,job,engine) VALUES(?,?,?)")
            .run(attempt.at, job.id, engine);
          job.attempts.push(attempt);
          if (draft) job.deadline = Date.now() + 210000;
          job.state = "Running";
          this.save(job);
          return true;
        });
        if (!admitted) {
          if (job.state !== "Waiting for quota") break;
          continue;
        }
        const result = await (
          draft && this.draftHost
            ? (async () =>
                this.draftHost!.execute(engine, draft.packet, c.signal, {
                  ...requested!,
                }))()
            : this.execute(
                "codex",
                compatibility ? testPrompt : plan?.prompt ??
                  "Use only the following fictional record. No tools, links or external actions. Answer in one short sentence under 35 words. " +
                    job.checkpoint,
                c.signal,
                job.settings,
                () => owns() && !this.workers.canceled(job) && !this.conflicted(office,event) && permitted() && (!compatibility || compatibility()),
                publicResearch, sourceModule,
              )
        ).catch(() => ({
          status: "error" as const,
          tokens: undefined,
          text: undefined,
          reset: undefined,
        }));
        if (publicResearch && "webSearchCount" in result && typeof result.webSearchCount === "number") job.webSearchCount = (job.webSearchCount ?? 0) + result.webSearchCount;
        attempt.elapsedMs = Math.max(0, Date.now() - attempt.at);
        attempt.status = result.status;
        const failure = runnerFailure(result.status, "failure" in result ? result.failure : undefined);
        if (failure) {
          attempt.failure = failure;
          attempt.retryable = runnerFailureDetails(failure)?.retryable;
        }
        if ("failureDetail" in result && typeof result.failureDetail === "string" && result.failureDetail) {
          attempt.failureDetail = result.failureDetail.slice(0, 180);
        }
        attempt.tokens =
          Number.isSafeInteger(result.tokens) && result.tokens! >= 0
            ? result.tokens
            : undefined;
        if (result.status !== "quota" && result.tokens !== undefined && attempt.tokens === undefined) {
          attempt.status = "invalid usage";
          attempt.failure = "malformed-output";
          attempt.failureDetail = "invalid-usage";
          attempt.retryable = false;
          job.state = "Stopped · invalid usage";
          break;
        }
        if ("usage" in result) attempt.usage = result.usage;
        if (attempt.path === "codex-cli" && result.status === "ok" && "reportedModel" in result)
          attempt.reportedModel = result.reportedModel;
        if (c.signal.aborted || this.workers.canceled(job) || !permitted()) {
          job.state = "Canceled";
          break;
        }
        if (result.status === "quota") {
          const { review, until, estimated } = quotaDisposition(result, Date.now());
          if (review) attempt.status = "quota-" + review;
          if (review === "invalid-usage") {
            delete attempt.tokens;
            delete attempt.usage;
          }
          attempt.resetAt = until;
          attempt.estimatedReset = estimated;
          job.state = review ? "Stopped · check provider activity" : "Waiting for quota";
          this.transaction(() => {
            fence();
            this.db
              .prepare(
                "INSERT INTO holds VALUES(?,?) ON CONFLICT(engine) DO UPDATE SET until_ms=max(until_ms,excluded.until_ms)",
              )
              .run(pool, until);
            if (review) {
              // Close the claim, hold the pool and save the terminal receipt together.
              if (this.workers.canceled(job) || c.signal.aborted ||
                  !permitted() || this.conflicted(office,event)) job.state = "Canceled";
              this.workers.finish(job);
              this.save(job);
            } else this.save({ ...job, state: "Running" });
          });
          if (review) return job;
          continue;
        }
        const maxChars = plan?.documentPin
          ? 6000
          : publicResearch
            ? hasStructuredOutreachJson(result.text)
              ? PUBLIC_RESEARCH_STRUCTURED_MAX_CHARS
              : PUBLIC_RESEARCH_MAX_CHARS
            : sourceModule
              ? 18000
              : hasCodeFileBlocks(result.text)
                ? CODE_DELIVERABLE_MAX_CHARS
                : DELIVERABLE_MAX_CHARS;
        if (compatibility) {
          job.state = result.status==="ok" && result.text?.trim()==="WAIT"
            ? "Trial passed" : "Trial stopped · "+(result.status==="ok"?"unexpected reply":result.status);
        } else if (
          dialogue &&
          result.status === "ok" &&
          result.text?.trim() &&
          result.text.length <= maxChars
        ) {
          job.state = "Answered";
          job.output = result.text.trim();
        } else if (plan?.documentPin) {
          if (result.status === "ok" && result.text && result.text.length > maxChars) {
            attempt.failure = "output-too-long";
            attempt.retryable = runnerFailureDetails("output-too-long")?.retryable;
            attempt.failureDetail = `Response was ${result.text.length} chars (limit ${maxChars})`;
          }
          job.state = "Stopped · private draft unavailable";
        } else if (
          dialogue &&
          result.status === "ok" &&
          result.text?.trim() &&
          result.text.length > maxChars
        ) {
          attempt.failure = "output-too-long";
          attempt.retryable = runnerFailureDetails("output-too-long")?.retryable;
          attempt.failureDetail = `Response was ${result.text.length} chars (limit ${maxChars})`;
          job.state = "Stopped · error";
        } else if (plan && result.status === "ok" && result.text) {
          if (result.text.length > maxChars) {
            attempt.failure = "output-too-long";
            attempt.retryable = runnerFailureDetails("output-too-long")?.retryable;
            attempt.failureDetail = `Response was ${result.text.length} chars (limit ${maxChars})`;
            job.state = "Stopped · error";
          } else {
            const output = inspect(result.text);
            if (output) {
              job.state = "Awaiting review";
              job.answer = output;
              job.output = output.deliverable;
            } else {
              job.state = "Stopped · invalid structured answer";
              attempt.failure = "malformed-output";
              attempt.retryable = false;
            }
          }
        } else if (
          result.status === "ok" &&
          result.text &&
          result.text.length <= 700 &&
          result.text.split(/\s+/).length <= 35
        ) {
          job.state = "Awaiting review";
          job.output = result.text;
        } else {
          if (result.status === "ok") {
            if (result.text && result.text.length > maxChars) {
              attempt.failure = "output-too-long";
              attempt.retryable = runnerFailureDetails("output-too-long")?.retryable;
              attempt.failureDetail = `Response was ${result.text.length} chars (limit ${maxChars})`;
              job.state = "Stopped · error";
            } else {
              attempt.failure = "malformed-output";
              attempt.retryable = false;
              job.state = "Stopped · invalid output";
            }
          } else {
            job.state = "Stopped · " + result.status;
          }
        }
        break;
      }
      if(compatibility && ["Waiting for quota","Budget paused","Quiet hours"].includes(job.state)) job.state="Trial stopped · "+job.state;
      if (
        draft &&
        job.state === "Waiting for quota" &&
        job.attempts.length === job.chain.length
      )
        job.state = "Stopped · approved routes exhausted";
      this.transaction(() => {
        fence();
        if (
          this.workers.canceled(job) ||
          c.signal.aborted ||
          (["Awaiting review", "Answered","Trial passed"].includes(job.state) &&
            (!permitted() || this.conflicted(office, event)))
        ) {
          job.state = "Canceled";
          delete job.output;
          delete job.answer;
        }
        if (plan?.documentPin && job.state === "Answered" && job.output) {
          if(plan.documentPin.reportMonth){
            // Fail closed. Keep only the verified draft, never the wrapper or rejection text.
            let draft="";
            try{
              const result=JSON.parse(job.output);
              if(result?.action==="match" && result.month===plan.documentPin.reportMonth &&
                Object.keys(result).length===3 && typeof result.draft==="string" && result.draft.length<=6000)
                draft=result.draft.trim();
            }catch{}
            job.output=draft;
          }
          if (
            !this.db
              .prepare(
                "UPDATE private_excerpts SET draft=? WHERE office=? AND project=? AND nonce=?",
              )
              .run(
                job.output,
                office,
                plan.documentPin.id,
                plan.documentPin.nonce,
              ).changes
          )
            throw Error("Source changed.");
          job.privateDigest = createHash("sha256")
            .update(job.output)
            .digest("hex");
        }
        if (plan?.documentPin) {
          delete job.output;
          delete job.answer;
        }
        const last = job.attempts.at(-1);
        if (
          last?.status === "ok" &&
          (last.engine === "codex" || !!draft) &&
          ["Answered", "Awaiting review"].includes(job.state)
        ) {
          last.deliveredAt = Date.now();
          last.delivery = this.execute === invoke ? "codex-cli" : "simulation";
        }
        // Restricted sales output belongs only in the reviewed stage record.
        const saved = restricted
          ? { ...job, output: undefined, answer: undefined }
          : job;
        this.workers.finish(saved);
        if (last?.delivery === "codex-cli" && this.execute === invoke &&
            last.status === "ok" && ["Answered","Awaiting review"].includes(saved.state)) {
          for (const pin of plan?.checklistPins ?? []) {
            if (!pin.project) recordUse(this.db,office,pin.id,employee,pin.nonce,"checklist");
          }
        }
        if(approval&&this.execute===invoke&&this.workers.integrity(saved)==="verified")recordTrial(this.db,saved)
        this.save(saved);
      });
      return job;
    } finally {
      clearInterval(guard);
      if (this.active.get(job.id) === c) this.active.delete(job.id);
    }
  }
}
