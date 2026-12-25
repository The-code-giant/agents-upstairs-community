import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import type { Runner } from "../runtime/runner.ts";
import { screenNote } from "../workspace/vault.ts";

export const RECURRING_INTERVALS = [5, 15, 30, 60, 240, 1440] as const;
export type RecurringInterval = (typeof RECURRING_INTERVALS)[number];
export type RecurringKind = "lead_outreach" | "research" | "general";

export type RecurringOperationInput = {
  title: string;
  assignee: string;
  intervalMinutes: RecurringInterval;
  kind?: RecurringKind;
  maxOutreach?: number;
  prompt: string;
};

export type RecurringOutreachDraftView = {
  id: string;
  operationId: string;
  projectId: string | null;
  company: string;
  domain: string;
  to: string;
  subject: string;
  body: string;
  rationale: string;
  status: "draft" | "sent" | "dismissed";
  createdAt: number;
  sentAt?: number | null;
  reviewedBy?: string;
  reviewNote?: string;
  gmailMessageId?: string;
  gmailThreadId?: string;
  fromAddress?: string;
};

export type RecurringOperationRunView = {
  id: string;
  operationId: string;
  projectId: string | null;
  startedAt: number;
  finishedAt: number | null;
  status: "running" | "ok" | "skipped" | "error";
  leadsStaged: number;
  draftsStaged: number;
  emailsSent: number;
  summary: string;
};

export type RecurringOperationView = {
  id: string;
  title: string;
  prompt: string;
  assignee: string;
  assigneeName: string;
  department: string;
  createdBy: string;
  createdByName: string;
  intervalMinutes: RecurringInterval;
  kind: RecurringKind;
  maxOutreach: number;
  autoSend: boolean;
  dailySendCap: number;
  sentToday: number;
  nextSendWindowAt?: number | null;
  pendingDraftCount: number;
  totalSentCount: number;
  status: "active" | "paused";
  nextDue: number;
  lastRunAt: number;
  lastProjectId: string | null;
  lastStatus: "idle" | "running" | "ok" | "skipped" | "error";
  lastSummary: string;
  runCount: number;
  consecutiveFailures: number;
  createdAt: number;
  updatedAt: number;
  recentRuns: RecurringOperationRunView[];
  drafts: RecurringOutreachDraftView[];
  sentDrafts: RecurringOutreachDraftView[];
};

export type LaunchRecurringProject = (args: {
  office: Office;
  operation: {
    id: string;
    title: string;
    assignee: string;
    createdBy: string;
    kind: RecurringKind;
    maxOutreach: number;
    intervalMinutes: RecurringInterval;
  };
  goal: string;
  success: string;
}) => string | null;

export type RecurringLaunchResult = {
  launched: boolean;
  projectId: string | null;
  reason?: string;
};

const MAX_ACTIVE_OPERATIONS_PER_OFFICE = 12;
const MAX_CONSECUTIVE_FAILURES = 3;
const AUTO_PAUSE_COOLDOWN_MS = 30 * 60 * 1000;
const RESUME_MIN_LEAD_MS = 60_000;

const OUTREACH_HINT =
  /\b(?:outreach|email|emails|contact|contacts|client|clients|lead|leads|prospect|prospects)\b/i;

const DOMAIN_REGEX = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const GENERIC_WEBMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "ymail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
]);

function inferDraftDomain(
  rawDraft: Record<string, unknown>,
  leads: Record<string, unknown>[],
): string {
  const direct =
    normalizeDomain(rawDraft.domain) ||
    normalizeDomain(rawDraft.sourceUrl) ||
    normalizeDomain(rawDraft.source_url) ||
    normalizeDomain(rawDraft.website) ||
    normalizeDomain(rawDraft.url);
  if (direct) return direct;

  const recipient =
    typeof rawDraft.to === "string"
      ? rawDraft.to
      : typeof rawDraft.recipient === "string"
        ? rawDraft.recipient
        : "";
  const atIdx = recipient.lastIndexOf("@");
  if (atIdx >= 0) {
    const emailDomain = normalizeDomain(recipient.slice(atIdx + 1));
    if (emailDomain && !GENERIC_WEBMAIL_DOMAINS.has(emailDomain)) {
      return emailDomain;
    }
  }

  const companyKey =
    typeof rawDraft.company === "string"
      ? rawDraft.company.trim().toLowerCase()
      : "";
  if (companyKey) {
    for (const lead of leads) {
      const leadCompany =
        typeof lead.company === "string"
          ? lead.company.trim().toLowerCase()
          : "";
      if (leadCompany && leadCompany === companyKey) {
        const leadDomain = normalizeDomain(lead.domain);
        if (leadDomain) return leadDomain;
      }
    }
  }
  return "";
}

const VALID_STAGES = [
  "Research",
  "Qualified",
  "Contacted",
  "Proposal ready",
  "On hold",
  "Closed",
] as const;

type LeadStage = (typeof VALID_STAGES)[number];

const STAGE_LOOKUP = new Map<string, LeadStage>(
  VALID_STAGES.map((stage) => [stage.toLowerCase(), stage]),
);

const intervalSchema = z.union([
  z.literal(5),
  z.literal(15),
  z.literal(30),
  z.literal(60),
  z.literal(240),
  z.literal(1440),
]);

const kindSchema = z.enum(["lead_outreach", "research", "general"]);

export const recurringOperationInputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(3, "Title must be between 3 and 90 characters.")
    .max(90, "Title must be between 3 and 90 characters.")
    .refine(
      (v) => !/[\x00-\x1f\x7f]/.test(v),
      "Title cannot contain control characters.",
    ),
  assignee: z
    .string()
    .trim()
    .min(1, "Assignee is required.")
    .max(120, "Assignee is too long."),
  intervalMinutes: intervalSchema,
  kind: kindSchema.optional(),
  maxOutreach: z.number().int().min(0).max(5).optional(),
  prompt: z
    .string()
    .trim()
    .min(12, "Prompt must be between 12 and 1200 characters.")
    .max(1200, "Prompt must be between 12 and 1200 characters.")
    .refine(
      (v) => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v),
      "Prompt cannot contain control characters.",
    ),
});

type OperationRow = {
  id: string;
  office: string;
  title: string;
  prompt: string;
  assignee: string;
  created_by: string;
  department: string;
  interval_minutes: number;
  kind: string;
  max_outreach: number;
  auto_send: number;
  daily_send_cap?: number | null;
  paused_by?: string | null;
  status: string;
  next_due: number;
  last_run_at: number;
  last_project_id: string | null;
  last_status: string;
  last_summary: string;
  run_count: number;
  consecutive_failures: number;
  created_at: number;
  updated_at: number;
};

type RunRow = {
  id: string;
  operation_id: string;
  office: string;
  project_id: string | null;
  started_at: number;
  finished_at: number | null;
  status: string;
  leads_staged: number;
  drafts_staged: number;
  emails_sent: number;
  summary: string;
  baseline_domains?: string | null;
};

type DraftRow = {
  id: string;
  operation_id: string;
  office: string;
  project_id: string | null;
  company: string;
  domain: string;
  recipient: string;
  subject: string;
  body: string;
  rationale: string;
  status: string;
  created_at: number;
  sent_at?: number | null;
  reviewed_by?: string | null;
  review_note?: string | null;
  gmail_message_id?: string | null;
  gmail_thread_id?: string | null;
  from_address?: string | null;
};

type ValidatedInput = {
  title: string;
  assignee: string;
  intervalMinutes: RecurringInterval;
  kind: RecurringKind;
  maxOutreach: number;
  prompt: string;
};

function normalizeTitle(title: string): string {
  return title.trim().replace(/\s+/g, " ").toLowerCase();
}

function normalizeDomain(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d+$/, "")
    .replace(/^www\./, "")
    .replace(/\.+$/, "");
  if (!cleaned || cleaned.length > 253) return "";
  return DOMAIN_REGEX.test(cleaned) ? cleaned : "";
}

function sanitizePhrase(raw: unknown, maxLen = 220): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw
    .replace(/[\p{C}<>]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen)
    .trim();
  if (!cleaned) return undefined;
  try {
    screenNote(cleaned);
    return cleaned;
  } catch {
    return undefined;
  }
}

function sanitizeDraftText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .trim()
    .slice(0, maxLen)
    .trim();
}

function validateInput(input: RecurringOperationInput): ValidatedInput {
  const parsed = recurringOperationInputSchema.parse(input);
  screenNote(parsed.title);
  screenNote(parsed.prompt);
  screenNote(parsed.title + "\n" + parsed.prompt);

  const kind: RecurringKind =
    parsed.kind ??
    ((parsed.maxOutreach !== undefined && parsed.maxOutreach > 0) ||
    OUTREACH_HINT.test(parsed.prompt) ||
    OUTREACH_HINT.test(parsed.title)
      ? "lead_outreach"
      : "general");

  const maxOutreach =
    parsed.maxOutreach !== undefined
      ? parsed.maxOutreach
      : kind === "lead_outreach"
        ? 2
        : 0;

  return {
    title: parsed.title,
    assignee: parsed.assignee,
    intervalMinutes: parsed.intervalMinutes,
    kind,
    maxOutreach,
    prompt: parsed.prompt,
  };
}

function coerceInterval(value: number): RecurringInterval {
  return (RECURRING_INTERVALS as readonly number[]).includes(value)
    ? (value as RecurringInterval)
    : 60;
}

function coerceKind(value: string): RecurringKind {
  if (value === "lead_outreach" || value === "research" || value === "general") {
    return value;
  }
  return "general";
}

function coerceLastStatus(
  value: string,
): "idle" | "running" | "ok" | "skipped" | "error" {
  if (
    value === "idle" ||
    value === "running" ||
    value === "ok" ||
    value === "skipped" ||
    value === "error"
  ) {
    return value;
  }
  return "idle";
}

function coerceRunStatus(value: string): "running" | "ok" | "skipped" | "error" {
  if (
    value === "running" ||
    value === "ok" ||
    value === "skipped" ||
    value === "error"
  ) {
    return value;
  }
  return "error";
}

function coerceDraftStatus(value: string): "draft" | "sent" | "dismissed" {
  if (value === "draft" || value === "sent" || value === "dismissed") {
    return value;
  }
  return "draft";
}

function extractStructuredPayload(text: string): {
  leads: Record<string, unknown>[];
  outreachDrafts: Record<string, unknown>[];
} {
  const empty = { leads: [], outreachDrafts: [] };
  if (typeof text !== "string" || !text.trim()) return empty;

  const parseCandidate = (
    raw: string,
  ): {
    leads: Record<string, unknown>[];
    outreachDrafts: Record<string, unknown>[];
  } | null => {
    try {
      const parsed = JSON.parse(raw.trim());
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return null;
      }
      const obj = parsed as Record<string, unknown>;
      const rawLeads = Array.isArray(obj.leads) ? obj.leads : null;
      const rawDrafts = Array.isArray(obj.outreachDrafts)
        ? obj.outreachDrafts
        : Array.isArray(obj.outreach_drafts)
          ? obj.outreach_drafts
          : Array.isArray(obj.drafts)
            ? obj.drafts
            : null;
      if (!rawLeads && !rawDrafts) return null;
      return {
        leads: (rawLeads ?? []).filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === "object" && !Array.isArray(item),
        ),
        outreachDrafts: (rawDrafts ?? []).filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === "object" && !Array.isArray(item),
        ),
      };
    } catch {
      return null;
    }
  };

  // 1. Scan fenced code blocks from last to first (JSON output block is requested at end)
  const fencedBlocks: string[] = [];
  const fencePattern = /```(?:json)?[ \t]*\r?\n([\s\S]*?)```/gi;
  for (const match of text.matchAll(fencePattern)) {
    if (match[1]) fencedBlocks.push(match[1]);
  }
  for (let i = fencedBlocks.length - 1; i >= 0; i--) {
    const candidate = parseCandidate(fencedBlocks[i]);
    if (candidate) return candidate;
  }

  // 2. Fallback: scan balanced JSON objects containing leads / outreachDrafts from end
  const braceStarts: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") braceStarts.push(i);
  }
  for (let idx = braceStarts.length - 1; idx >= 0; idx--) {
    const start = braceStarts[idx];
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = start; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end > start) {
      const slice = text.slice(start, end + 1);
      if (/"(?:leads|outreachDrafts|outreach_drafts|drafts)"/.test(slice)) {
        const candidate = parseCandidate(slice);
        if (candidate) return candidate;
      }
    }
  }

  return empty;
}

export class RecurringOperations {
  launchProject?: LaunchRecurringProject;
  isProjectActive?: (office: Office, projectId: string) => boolean;
  private onSupersedeRun?: (
    o: Office,
    oldProjectId: string,
    newProjectId: string,
  ) => void;

  constructor(
    private r: Runner,
    hooks?: {
      launchProject?: LaunchRecurringProject;
      isProjectActive?: (office: Office, projectId: string) => boolean;
    },
  ) {
    if (hooks?.launchProject) this.launchProject = hooks.launchProject;
    if (hooks?.isProjectActive) this.isProjectActive = hooks.isProjectActive;

    r.db.exec(`
      CREATE TABLE IF NOT EXISTS recurring_operations (
        id TEXT PRIMARY KEY,
        office TEXT NOT NULL,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        assignee TEXT NOT NULL,
        created_by TEXT NOT NULL,
        department TEXT NOT NULL DEFAULT '',
        interval_minutes INTEGER NOT NULL,
        kind TEXT NOT NULL DEFAULT 'general',
        max_outreach INTEGER NOT NULL DEFAULT 0,
        auto_send INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        next_due INTEGER NOT NULL,
        last_run_at INTEGER NOT NULL DEFAULT 0,
        last_project_id TEXT,
        last_status TEXT NOT NULL DEFAULT 'idle',
        last_summary TEXT NOT NULL DEFAULT '',
        run_count INTEGER NOT NULL DEFAULT 0,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS recurring_operations_due
        ON recurring_operations(office, status, next_due);

      CREATE TABLE IF NOT EXISTS recurring_operation_runs (
        id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL,
        office TEXT NOT NULL,
        project_id TEXT,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        status TEXT NOT NULL,
        leads_staged INTEGER NOT NULL DEFAULT 0,
        drafts_staged INTEGER NOT NULL DEFAULT 0,
        emails_sent INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL DEFAULT '',
        baseline_domains TEXT
      );
      CREATE INDEX IF NOT EXISTS recurring_operation_runs_op
        ON recurring_operation_runs(operation_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS recurring_operation_runs_proj
        ON recurring_operation_runs(office, project_id);

      CREATE TABLE IF NOT EXISTS recurring_outreach_drafts (
        id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL,
        office TEXT NOT NULL,
        project_id TEXT,
        company TEXT NOT NULL,
        domain TEXT NOT NULL,
        recipient TEXT NOT NULL,
        subject TEXT NOT NULL,
        body TEXT NOT NULL,
        rationale TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS recurring_outreach_drafts_op
        ON recurring_outreach_drafts(operation_id, created_at DESC);
    `);
    try {
      r.db.exec(
        "ALTER TABLE recurring_operation_runs ADD COLUMN baseline_domains TEXT",
      );
    } catch {
      // Column already exists on upgraded databases
    }
    for (const ddl of [
      "ALTER TABLE recurring_operations ADD COLUMN daily_send_cap INTEGER NOT NULL DEFAULT 10",
      "ALTER TABLE recurring_operations ADD COLUMN paused_by TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE recurring_outreach_drafts ADD COLUMN sent_at INTEGER",
      "ALTER TABLE recurring_outreach_drafts ADD COLUMN reviewed_by TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE recurring_outreach_drafts ADD COLUMN review_note TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE recurring_outreach_drafts ADD COLUMN gmail_message_id TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE recurring_outreach_drafts ADD COLUMN gmail_thread_id TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE recurring_outreach_drafts ADD COLUMN from_address TEXT NOT NULL DEFAULT ''",
    ]) {
      try {
        r.db.exec(ddl);
      } catch {
        // Column already exists on upgraded databases
      }
    }
  }

  private ceoOutreachRunning = new Set<Office>();

  setLauncher(
    launchProject: LaunchRecurringProject,
    isProjectActive?: (office: Office, projectId: string) => boolean,
  ): void {
    this.launchProject = launchProject;
    this.isProjectActive = isProjectActive;
  }

  setSupersedeHandler(
    fn: (o: Office, oldProjectId: string, newProjectId: string) => void,
  ): void {
    this.onSupersedeRun = fn;
  }

  private runInTx<T>(fn: () => T): T {
    if (!this.r.db.isTransaction) {
      return this.r.transaction(fn);
    }
    const savepoint = "recurring_ops_" + randomUUID().replace(/-/g, "");
    this.r.db.exec(`SAVEPOINT ${savepoint}`);
    try {
      const result = fn();
      this.r.db.exec(`RELEASE ${savepoint}`);
      return result;
    } catch (error) {
      this.r.db.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
      throw error;
    }
  }

  private lookupDepartment(o: Office, employeeId: string): string {
    try {
      const row = this.r.db
        .prepare("SELECT department FROM reporting WHERE office=? AND id=?")
        .get(o, employeeId) as { department?: string } | undefined;
      return typeof row?.department === "string" ? row.department.trim() : "";
    } catch {
      return "";
    }
  }

  private resolveAssignee(
    o: Office,
    rawAssignee: string,
  ): { id: string; name: string; department: string } {
    const roster = this.r.team.get(o).employees;
    const active = roster.filter((e) => e.active);
    if (active.length === 0) {
      throw new Error("No active employee is available in this office.");
    }

    const needle = rawAssignee.trim();
    const lower = needle.toLowerCase();

    // 1. Exact active employee ID
    const byId = active.find((e) => e.id === needle);
    if (byId) {
      return {
        id: byId.id,
        name: byId.name,
        department: this.lookupDepartment(o, byId.id),
      };
    }

    // Reject if caller explicitly referenced a retired employee ID
    if (roster.some((e) => !e.active && e.id === needle)) {
      throw new Error("Selected employee is no longer active.");
    }

    // 2. Exact case-insensitive active employee name
    const byName = active.find((e) => e.name.toLowerCase() === lower);
    if (byName) {
      return {
        id: byName.id,
        name: byName.name,
        department: this.lookupDepartment(o, byName.id),
      };
    }

    // 3. Match specialty, department, or role label (preferring active Researchers)
    const researchers = active.filter((e) => e.role === "Researcher");
    const nonManagers = active.filter((e) => e.role !== "Manager");
    const searchPool = researchers.length
      ? researchers
      : nonManagers.length
        ? nonManagers
        : active;

    const bySpecialtyOrDept = searchPool.find((e) => {
      const specialty = (e.specialty ?? "").trim().toLowerCase();
      const dept = this.lookupDepartment(o, e.id).toLowerCase();
      return (
        (specialty && (specialty === lower || specialty.includes(lower) || lower.includes(specialty))) ||
        (dept && (dept === lower || dept.includes(lower) || lower.includes(dept))) ||
        e.role.toLowerCase() === lower
      );
    });
    if (bySpecialtyOrDept) {
      return {
        id: bySpecialtyOrDept.id,
        name: bySpecialtyOrDept.name,
        department: this.lookupDepartment(o, bySpecialtyOrDept.id),
      };
    }

    // 4. Fallback to best active Researcher (or first active employee)
    const fallback = researchers[0] ?? nonManagers[0] ?? active[0];
    return {
      id: fallback.id,
      name: fallback.name,
      department: this.lookupDepartment(o, fallback.id),
    };
  }

  private countActive(o: Office): number {
    const row = this.r.db
      .prepare(
        "SELECT COUNT(*) AS n FROM recurring_operations WHERE office=? AND status='active'",
      )
      .get(o) as { n?: number } | undefined;
    return Number(row?.n ?? 0);
  }

  private suppressedDomains(o: Office): Set<string> {
    const domains = new Set<string>();
    try {
      const rows = this.r.db
        .prepare("SELECT domain FROM crm_suppression WHERE office=?")
        .all(o) as { domain?: string }[];
      for (const row of rows) {
        const domain = normalizeDomain(row.domain);
        if (domain) domains.add(domain);
      }
    } catch {
      // crm_suppression may not exist in isolated DBs
    }
    return domains;
  }

  private getRow(o: Office, id: string): OperationRow | undefined {
    return this.r.db
      .prepare("SELECT * FROM recurring_operations WHERE office=? AND id=?")
      .get(o, id) as OperationRow | undefined;
  }

  private toView(
    o: Office,
    row: OperationRow,
    employeeNames: Map<string, string>,
  ): RecurringOperationView {
    const runRows = this.r.db
      .prepare(
        `SELECT * FROM recurring_operation_runs
         WHERE office=? AND operation_id=?
         ORDER BY started_at DESC, rowid DESC
         LIMIT 12`,
      )
      .all(o, row.id) as RunRow[];

    const draftRows = this.r.db
      .prepare(
        `SELECT * FROM recurring_outreach_drafts
         WHERE office=? AND operation_id=?
           AND (status='draft' OR (status='dismissed' AND review_note LIKE 'CEO rejected:%'))
         ORDER BY created_at DESC, rowid DESC
         LIMIT 50`,
      )
      .all(o, row.id) as DraftRow[];

    const sentRows = this.r.db
      .prepare(
        `SELECT * FROM recurring_outreach_drafts
         WHERE office=? AND operation_id=? AND status='sent'
         ORDER BY COALESCE(sent_at, created_at) DESC, rowid DESC
         LIMIT 30`,
      )
      .all(o, row.id) as DraftRow[];

    const countRow = this.r.db
      .prepare(
        `SELECT
           SUM(CASE WHEN status='draft' THEN 1 ELSE 0 END) AS pending_count,
           SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) AS sent_count
         FROM recurring_outreach_drafts
         WHERE office=? AND operation_id=?`,
      )
      .get(o, row.id) as { pending_count?: number; sent_count?: number } | undefined;

    const liveDepartment = this.lookupDepartment(o, row.assignee);
    const createdByName =
      row.created_by.toLowerCase() === "owner"
        ? "Owner"
        : (employeeNames.get(row.created_by) ?? row.created_by);
    const now = Date.now();
    const dailySendCap = Math.max(
      1,
      Math.min(50, Number(row.daily_send_cap ?? 10) || 10),
    );
    const sentToday = this.sentInLast24h(o, now);
    const nextSendWindowAt =
      sentToday >= dailySendCap ? this.nextSendWindow(o, now) : null;

    const mapDraft = (draft: DraftRow): RecurringOutreachDraftView => ({
      id: String(draft.id),
      operationId: String(draft.operation_id),
      projectId: draft.project_id == null ? null : String(draft.project_id),
      company: String(draft.company),
      domain: String(draft.domain),
      to: String(draft.recipient),
      subject: String(draft.subject),
      body: String(draft.body),
      rationale: String(draft.rationale ?? ""),
      status: coerceDraftStatus(String(draft.status)),
      createdAt: Number(draft.created_at),
      sentAt: draft.sent_at == null ? null : Number(draft.sent_at),
      reviewedBy: String(draft.reviewed_by ?? ""),
      reviewNote: String(draft.review_note ?? ""),
      gmailMessageId: String(draft.gmail_message_id ?? ""),
      gmailThreadId: String(draft.gmail_thread_id ?? ""),
      fromAddress: String(draft.from_address ?? ""),
    });

    const pendingAndRejected = draftRows.map(mapDraft);
    const sentDrafts = sentRows.map(mapDraft);
    // Keep backwards compatibility for callers reading view.drafts for sent items
    // when fewer than 50 drafts exist, while always exposing full sentDrafts separately.
    const seenDraftIds = new Set(pendingAndRejected.map((d) => d.id));
    const combinedDrafts = [
      ...pendingAndRejected,
      ...sentDrafts.filter((d) => !seenDraftIds.has(d.id)),
    ];

    return {
      id: String(row.id),
      title: String(row.title),
      prompt: String(row.prompt),
      assignee: String(row.assignee),
      assigneeName: employeeNames.get(row.assignee) ?? String(row.assignee),
      department: liveDepartment || String(row.department || ""),
      createdBy: String(row.created_by),
      createdByName,
      intervalMinutes: coerceInterval(Number(row.interval_minutes)),
      kind: coerceKind(String(row.kind)),
      maxOutreach: Number(row.max_outreach ?? 0),
      autoSend: Boolean(row.auto_send),
      dailySendCap,
      sentToday,
      nextSendWindowAt,
      pendingDraftCount: Number(countRow?.pending_count ?? 0),
      totalSentCount: Number(countRow?.sent_count ?? 0),
      status: row.status === "paused" ? "paused" : "active",
      nextDue: Number(row.next_due),
      lastRunAt: Number(row.last_run_at ?? 0),
      lastProjectId: row.last_project_id == null ? null : String(row.last_project_id),
      lastStatus: coerceLastStatus(String(row.last_status)),
      lastSummary: String(row.last_summary ?? ""),
      runCount: Number(row.run_count ?? 0),
      consecutiveFailures: Number(row.consecutive_failures ?? 0),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      recentRuns: runRows.map((run) => ({
        id: String(run.id),
        operationId: String(run.operation_id),
        projectId: run.project_id == null ? null : String(run.project_id),
        startedAt: Number(run.started_at),
        finishedAt: run.finished_at == null ? null : Number(run.finished_at),
        status: coerceRunStatus(String(run.status)),
        leadsStaged: Number(run.leads_staged ?? 0),
        draftsStaged: Number(run.drafts_staged ?? 0),
        emailsSent: Number(run.emails_sent ?? 0),
        summary: String(run.summary ?? ""),
      })),
      drafts: combinedDrafts,
      sentDrafts,
    };
  }

  private employeeNameMap(o: Office): Map<string, string> {
    try {
      return new Map(
        this.r.team.get(o).employees.map((e) => [e.id, e.name]),
      );
    } catch {
      return new Map();
    }
  }

  create(
    o: Office,
    input: RecurringOperationInput,
    createdBy = "Owner",
    now = Date.now(),
  ): RecurringOperationView {
    const valid = validateInput(input);
    const resolved = this.resolveAssignee(o, valid.assignee);

    const id = this.runInTx(() => {
      if (this.countActive(o) >= MAX_ACTIVE_OPERATIONS_PER_OFFICE) {
        throw new Error(
          `Maximum of ${MAX_ACTIVE_OPERATIONS_PER_OFFICE} active recurring operations per office reached.`,
        );
      }
      const nextId = randomUUID();
      const nextDue = now + valid.intervalMinutes * 60_000;
      this.r.db
        .prepare(
          `INSERT INTO recurring_operations (
            id, office, title, prompt, assignee, created_by, department,
            interval_minutes, kind, max_outreach, auto_send, status,
            next_due, last_run_at, last_project_id, last_status, last_summary,
            run_count, consecutive_failures, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'active', ?, 0, NULL, 'idle', '', 0, 0, ?, ?)`,
        )
        .run(
          nextId,
          o,
          valid.title,
          valid.prompt,
          resolved.id,
          createdBy,
          resolved.department,
          valid.intervalMinutes,
          valid.kind,
          valid.maxOutreach,
          nextDue,
          now,
          now,
        );
      return nextId;
    });

    const row = this.getRow(o, id)!;
    return this.toView(o, row, this.employeeNameMap(o));
  }

  upsertFromCeo(
    o: Office,
    managerId: string,
    list: RecurringOperationInput[],
    now = Date.now(),
  ): RecurringOperationView[] {
    if (!Array.isArray(list) || list.length === 0) return [];

    const touchedIds = this.runInTx(() => {
      const existingRows = this.r.db
        .prepare("SELECT * FROM recurring_operations WHERE office=?")
        .all(o) as OperationRow[];

      const byNormalizedTitle = new Map<string, OperationRow>();
      for (const row of existingRows) {
        byNormalizedTitle.set(normalizeTitle(row.title), row);
      }

      let activeCount = existingRows.filter((r) => r.status === "active").length;
      const resultIds: string[] = [];

      for (const item of list) {
        const valid = validateInput(item);
        const resolved = this.resolveAssignee(o, valid.assignee);
        const key = normalizeTitle(valid.title);
        const existing = byNormalizedTitle.get(key);

        if (existing) {
          const activatingFromPaused = existing.status !== "active";
          if (
            activatingFromPaused &&
            activeCount >= MAX_ACTIVE_OPERATIONS_PER_OFFICE
          ) {
            continue;
          }
          const nextDue = activatingFromPaused
            ? now
            : Number(existing.next_due);
          this.r.db
            .prepare(
              `UPDATE recurring_operations
               SET title=?, prompt=?, assignee=?, department=?,
                   interval_minutes=?, kind=?, max_outreach=?,
                   status='active', consecutive_failures=0, next_due=?, updated_at=?
               WHERE office=? AND id=?`,
            )
            .run(
              valid.title,
              valid.prompt,
              resolved.id,
              resolved.department,
              valid.intervalMinutes,
              valid.kind,
              valid.maxOutreach,
              nextDue,
              now,
              o,
              existing.id,
            );
          if (activatingFromPaused) activeCount++;
          existing.title = valid.title;
          existing.prompt = valid.prompt;
          existing.assignee = resolved.id;
          existing.department = resolved.department;
          existing.interval_minutes = valid.intervalMinutes;
          existing.kind = valid.kind;
          existing.max_outreach = valid.maxOutreach;
          existing.status = "active";
          existing.next_due = nextDue;
          existing.updated_at = now;
          if (!resultIds.includes(existing.id)) resultIds.push(existing.id);
        } else {
          if (activeCount >= MAX_ACTIVE_OPERATIONS_PER_OFFICE) {
            continue;
          }
          const id = randomUUID();
          this.r.db
            .prepare(
              `INSERT INTO recurring_operations (
                id, office, title, prompt, assignee, created_by, department,
                interval_minutes, kind, max_outreach, auto_send, status,
                next_due, last_run_at, last_project_id, last_status, last_summary,
                run_count, consecutive_failures, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'active', ?, 0, NULL, 'idle', '', 0, 0, ?, ?)`,
            )
            .run(
              id,
              o,
              valid.title,
              valid.prompt,
              resolved.id,
              managerId,
              resolved.department,
              valid.intervalMinutes,
              valid.kind,
              valid.maxOutreach,
              now,
              now,
              now,
            );
          activeCount++;
          const createdRow: OperationRow = {
            id,
            office: o,
            title: valid.title,
            prompt: valid.prompt,
            assignee: resolved.id,
            created_by: managerId,
            department: resolved.department,
            interval_minutes: valid.intervalMinutes,
            kind: valid.kind,
            max_outreach: valid.maxOutreach,
            auto_send: 0,
            status: "active",
            next_due: now,
            last_run_at: 0,
            last_project_id: null,
            last_status: "idle",
            last_summary: "",
            run_count: 0,
            consecutive_failures: 0,
            created_at: now,
            updated_at: now,
          };
          byNormalizedTitle.set(key, createdRow);
          resultIds.push(id);
        }
      }
      return resultIds;
    });

    const names = this.employeeNameMap(o);
    return touchedIds
      .map((id) => this.getRow(o, id))
      .filter((row): row is OperationRow => Boolean(row))
      .map((row) => this.toView(o, row, names));
  }

  setStatus(
    o: Office,
    id: string,
    status: "active" | "paused",
    now = Date.now(),
  ): RecurringOperationView {
    if (status !== "active" && status !== "paused") {
      throw new Error("Status must be 'active' or 'paused'.");
    }

    this.runInTx(() => {
      const row = this.getRow(o, id);
      if (!row) {
        throw new Error("Recurring operation not found.");
      }
      if (status === "active") {
        if (
          row.status !== "active" &&
          this.countActive(o) >= MAX_ACTIVE_OPERATIONS_PER_OFFICE
        ) {
          throw new Error(
            `Maximum of ${MAX_ACTIVE_OPERATIONS_PER_OFFICE} active recurring operations per office reached.`,
          );
        }
        const nextDue = Math.max(Number(row.next_due), now + RESUME_MIN_LEAD_MS);
        this.r.db
          .prepare(
            `UPDATE recurring_operations
             SET status='active', paused_by='', consecutive_failures=0, next_due=?, updated_at=?
             WHERE office=? AND id=?`,
          )
          .run(nextDue, now, o, id);
      } else {
        this.r.db
          .prepare(
            `UPDATE recurring_operations
             SET status='paused', paused_by='owner', updated_at=?
             WHERE office=? AND id=?`,
          )
          .run(now, o, id);
      }
    });

    const updated = this.getRow(o, id)!;
    return this.toView(o, updated, this.employeeNameMap(o));
  }

  remove(o: Office, id: string): boolean {
    return this.runInTx(() => {
      this.r.db
        .prepare(
          "DELETE FROM recurring_outreach_drafts WHERE office=? AND operation_id=?",
        )
        .run(o, id);
      this.r.db
        .prepare(
          "DELETE FROM recurring_operation_runs WHERE office=? AND operation_id=?",
        )
        .run(o, id);
      const res = this.r.db
        .prepare("DELETE FROM recurring_operations WHERE office=? AND id=?")
        .run(o, id);
      return Number(res.changes ?? 0) > 0;
    });
  }

  dismissDraft(o: Office, draftId: string): boolean {
    const res = this.r.db
      .prepare(
        "UPDATE recurring_outreach_drafts SET status='dismissed' WHERE office=? AND id=?",
      )
      .run(o, draftId);
    return Number(res.changes ?? 0) > 0;
  }

  sentInLast24h(o: Office, now = Date.now()): number {
    const cutoff = now - 24 * 60 * 60 * 1000;
    const row = this.r.db
      .prepare(
        `SELECT COUNT(*) AS n FROM recurring_outreach_drafts
         WHERE office=? AND status='sent' AND COALESCE(sent_at, created_at) >= ?`,
      )
      .get(o, cutoff) as { n?: number } | undefined;
    return Number(row?.n ?? 0);
  }

  nextSendWindow(o: Office, now = Date.now()): number | null {
    const cutoff = now - 24 * 60 * 60 * 1000;
    const row = this.r.db
      .prepare(
        `SELECT MIN(COALESCE(sent_at, created_at)) AS oldest FROM recurring_outreach_drafts
         WHERE office=? AND status='sent' AND COALESCE(sent_at, created_at) >= ?`,
      )
      .get(o, cutoff) as { oldest?: number | null } | undefined;
    return row?.oldest ? Number(row.oldest) + 24 * 60 * 60 * 1000 : null;
  }

  private gmailSenderReady(o: Office): boolean {
    const sender = this.r.companyTools.google
      ?.view(o)
      .find((x) => x.service === "sender");
    return Boolean(
      sender &&
        !sender.error &&
        sender.manager &&
        (sender.account || sender.persistent),
    );
  }

  setAutoSend(
    o: Office,
    id: string,
    enabled: boolean,
    dailySendCap?: number,
    now = Date.now(),
  ): RecurringOperationView {
    const row = this.getRow(o, id);
    if (!row) throw new Error("Recurring operation not found.");
    if (enabled && !this.gmailSenderReady(o)) {
      throw new Error(
        "Connect Gmail sender in Tools before enabling autonomous CEO sending.",
      );
    }
    const cap =
      dailySendCap === undefined
        ? Math.max(1, Math.min(50, Number(row.daily_send_cap ?? 10) || 10))
        : Math.max(1, Math.min(50, Math.round(dailySendCap)));
    this.r.db
      .prepare(
        `UPDATE recurring_operations
         SET auto_send=?, daily_send_cap=?, updated_at=?
         WHERE office=? AND id=?`,
      )
      .run(enabled ? 1 : 0, cap, now, o, id);
    return this.toView(o, this.getRow(o, id)!, this.employeeNameMap(o));
  }

  hasPendingAutonomousOutreach(o: Office, now = Date.now()): boolean {
    if (this.r.holds.state(o).held || !this.gmailSenderReady(o)) return false;
    const ops = this.r.db
      .prepare(
        `SELECT id, daily_send_cap FROM recurring_operations
         WHERE office=? AND auto_send=1`,
      )
      .all(o) as { id: string; daily_send_cap?: number | null }[];
    if (!ops.length) return false;
    const sentToday = this.sentInLast24h(o, now);
    const maxCap = Math.max(
      ...ops.map((x) =>
        Math.max(1, Math.min(50, Number(x.daily_send_cap ?? 10) || 10)),
      ),
    );
    if (sentToday >= maxCap) return false;
    const pending = this.r.db
      .prepare(
        `SELECT 1 FROM recurring_outreach_drafts d
         JOIN recurring_operations op ON op.id = d.operation_id AND op.office = d.office
         WHERE d.office=? AND d.status='draft' AND op.auto_send=1
         LIMIT 1`,
      )
      .get(o);
    return Boolean(pending);
  }

  private evaluateDraftForCeo(
    draft: DraftRow,
    suppressed: Set<string>,
    alreadySentDomains: Set<string>,
  ): { ok: true } | { ok: false; reason: string } {
    const domain = normalizeDomain(draft.domain);
    if (!domain) return { ok: false, reason: "Missing or invalid company domain." };
    if (suppressed.has(domain))
      return { ok: false, reason: "Domain is suppressed in Local CRM." };
    if (alreadySentDomains.has(domain))
      return { ok: false, reason: "Already contacted this domain." };
    const to = String(draft.recipient ?? "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to))
      return { ok: false, reason: "Invalid recipient email address." };
    const [localPart, emailHostRaw] = to.toLowerCase().split("@");
    const emailHost = normalizeDomain(emailHostRaw);
    if (
      /^(?:no-?reply|donotreply|do-not-reply|mailer-daemon|postmaster|bounce|unsubscribe|test|example)$/i.test(
        localPart,
      ) ||
      emailHost === "example.com" ||
      emailHost === "example.org"
    ) {
      return { ok: false, reason: "Unusable or placeholder recipient address." };
    }
    if (
      emailHost &&
      !GENERIC_WEBMAIL_DOMAINS.has(emailHost) &&
      emailHost !== domain &&
      !emailHost.endsWith("." + domain) &&
      !domain.endsWith("." + emailHost)
    ) {
      return {
        ok: false,
        reason: `Recipient domain (${emailHost}) does not match prospect domain (${domain}).`,
      };
    }
    const subject = String(draft.subject ?? "").trim();
    const body = String(draft.body ?? "").trim();
    if (subject.length < 5 || body.length < 60) {
      return { ok: false, reason: "Draft copy is too short or incomplete." };
    }
    if (
      /\[(?:Company|Name|Your Name|Insert|TODO|Client)\]|{{\s*\w+\s*}}|<insert/i.test(
        subject + "\n" + body,
      )
    ) {
      return {
        ok: false,
        reason: "Draft contains unreplaced template placeholders.",
      };
    }
    try {
      screenNote([draft.company, to, subject, body, draft.rationale].join("\n"));
    } catch {
      return { ok: false, reason: "Draft failed safety screening." };
    }
    return { ok: true };
  }

  async processCeoAutonomousOutreach(
    o: Office,
    operationId?: string,
    now = Date.now(),
  ): Promise<{
    reviewed: number;
    sent: number;
    rejected: number;
    skippedCap: number;
    errors: string[];
  }> {
    if (this.r.holds.state(o).held) {
      return {
        reviewed: 0,
        sent: 0,
        rejected: 0,
        skippedCap: 0,
        errors: ["Office is paused by owner."],
      };
    }
    if (!this.gmailSenderReady(o)) {
      return {
        reviewed: 0,
        sent: 0,
        rejected: 0,
        skippedCap: 0,
        errors: ["Gmail sender is not connected."],
      };
    }
    if (this.ceoOutreachRunning.has(o)) {
      return { reviewed: 0, sent: 0, rejected: 0, skippedCap: 0, errors: [] };
    }
    this.ceoOutreachRunning.add(o);
    const ceoName =
      this.r.team.get(o).employees.find((e) => e.role === "Manager" && e.active)
        ?.name ?? "CEO";
    let reviewed = 0;
    let sent = 0;
    let rejected = 0;
    let skippedCap = 0;
    const errors: string[] = [];
    try {
      const ops = (
        operationId
          ? this.r.db
              .prepare(
                "SELECT * FROM recurring_operations WHERE office=? AND id=? AND auto_send=1",
              )
              .all(o, operationId)
          : this.r.db
              .prepare(
                "SELECT * FROM recurring_operations WHERE office=? AND auto_send=1 ORDER BY updated_at DESC",
              )
              .all(o)
      ) as OperationRow[];
      if (!ops.length) {
        return { reviewed: 0, sent: 0, rejected: 0, skippedCap: 0, errors: [] };
      }

      const suppressed = this.suppressedDomains(o);
      const sentRows = this.r.db
        .prepare(
          "SELECT LOWER(domain) AS domain FROM recurring_outreach_drafts WHERE office=? AND status='sent'",
        )
        .all(o) as { domain?: string }[];
      const alreadySentDomains = new Set<string>(
        sentRows.map((r) => normalizeDomain(r.domain)).filter(Boolean),
      );

      let sentToday = this.sentInLast24h(o, now);
      for (const op of ops) {
        const cap = Math.max(
          1,
          Math.min(50, Number(op.daily_send_cap ?? 10) || 10),
        );
        const batchTarget = Math.max(
          2,
          Math.min(5, Number(op.max_outreach ?? 2) || 2),
        );
        const pending = this.r.db
          .prepare(
            `SELECT * FROM recurring_outreach_drafts
             WHERE office=? AND operation_id=? AND status='draft'
             ORDER BY created_at DESC, rowid DESC
             LIMIT 25`,
          )
          .all(o, op.id) as DraftRow[];

        let opSent = 0;
        let opRejected = 0;
        for (const draft of pending) {
          if (sentToday >= cap || opSent >= batchTarget) {
            skippedCap++;
            break;
          }
          reviewed++;
          const verdict = this.evaluateDraftForCeo(
            draft,
            suppressed,
            alreadySentDomains,
          );
          if (!verdict.ok) {
            this.r.db
              .prepare(
                `UPDATE recurring_outreach_drafts
                 SET status='dismissed', reviewed_by=?, review_note=?
                 WHERE office=? AND id=? AND status='draft'`,
              )
              .run(ceoName, `CEO rejected: ${verdict.reason}`, o, draft.id);
            rejected++;
            opRejected++;
            continue;
          }
          try {
            await this.sendDraft(o, draft.id, {
              by: ceoName,
              note: "CEO approved & sent via Gmail",
            });
            const dom = normalizeDomain(draft.domain);
            if (dom) alreadySentDomains.add(dom);
            sent++;
            opSent++;
            sentToday++;
          } catch (err) {
            errors.push(
              `${draft.company}: ${err instanceof Error ? err.message : String(err)}`,
            );
            break;
          }
        }

        if (opSent > 0 || opRejected > 0) {
          const parts: string[] = [];
          if (opSent > 0)
            parts.push(
              `${ceoName} approved & sent ${opSent} ${opSent === 1 ? "email" : "emails"}`,
            );
          if (opRejected > 0) parts.push(`${opRejected} rejected`);
          parts.push(`${sentToday}/${cap} sent today`);
          this.r.db
            .prepare(
              `UPDATE recurring_operations
               SET last_summary=?, updated_at=?
               WHERE office=? AND id=?`,
            )
            .run(parts.join(" · "), Date.now(), o, op.id);
        }
      }
      return { reviewed, sent, rejected, skippedCap, errors };
    } finally {
      this.ceoOutreachRunning.delete(o);
    }
  }

  async sendDraft(
    o: Office,
    draftId: string,
    reviewer?: { by: string; note: string },
  ): Promise<{
    draftId: string;
    messageId: string;
    threadId: string;
    from: string;
    to: string;
  }> {
    if (this.r.holds.state(o).held) {
      throw new Error("Office is paused by owner.");
    }
    const draft = this.r.db
      .prepare(
        "SELECT * FROM recurring_outreach_drafts WHERE office=? AND id=?",
      )
      .get(o, draftId) as DraftRow | undefined;
    if (!draft) {
      throw new Error("Outreach draft not found.");
    }
    if (draft.status !== "draft") {
      throw new Error(
        draft.status === "sent"
          ? "This outreach draft has already been sent."
          : "This outreach draft has been dismissed and cannot be sent.",
      );
    }
    const domain = normalizeDomain(draft.domain);
    if (domain && this.suppressedDomains(o).has(domain)) {
      throw new Error(
        "This domain is suppressed in Local CRM and cannot be contacted.",
      );
    }
    const sender = this.r.companyTools.google
      ?.view(o)
      .find((x) => x.service === "sender");
    if (
      !sender ||
      sender.error ||
      !sender.manager ||
      (!sender.account && !sender.persistent)
    ) {
      throw new Error(
        "Connect Gmail sender in Tools before dispatching outreach drafts.",
      );
    }
    const fromAlias = this.r.companyTools.senderAlias(o);
    const sent = await this.r.companyTools.google!.sendOutreachDraft(
      o,
      sender.manager,
      {
        to: draft.recipient,
        subject: draft.subject,
        body: draft.body,
        ...(fromAlias ? { fromAlias } : {}),
      },
    );
    const now = Date.now();
    this.runInTx(() => {
      const updated = this.r.db
        .prepare(
          `UPDATE recurring_outreach_drafts
           SET status='sent', sent_at=?, reviewed_by=?, review_note=?,
               gmail_message_id=?, gmail_thread_id=?, from_address=?
           WHERE office=? AND id=? AND status='draft'`,
        )
        .run(
          now,
          reviewer?.by ?? "Owner",
          reviewer?.note ?? "Owner approved & sent via Gmail",
          sent.id,
          sent.threadId,
          sent.from,
          o,
          draftId,
        );
      if (Number(updated.changes ?? 0) > 0) {
        let targetRunId: string | undefined;
        if (draft.project_id) {
          const byProject = this.r.db
            .prepare(
              `SELECT id FROM recurring_operation_runs
               WHERE office=? AND operation_id=? AND project_id=?
               ORDER BY started_at DESC, rowid DESC
               LIMIT 1`,
            )
            .get(o, draft.operation_id, draft.project_id) as
            | { id?: string }
            | undefined;
          targetRunId = byProject?.id ? String(byProject.id) : undefined;
        }
        if (!targetRunId) {
          const latest = this.r.db
            .prepare(
              `SELECT id FROM recurring_operation_runs
               WHERE office=? AND operation_id=?
               ORDER BY started_at DESC, rowid DESC
               LIMIT 1`,
            )
            .get(o, draft.operation_id) as { id?: string } | undefined;
          targetRunId = latest?.id ? String(latest.id) : undefined;
        }
        if (targetRunId) {
          this.r.db
            .prepare(
              "UPDATE recurring_operation_runs SET emails_sent = emails_sent + 1 WHERE id=?",
            )
            .run(targetRunId);
        }
        this.r.db
          .prepare(
            "UPDATE recurring_operations SET updated_at=? WHERE office=? AND id=?",
          )
          .run(now, o, draft.operation_id);
      }
    });
    if (domain) {
      try {
        this.r.companyTools.promoteLeadStage(
          o,
          domain,
          "Contacted",
          "Follow up in 3 days if no reply (sent via Gmail)",
          ["Research", "Qualified"],
        );
      } catch {
        // Never fail the send receipt if CRM stage promotion is skipped
      }
    }
    return {
      draftId,
      messageId: sent.id,
      threadId: sent.threadId,
      from: sent.from,
      to: draft.recipient,
    };
  }

  buildRunGoal(
    o: Office,
    op: {
      id: string;
      title: string;
      prompt: string;
      kind: RecurringKind;
      maxOutreach: number;
      intervalMinutes: RecurringInterval;
    },
  ): string {
    const crmDomains: string[] = [];
    try {
      const crm = this.r.companyTools.view(o, false);
      for (const lead of crm.leads ?? []) {
        const d = normalizeDomain(lead.domain);
        if (d) crmDomains.push(d);
      }
    } catch {
      // Ignore if companyTools view is unavailable
    }

    const suppressed = [...this.suppressedDomains(o)].sort();

    const draftedDomains: string[] = [];
    try {
      const rows = this.r.db
        .prepare(
          `SELECT DISTINCT domain FROM recurring_outreach_drafts
           WHERE office=? AND operation_id=? AND status!='dismissed'
           ORDER BY domain ASC`,
        )
        .all(o, op.id) as { domain?: string }[];
      for (const row of rows) {
        const d = normalizeDomain(row.domain);
        if (d) draftedDomains.push(d);
      }
    } catch {
      // Ignore draft lookup issues
    }

    const uniqueExisting = [...new Set([...crmDomains, ...draftedDomains])].sort();

    const lines: string[] = [
      `Recurring Operation: ${op.title} (Every ${op.intervalMinutes} min)`,
      op.prompt,
      uniqueExisting.length > 0
        ? `Already staged/drafted domains (NEVER repeat): ${uniqueExisting.slice(0, 120).join(", ")}`
        : "Already staged/drafted domains: none yet",
      suppressed.length > 0
        ? `Suppressed domains (NEVER contact): ${suppressed.slice(0, 120).join(", ")}`
        : "Suppressed domains: none",
    ];

    if (op.kind === "lead_outreach" || op.maxOutreach > 0) {
      lines.push(
        "Use ONLY built-in web search and return plain Markdown plus the fenced JSON block — do NOT run shell commands, terminal tools, or local file reads.",
        "Target REAL prospective customers who would BUY our services (not competing agencies offering the exact same services). The host already checked Local CRM above and will AUTOMATICALLY stage every lead in your fenced JSON `leads` array into Local CRM and every email in `outreachDrafts` for owner approval once your manager approves this report — do NOT claim CRM lookup or staging is unavailable.",
        "Published business contact emails cited from the company's public website (such as info@, hello@, contact@, or a named contact) are valid for owner-reviewed outreach drafts.",
        `End your Markdown report (naming each prospect domain and cited public URL in prose) with a fenced \`\`\`json block:`,
        "```json",
        '{"leads":[{"company":"...","domain":"example.com","stage":"Qualified","serviceFit":"...","next":"..."}],"outreachDrafts":[{"company":"...","domain":"example.com","to":"contact@example.com","subject":"...","body":"...","rationale":"..."}]}',
        "```",
        op.maxOutreach >= 2
          ? `Find ${op.maxOutreach} distinct real prospective customer businesses and produce ${op.maxOutreach} personalized outreach drafts for net-new, non-suppressed customer domains. Keep the Markdown summary concise (2 short bullets per prospect) and each email body focused (3-4 sentences) so the full response stays compact. A plausible publicly-observable service-fit hypothesis (e.g., website UX/speed, mobile app, SEO/AEO/GEO, or custom workflow opportunity) is sufficient for cold outreach — buying intent does not need to be publicly announced. Clearly note if a contact address is a published role inbox. NEVER claim an email was sent externally — the host stages drafts safely for owner approval.`
          : `Produce up to ${op.maxOutreach} personalized outreach drafts for net-new, non-suppressed customer domains. Keep the Markdown summary concise and each email body focused (3-4 sentences) so the full response stays compact. Clearly note if a contact address is a published role inbox. NEVER claim an email was sent externally — the host stages drafts safely for owner approval.`,
      );
    }

    return lines.join("\n");
  }

  private buildRunSuccess(op: {
    title: string;
    kind: RecurringKind;
    maxOutreach: number;
  }): string {
    if (op.kind === "lead_outreach" || op.maxOutreach > 0) {
      return `Deliver a grounded Markdown report covering net-new, non-suppressed domains plus a valid fenced JSON block with leads and up to ${op.maxOutreach} outreachDrafts staged for owner approval.`;
    }
    return `Deliver a concise, actionable report completing the recurring '${op.title}' brief.`;
  }

  private launchOperation(
    row: OperationRow,
    now: number,
  ): RecurringLaunchResult {
    const o = row.office as Office;

    if (this.r.holds.state(o).held) {
      return {
        launched: false,
        projectId: null,
        reason: "Office is paused by owner.",
      };
    }

    const assignee = this.r.team
      .get(o)
      .employees.find((e) => e.id === row.assignee && e.active);
    if (!assignee) {
      return {
        launched: false,
        projectId: null,
        reason: "Assigned employee is no longer active.",
      };
    }

    if (this.r.holds.employee(o, row.assignee).held) {
      return {
        launched: false,
        projectId: null,
        reason: "Assigned employee is paused.",
      };
    }

    // Overlap prevention + stale-running cleanup
    if (row.last_status === "running" && row.last_project_id) {
      const stillActive = Boolean(
        this.isProjectActive?.(o, row.last_project_id),
      );
      if (stillActive) {
        return {
          launched: false,
          projectId: row.last_project_id,
          reason: "Previous run is still in progress.",
        };
      }
      this.r.db
        .prepare(
          `UPDATE recurring_operation_runs
           SET status='skipped', finished_at=?,
               summary=CASE WHEN summary='' THEN 'Previous run ended without completion.' ELSE summary END
           WHERE office=? AND operation_id=? AND project_id=? AND status='running'`,
        )
        .run(now, o, row.id, row.last_project_id);
    }

    if (!this.launchProject) {
      return {
        launched: false,
        projectId: null,
        reason: "Recurring project launcher is not configured.",
      };
    }

    const intervalMinutes = coerceInterval(Number(row.interval_minutes));
    const kind = coerceKind(String(row.kind));
    const maxOutreach = Number(row.max_outreach ?? 0);

    const opSpec = {
      id: row.id,
      title: row.title,
      assignee: row.assignee,
      createdBy: String(row.created_by),
      kind,
      maxOutreach,
      intervalMinutes,
    };

    const goal = this.buildRunGoal(o, {
      ...opSpec,
      prompt: row.prompt,
    });
    const success = this.buildRunSuccess(opSpec);

    const projectId = this.launchProject({
      office: o,
      operation: opSpec,
      goal,
      success,
    });

    if (!projectId) {
      return {
        launched: false,
        projectId: null,
        reason: "Unable to launch recurring project right now.",
      };
    }

    // Single catch-up schedule: always advance from `now` to avoid burst catch-ups after restart
    const nextDue = now + intervalMinutes * 60_000;
    const runId = randomUUID();
    let baselineDomainsJson: string | null = null;
    try {
      const preDomains = [
        ...new Set(
          this.r.companyTools
            .view(o, false)
            .leads.map((l) => l.domain.toLowerCase()),
        ),
      ];
      baselineDomainsJson = JSON.stringify(preDomains);
    } catch {
      baselineDomainsJson = null;
    }

    this.runInTx(() => {
      this.r.db
        .prepare(
          `INSERT INTO recurring_operation_runs (
            id, operation_id, office, project_id, started_at, finished_at,
            status, leads_staged, drafts_staged, emails_sent, summary, baseline_domains
          ) VALUES (?, ?, ?, ?, ?, NULL, 'running', 0, 0, 0, '', ?)`,
        )
        .run(runId, row.id, o, projectId, now, baselineDomainsJson);

      this.r.db
        .prepare(
          `UPDATE recurring_operations
           SET next_due=?, last_run_at=?, last_project_id=?, last_status='running',
               run_count=run_count + 1, updated_at=?
           WHERE office=? AND id=?`,
        )
        .run(nextDue, now, projectId, now, o, row.id);
    });

    return { launched: true, projectId };
  }

  runNow(o: Office, id: string, now = Date.now()): RecurringLaunchResult {
    const row = this.getRow(o, id);
    if (!row) {
      throw new Error("Recurring operation not found.");
    }
    return this.launchOperation(row, now);
  }

  recoverAutoPaused(o: Office, now = Date.now()): number {
    if (this.r.holds.state(o).held) return 0;
    const cutoff = now - AUTO_PAUSE_COOLDOWN_MS;
    const rows = this.r.db
      .prepare(
        `SELECT id, next_due FROM recurring_operations
         WHERE office=? AND status='paused' AND paused_by='system' AND updated_at <= ?`,
      )
      .all(o, cutoff) as { id: string; next_due: number }[];
    if (!rows.length) return 0;
    let resumed = 0;
    this.runInTx(() => {
      for (const row of rows) {
        if (this.countActive(o) >= MAX_ACTIVE_OPERATIONS_PER_OFFICE) break;
        const nextDue = Math.max(Number(row.next_due), now + RESUME_MIN_LEAD_MS);
        this.r.db
          .prepare(
            `UPDATE recurring_operations
             SET status='active', paused_by='', consecutive_failures=0,
                 next_due=?, last_summary=?, updated_at=?
             WHERE office=? AND id=? AND status='paused' AND paused_by='system'`,
          )
          .run(
            nextDue,
            "Auto-resumed after cooldown following earlier interruptions.",
            now,
            o,
            row.id,
          );
        resumed++;
      }
    });
    return resumed;
  }

  tick(now = Date.now()): Office[] {
    const pausedOffices = this.r.db
      .prepare(
        `SELECT DISTINCT office FROM recurring_operations
         WHERE status='paused' AND paused_by='system' AND updated_at <= ?`,
      )
      .all(now - AUTO_PAUSE_COOLDOWN_MS) as { office: string }[];
    for (const row of pausedOffices) {
      this.recoverAutoPaused(row.office as Office, now);
    }

    const dueRows = this.r.db
      .prepare(
        `SELECT * FROM recurring_operations
         WHERE status='active' AND next_due <= ?
         ORDER BY next_due ASC`,
      )
      .all(now) as OperationRow[];

    const launchedOffices = new Set<Office>();
    for (const row of dueRows) {
      const res = this.launchOperation(row, now);
      if (res.launched) {
        launchedOffices.add(row.office as Office);
      }
    }
    return [...launchedOffices];
  }

  onProjectComplete(
    o: Office,
    projectId: string,
    deliverableText: string,
    ok: boolean,
    errorSummary?: string,
    now = Date.now(),
  ): void {
    const run = this.r.db
      .prepare(
        `SELECT * FROM recurring_operation_runs
         WHERE office=? AND project_id=?
         ORDER BY started_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(o, projectId) as RunRow | undefined;

    if (!run || run.status !== "running") return;

    const op = this.getRow(o, run.operation_id);
    if (!op) return;

    if (!ok) {
      const runSummary = (
        errorSummary?.trim() || "Run did not complete."
      ).slice(0, 240);
      const consecutiveFailures = Number(op.consecutive_failures ?? 0) + 1;
      const autoPaused = consecutiveFailures >= MAX_CONSECUTIVE_FAILURES;
      const opSummary = autoPaused
        ? "Paused automatically after 3 consecutive failures. Review and resume when ready."
        : runSummary;

      this.runInTx(() => {
        this.r.db
          .prepare(
            `UPDATE recurring_operation_runs
             SET status='error', finished_at=?, summary=?
             WHERE id=?`,
          )
          .run(now, runSummary, run.id);

        this.r.db
          .prepare(
            `UPDATE recurring_operations
             SET last_status='error', last_summary=?, consecutive_failures=?,
                 status=?, paused_by=?, updated_at=?
             WHERE office=? AND id=?`,
          )
          .run(
            opSummary,
            consecutiveFailures,
            autoPaused ? "paused" : op.status,
            autoPaused ? "system" : String(op.paused_by ?? ""),
            now,
            o,
            op.id,
          );
      });
      return;
    }

    const payload = extractStructuredPayload(deliverableText);
    const suppressed = this.suppressedDomains(o);
    let leadsStaged = 0;

    // 1. Stage grounded leads into Local CRM via companyTools
    if (payload.leads.length > 0) {
      const activeManagers = this.r.team
        .get(o)
        .employees.filter((e) => e.active && e.role === "Manager");
      const currentCrm = this.r.companyTools.view(o, false);
      const preferredManager =
        activeManagers.find((m) => m.id === currentCrm.manager) ??
        activeManagers[0];

      if (preferredManager) {
        try {
          this.r.companyTools.grantLocalCrm(o, preferredManager.id, true);
        } catch {
          // Ignore grant errors (e.g. hold)
        }

        const beforeDomains = new Set(
          this.r.companyTools
            .view(o, false)
            .leads.map((l) => l.domain.toLowerCase()),
        );
        let compareDomains = beforeDomains;
        if (typeof run.baseline_domains === "string") {
          try {
            const parsed = JSON.parse(run.baseline_domains);
            if (Array.isArray(parsed)) {
              compareDomains = new Set(
                parsed
                  .filter((item): item is string => typeof item === "string")
                  .map((d) => d.toLowerCase()),
              );
            }
          } catch {
            // Fall back to beforeDomains if baseline_domains is unreadable
          }
        }
        const seenLeadDomains = new Set<string>();
        const sourceLabel = sanitizePhrase(`Recurring: ${op.title}`, 120);

        for (const rawLead of payload.leads.slice(0, 12)) {
          const domain = normalizeDomain(rawLead.domain);
          if (!domain || suppressed.has(domain) || seenLeadDomains.has(domain)) {
            continue;
          }
          seenLeadDomains.add(domain);

          const rawStage =
            typeof rawLead.stage === "string"
              ? STAGE_LOOKUP.get(rawLead.stage.trim().toLowerCase())
              : undefined;
          const stage: LeadStage = rawStage ?? "Research";

          const company = sanitizePhrase(rawLead.company, 220);
          const serviceFit = sanitizePhrase(rawLead.serviceFit, 220);
          const next =
            sanitizePhrase(rawLead.next, 220) ??
            "Review lead fit and staged outreach draft";

          const leadPayload = {
            domain,
            ...(company ? { company } : {}),
            stage,
            ...(serviceFit ? { serviceFit } : {}),
            ...(sourceLabel ? { source: sourceLabel } : {}),
            next,
          };

          try {
            const access = this.r.companyTools.available(o, preferredManager.id);
            if (!access) break;
            this.r.companyTools.apply(
              o,
              preferredManager.id,
              access.version,
              "",
              { createCrm: true, leads: [leadPayload] },
              [],
              projectId,
              deliverableText,
            );
          } catch {
            // Skip invalid individual lead cleanly without blocking other leads
          }
        }

        const afterDomains = new Set(
          this.r.companyTools
            .view(o, false)
            .leads.map((l) => l.domain.toLowerCase()),
        );
        for (const domain of seenLeadDomains) {
          if (afterDomains.has(domain) && !compareDomains.has(domain)) {
            leadsStaged++;
          }
        }
      }
    }

    // 2. Stage up to max_outreach outreach drafts safely for owner approval
    const maxOutreach = Math.max(0, Number(op.max_outreach ?? 0));
    let draftsStaged = 0;
    const emailsSent = 0;

    this.runInTx(() => {
      if (maxOutreach > 0 && payload.outreachDrafts.length > 0) {
        const existingDraftRows = this.r.db
          .prepare(
            `SELECT LOWER(domain) AS domain FROM recurring_outreach_drafts
             WHERE office=? AND operation_id=? AND status!='dismissed'`,
          )
          .all(o, op.id) as { domain?: string }[];

        const seenDraftDomains = new Set<string>(
          existingDraftRows
            .map((r) => normalizeDomain(r.domain))
            .filter(Boolean),
        );

        const insertDraft = this.r.db.prepare(
          `INSERT INTO recurring_outreach_drafts (
            id, operation_id, office, project_id, company, domain,
            recipient, subject, body, rationale, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`,
        );

        for (const rawDraft of payload.outreachDrafts) {
          if (draftsStaged >= maxOutreach) break;

          const domain = inferDraftDomain(rawDraft, payload.leads);
          if (
            !domain ||
            suppressed.has(domain) ||
            seenDraftDomains.has(domain)
          ) {
            continue;
          }

          const to = sanitizeDraftText(
            rawDraft.to ?? rawDraft.recipient,
            180,
          );
          const subject = sanitizeDraftText(rawDraft.subject, 180);
          const body = sanitizeDraftText(rawDraft.body, 4000);
          const company =
            sanitizeDraftText(rawDraft.company, 140) || domain;
          const rationale = sanitizeDraftText(rawDraft.rationale, 500);

          if (!to || !subject || !body) continue;

          try {
            screenNote([company, to, subject, body, rationale].join("\n"));
          } catch {
            continue;
          }

          insertDraft.run(
            randomUUID(),
            op.id,
            o,
            projectId,
            company,
            domain,
            to,
            subject,
            body,
            rationale,
            now,
          );
          seenDraftDomains.add(domain);
          draftsStaged++;
        }
      }

      const kind = coerceKind(String(op.kind));
      let summary: string;
      if (
        kind === "lead_outreach" ||
        maxOutreach > 0 ||
        leadsStaged > 0 ||
        draftsStaged > 0
      ) {
        const parts: string[] = [];
        if (leadsStaged > 0) {
          parts.push(
            `Staged ${leadsStaged} ${leadsStaged === 1 ? "lead" : "leads"} in Local CRM`,
          );
        }
        if (draftsStaged > 0) {
          parts.push(
            `${draftsStaged} outreach ${draftsStaged === 1 ? "draft" : "drafts"} ready for approval`,
          );
        }
        summary =
          parts.length > 0
            ? parts.join(" · ")
            : "Completed outreach research run (no new leads or drafts staged)";
      } else {
        summary = "Completed research run";
      }

      this.r.db
        .prepare(
          `UPDATE recurring_operation_runs
           SET status='ok', finished_at=?, leads_staged=?, drafts_staged=?,
               emails_sent=?, summary=?
           WHERE id=?`,
        )
        .run(now, leadsStaged, draftsStaged, emailsSent, summary, run.id);

      this.r.db
        .prepare(
          `UPDATE recurring_operations
           SET last_status='ok', last_summary=?, consecutive_failures=0, updated_at=?
           WHERE office=? AND id=?`,
        )
        .run(summary, now, o, op.id);
    });

    if (this.onSupersedeRun) {
      const priorFailed = this.r.db
        .prepare(
          `SELECT DISTINCT project_id FROM recurring_operation_runs
           WHERE office=? AND operation_id=? AND status='error'
             AND project_id IS NOT NULL AND project_id != ?`,
        )
        .all(o, op.id, projectId) as { project_id?: string | null }[];
      for (const row of priorFailed) {
        const oldProjectId = row.project_id ? String(row.project_id) : "";
        if (!oldProjectId) continue;
        try {
          this.onSupersedeRun(o, oldProjectId, projectId);
        } catch {
          // Superseding older failed runs must never break completion.
        }
      }
    }
    if (op.auto_send && draftsStaged > 0) {
      queueMicrotask(() => {
        void this.processCeoAutonomousOutreach(o, op.id).catch(() => {});
      });
    }
  }

  view(o: Office): RecurringOperationView[] {
    const rows = this.r.db
      .prepare(
        `SELECT * FROM recurring_operations
         WHERE office=?
         ORDER BY created_at DESC, rowid DESC`,
      )
      .all(o) as OperationRow[];

    const names = this.employeeNameMap(o);
    return rows.map((row) => this.toView(o, row, names));
  }

  contextLines(o: Office): string[] {
    return this.view(o).map((op) => {
      const last = op.lastSummary ? ` · last: ${op.lastSummary}` : "";
      const recentOk = op.recentRuns
        .filter((r) => r.status === "ok")
        .slice(0, 2)
        .map(
          (r) =>
            `${new Date(r.finishedAt ?? r.startedAt).toISOString().slice(0, 16)}Z (${r.leadsStaged} leads, ${r.draftsStaged} drafts)`,
        );
      const recentDrafts = op.drafts
        .slice(0, 4)
        .map(
          (d) =>
            `${d.company} (${d.domain} · ${d.to} · ${d.status === "draft" ? "ready for owner approval" : d.status})`,
        );
      const parts = [
        `- ${op.title} (${op.status} · every ${op.intervalMinutes} min · owner: ${op.assigneeName} · runs: ${op.runCount}${last})`,
      ];
      if (recentOk.length > 0) {
        parts.push(`  Recent completed cycles: ${recentOk.join("; ")}`);
      }
      if (recentDrafts.length > 0) {
        parts.push(`  Latest staged drafts: ${recentDrafts.join("; ")}`);
      }
      return parts.join("\n");
    });
  }
}
