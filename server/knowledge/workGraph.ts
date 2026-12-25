import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { isAbsolute, posix } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Office } from "../../src/contracts.ts";
import type { CompanyArtifacts } from "../projects/artifacts.ts";
import type {
  ArtifactCheckResult,
  ArtifactVerifications,
  VerificationReport,
} from "../projects/artifactVerifier.ts";
import type { Project } from "../projects/projects.ts";
import {
  detectGraphifyPython,
  extractCodeStructureSync,
  resolveLocalImport,
} from "./graphifyAdapter.ts";

export type GraphNodeKind =
  | "goal"
  | "task"
  | "department"
  | "artifact"
  | "defect"
  | "memory"
  | "crm_lead";

export type GraphArtifactSummary = {
  path: string;
  kind: string;
  department: string;
  status: "verified" | "failed" | "unverified";
  symbols: string[];
  imports: string[];
  summary: string;
};

export type GraphDefectSummary = {
  id: string;
  path?: string;
  message: string;
  taskId: string;
};

export type GraphMemoryRelation = {
  tasks: { id: string; label: string }[];
  artifacts: { path: string; status: string; symbols: string[] }[];
  defects: { id: string; message: string; status: string }[];
  relatedNotes: { id: string; label: string }[];
};

export type WorkGraphContext = {
  engine: "graphify" | "static";
  isTechnical: boolean;
  focusArtifactPaths: string[];
  prunedArtifactPaths: string[];
  savedCharsEstimate: number;
  artifactMap: GraphArtifactSummary[];
  openDefects: GraphDefectSummary[];
  relatedMemories: { id: string; title: string; via: string }[];
  crmLeads: { company: string; domain: string; stage: string }[];
};

type ArtifactInput = {
  path: string;
  kind: string;
  department: string;
  summary: string;
  content: string;
};

type NodeRow = {
  id: string;
  kind: string;
  label: string;
  department: string;
  status: string;
  summary: string;
  meta_json: string;
  updated_at: number;
};

const TECHNICAL_DEPT_RE =
  /(engineering|software|delivery|quality|qa|product|design|tech|dev|mobile|web|platform|architecture|security|data|it)/i;

const CODE_FILE_MENTION_RE =
  /(?:^|[\s`'"(\[])[A-Za-z0-9_./-]+\.(?:js|mjs|cjs|ts|tsx|jsx|html|htm|css|scss|py|swift|kt|dart|go|rs|json|sql)\b/i;

const CODE_INTENT_RE =
  /\b(?:fix\s+(?:the\s+)?(?:bug|defect|error|syntax|code|test|html|css|js|ts|app)|refactor|unit\s+test|syntax\s+error|source\s+code|implement\s+(?:code|function|module|endpoint|feature)|debug|patch\s+(?:the\s+)?code|verify\s+(?:code|html|build|tests?))\b/i;

const PRIMARY_ENTRY_RE =
  /^(?:index\.html?|app\.[jt]sx?|main\.[jt]sx?|index\.[jt]sx?|app\.py|main\.py)$/i;

const REF_TAG_RE = /\[ref:([a-f0-9-]{6,12})\]/i;

const TINY_APP_MAX_FILES = 3;
const TINY_APP_MAX_CHARS = 6_000;
const BROAD_TASK_MAX_FILES = 6;
const BROAD_TASK_MAX_CHARS = 14_000;

function cleanInline(value: string, maxLen = 240): string {
  const cleaned = value
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, maxLen).trimEnd();
}

function digestContent(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function isPrivateProject(p: Project): boolean {
  return Boolean(p.document || p.attachment || p.publicResearch);
}

function parseMeta(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || !raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function stringArray(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim()) {
      out.push(item.trim());
      if (out.length >= max) break;
    }
  }
  return out;
}

function normalizeArtifactStatus(raw: string): "verified" | "failed" | "unverified" {
  if (raw === "verified" || raw === "failed") return raw;
  return "unverified";
}

function deptNodeId(dept: string): string {
  const slug = cleanInline(dept, 80)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `dept:${slug || "general"}`;
}

function stripNodePrefix(id: string, prefix: string): string {
  return id.startsWith(prefix) ? id.slice(prefix.length) : id;
}

function isTechnicalContext(
  p: Project,
  department?: string,
  reviewNote?: string,
): boolean {
  const dept = (department ?? p.ongoing?.department ?? "").trim();
  if (dept && TECHNICAL_DEPT_RE.test(dept)) return true;

  const lastTicket = p.tickets.at(-1);
  const ticketBrief = (lastTicket as { brief?: string } | undefined)?.brief ?? "";
  const combined = [p.goal, lastTicket?.task, lastTicket?.criteria, ticketBrief, reviewNote]
    .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    .join("\n");

  if (!combined) return false;
  return CODE_FILE_MENTION_RE.test(combined) || CODE_INTENT_RE.test(combined);
}

function extractMentionedPaths(
  files: readonly ArtifactInput[],
  haystack: string,
): string[] {
  if (!haystack.trim()) return [];
  const lower = haystack.toLowerCase();
  const matched: string[] = [];
  for (const file of files) {
    const normPath = file.path.replace(/\\/g, "/");
    const lowerPath = normPath.toLowerCase();
    const base = posix.basename(lowerPath);
    if (lower.includes(lowerPath) || (base.length >= 4 && lower.includes(base))) {
      matched.push(file.path);
    }
  }
  return matched;
}

function extractFilesFromNote(noteText: string): string[] {
  const match = noteText.match(/\bFiles:\s*([^\n·]+)/i);
  if (!match) return [];
  return match[1]
    .split(",")
    .map((s) => s.replace(/\[ref:[^\]]+\]/gi, "").trim())
    .filter((s) => s.length > 0 && s.length <= 120 && /^[A-Za-z0-9._/-]+$/.test(s))
    .slice(0, 8);
}

export class WorkGraph {
  readonly engine: "graphify" | "static";
  private readonly python?: string;

  constructor(
    readonly db: DatabaseSync,
    opts?: { python?: string },
  ) {
    if (opts && "python" in opts) {
      const configured = (opts.python ?? "").trim();
      this.python =
        configured && isAbsolute(configured) && existsSync(configured)
          ? configured
          : undefined;
    } else {
      this.python = detectGraphifyPython();
    }
    this.engine = this.python ? "graphify" : "static";

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS company_graph_nodes(
        office TEXT NOT NULL,
        id TEXT NOT NULL,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        department TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        meta_json TEXT NOT NULL DEFAULT '{}',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(office, id)
      );
      CREATE TABLE IF NOT EXISTS company_graph_edges(
        office TEXT NOT NULL,
        src TEXT NOT NULL,
        rel TEXT NOT NULL,
        dst TEXT NOT NULL,
        meta_json TEXT NOT NULL DEFAULT '{}',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(office, src, rel, dst)
      );
      CREATE INDEX IF NOT EXISTS company_graph_nodes_kind
        ON company_graph_nodes(office, kind);
      CREATE INDEX IF NOT EXISTS company_graph_edges_src
        ON company_graph_edges(office, src, rel);
      CREATE INDEX IF NOT EXISTS company_graph_edges_dst
        ON company_graph_edges(office, dst, rel);
    `);
  }

  private upsertNode(
    o: Office,
    node: {
      id: string;
      kind: GraphNodeKind;
      label: string;
      department?: string;
      status?: string;
      summary?: string;
      meta?: Record<string, unknown>;
    },
    now = Date.now(),
  ): void {
    this.db
      .prepare(
        `INSERT INTO company_graph_nodes(
          office, id, kind, label, department, status, summary, meta_json, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(office, id) DO UPDATE SET
          kind = excluded.kind,
          label = excluded.label,
          department = excluded.department,
          status = excluded.status,
          summary = excluded.summary,
          meta_json = excluded.meta_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        o,
        node.id,
        node.kind,
        cleanInline(node.label, 160),
        cleanInline(node.department ?? "", 80),
        cleanInline(node.status ?? "", 40),
        cleanInline(node.summary ?? "", 280),
        JSON.stringify(node.meta ?? {}),
        now,
      );
  }

  private ensureNodeIfMissing(
    o: Office,
    node: {
      id: string;
      kind: GraphNodeKind;
      label: string;
      department?: string;
      status?: string;
      summary?: string;
      meta?: Record<string, unknown>;
    },
    now = Date.now(),
  ): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO company_graph_nodes(
          office, id, kind, label, department, status, summary, meta_json, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        o,
        node.id,
        node.kind,
        cleanInline(node.label, 160),
        cleanInline(node.department ?? "", 80),
        cleanInline(node.status ?? "", 40),
        cleanInline(node.summary ?? "", 280),
        JSON.stringify(node.meta ?? {}),
        now,
      );
  }

  private upsertEdge(
    o: Office,
    src: string,
    rel: string,
    dst: string,
    meta?: Record<string, unknown>,
    now = Date.now(),
  ): void {
    this.db
      .prepare(
        `INSERT INTO company_graph_edges(office, src, rel, dst, meta_json, updated_at)
         VALUES(?, ?, ?, ?, ?, ?)
         ON CONFLICT(office, src, rel, dst) DO UPDATE SET
           meta_json = excluded.meta_json,
           updated_at = excluded.updated_at`,
      )
      .run(o, src, rel, dst, JSON.stringify(meta ?? {}), now);
  }

  private getNode(o: Office, id: string): NodeRow | undefined {
    const row = this.db
      .prepare(
        `SELECT id, kind, label, department, status, summary, meta_json, updated_at
         FROM company_graph_nodes
         WHERE office = ? AND id = ?`,
      )
      .get(o, id) as NodeRow | undefined;
    return row;
  }

  private hasTable(name: string): boolean {
    const row = this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name);
    return Boolean(row);
  }

  private deleteMemoryNode(o: Office, memNodeId: string): void {
    this.db
      .prepare("DELETE FROM company_graph_edges WHERE office = ? AND (src = ? OR dst = ?)")
      .run(o, memNodeId, memNodeId);
    this.db
      .prepare("DELETE FROM company_graph_nodes WHERE office = ? AND id = ?")
      .run(o, memNodeId);
  }

  private isActiveSharedNote(o: Office, noteId: string, now: number): boolean {
    if (!this.hasTable("notebook")) return true;
    if (this.hasTable("note_scope")) {
      const row = this.db
        .prepare(
          `SELECT n.scope, s.expires
           FROM notebook n
           LEFT JOIN note_scope s ON s.office = n.office AND s.id = n.id
           WHERE n.office = ? AND n.id = ?`,
        )
        .get(o, noteId) as { scope?: string; expires?: number | null } | undefined;
      if (!row || row.scope === "owner") return false;
      if (row.expires !== null && row.expires !== undefined && Number(row.expires) <= now) {
        return false;
      }
      return true;
    }
    const row = this.db
      .prepare("SELECT scope FROM notebook WHERE office = ? AND id = ?")
      .get(o, noteId) as { scope?: string } | undefined;
    if (!row || row.scope === "owner") return false;
    return true;
  }

  indexProject(o: Office, p: Project): void {
    if (isPrivateProject(p)) return;
    const now = Date.now();
    const taskNodeId = `task:${p.id}`;
    const dept = p.ongoing?.department ?? "";
    const goalId = p.ongoing?.goalId ?? "";
    const taskLabel = p.tickets.at(-1)?.task || p.goal || p.id;
    const taskSummary = p.summary || p.goal || "";

    this.upsertNode(
      o,
      {
        id: taskNodeId,
        kind: "task",
        label: taskLabel,
        department: dept,
        status: p.state,
        summary: taskSummary,
        meta: {
          projectId: p.id,
          goalId,
          revision: p.revision,
        },
      },
      now,
    );

    if (goalId) {
      const goalNodeId = `goal:${goalId}`;
      this.ensureNodeIfMissing(
        o,
        {
          id: goalNodeId,
          kind: "goal",
          label: goalId,
          status: "active",
          summary: p.goal || "",
          meta: { goalId },
        },
        now,
      );
      this.upsertEdge(o, taskNodeId, "belongs_to", goalNodeId, undefined, now);
    }

    if (dept.trim()) {
      const dId = deptNodeId(dept);
      this.upsertNode(
        o,
        {
          id: dId,
          kind: "department",
          label: dept,
          department: dept,
          status: "active",
        },
        now,
      );
      this.upsertEdge(o, taskNodeId, "owned_by", dId, undefined, now);
    }

    for (const depId of p.dependsOnProjects ?? []) {
      if (!depId || depId === p.id) continue;
      this.upsertEdge(o, taskNodeId, "depends_on", `task:${depId}`, undefined, now);
    }
  }

  indexArtifacts(
    o: Office,
    p: Project,
    artifacts: readonly ArtifactInput[],
  ): void {
    if (isPrivateProject(p)) return;
    this.indexProject(o, p);
    if (!artifacts.length) return;

    const now = Date.now();
    const taskNodeId = `task:${p.id}`;
    const goalId = p.ongoing?.goalId ?? "";

    // Gather all known artifact paths in this office + incoming batch for accurate import resolution.
    const existingRows = this.db
      .prepare(
        "SELECT id, status, meta_json FROM company_graph_nodes WHERE office = ? AND kind = 'artifact'",
      )
      .all(o) as { id: string; status: string; meta_json: string }[];

    const existingByPath = new Map<string, { status: string; meta: Record<string, unknown> }>();
    const knownPaths = new Set<string>();
    for (const row of existingRows) {
      const path = stripNodePrefix(row.id, "artifact:");
      knownPaths.add(path);
      existingByPath.set(path, { status: row.status, meta: parseMeta(row.meta_json) });
    }
    for (const art of artifacts) {
      if (art.path.trim()) knownPaths.add(art.path.trim());
    }

    const newlyIndexedPaths = new Set<string>();
    const clearImportsStmt = this.db.prepare(
      "DELETE FROM company_graph_edges WHERE office = ? AND src = ? AND rel = 'imports'",
    );

    for (const art of artifacts) {
      const cleanPath = art.path.trim();
      if (!cleanPath) continue;
      newlyIndexedPaths.add(cleanPath);

      const structure =
        art.kind === "deliverable"
          ? { engine: this.engine, symbols: [], calls: [], imports: [] }
          : extractCodeStructureSync(cleanPath, art.content, {
              python: this.python ?? "",
            });

      const digest = digestContent(art.content);
      const prev = existingByPath.get(cleanPath);
      const preservedStatus =
        prev && prev.meta.digest === digest
          ? normalizeArtifactStatus(prev.status)
          : "unverified";

      const artNodeId = `artifact:${cleanPath}`;
      this.upsertNode(
        o,
        {
          id: artNodeId,
          kind: "artifact",
          label: cleanPath,
          department: art.department || p.ongoing?.department || "",
          status: preservedStatus,
          summary: art.summary || "",
          meta: {
            kind: art.kind,
            symbols: structure.symbols,
            calls: structure.calls,
            imports: structure.imports,
            engine: structure.engine,
            digest,
            projectId: p.id,
            goalId,
          },
        },
        now,
      );

      this.upsertEdge(o, taskNodeId, "produces", artNodeId, undefined, now);
      if (goalId) {
        this.upsertEdge(o, artNodeId, "belongs_to", `goal:${goalId}`, undefined, now);
      }

      clearImportsStmt.run(o, artNodeId);
      for (const spec of structure.imports) {
        const target = resolveLocalImport(cleanPath, spec, knownPaths);
        if (target && target !== cleanPath) {
          this.upsertEdge(
            o,
            artNodeId,
            "imports",
            `artifact:${target}`,
            { spec },
            now,
          );
        }
      }
    }

    // Back-resolve any previously indexed artifacts whose imports point to newly added paths.
    for (const [existingPath, info] of existingByPath) {
      if (newlyIndexedPaths.has(existingPath)) continue;
      const storedImports = stringArray(info.meta.imports, 24);
      if (!storedImports.length) continue;
      for (const spec of storedImports) {
        const target = resolveLocalImport(existingPath, spec, knownPaths);
        if (target && target !== existingPath && newlyIndexedPaths.has(target)) {
          this.upsertEdge(
            o,
            `artifact:${existingPath}`,
            "imports",
            `artifact:${target}`,
            { spec },
            now,
          );
        }
      }
    }
  }

  indexVerification(
    o: Office,
    p: Project,
    report: VerificationReport,
    artifactPaths?: readonly string[],
  ): void {
    if (isPrivateProject(p)) return;
    this.indexProject(o, p);

    const now = Date.now();
    const taskNodeId = `task:${p.id}`;
    const goalId = p.ongoing?.goalId ?? "";

    const checkedPaths = new Set<string>();
    for (const path of artifactPaths ?? []) {
      if (path.trim()) checkedPaths.add(path.trim());
    }
    const failedByPath = new Map<string, ArtifactCheckResult[]>();
    for (const check of report.checks) {
      const cleanPath = check.path?.trim() ?? "";
      if (cleanPath) checkedPaths.add(cleanPath);
      if (!check.ok && cleanPath) {
        const list = failedByPath.get(cleanPath) ?? [];
        list.push(check);
        failedByPath.set(cleanPath, list);
      }
    }

    // Collect new failing defect IDs for this project so stale ones get resolved.
    const activeDefectIdsForProject = new Set<string>();
    for (let idx = 0; idx < report.checks.length; idx++) {
      if (!report.checks[idx].ok) {
        activeDefectIdsForProject.add(`defect:${p.id}:${idx}`);
      }
    }

    // Resolve any previously open defects affecting paths verified cleanly in this run,
    // or previously flagged by this exact project that no longer fail.
    const openDefectRows = this.db
      .prepare(
        `SELECT n.id, e.dst AS artifact_node
         FROM company_graph_nodes n
         LEFT JOIN company_graph_edges e
           ON e.office = n.office AND e.src = n.id AND e.rel = 'affects'
         WHERE n.office = ? AND n.kind = 'defect' AND n.status = 'open'`,
      )
      .all(o) as { id: string; artifact_node: string | null }[];

    const resolveDefectStmt = this.db.prepare(
      "UPDATE company_graph_nodes SET status = 'resolved', updated_at = ? WHERE office = ? AND id = ?",
    );
    const projectDefectPrefix = `defect:${p.id}:`;

    for (const row of openDefectRows) {
      const affectedPath = row.artifact_node
        ? stripNodePrefix(row.artifact_node, "artifact:")
        : "";
      const resolvedByCleanArtifact =
        affectedPath.length > 0 &&
        checkedPaths.has(affectedPath) &&
        !failedByPath.has(affectedPath);
      const resolvedForSameProject =
        row.id.startsWith(projectDefectPrefix) &&
        !activeDefectIdsForProject.has(row.id);

      if (resolvedByCleanArtifact || resolvedForSameProject) {
        resolveDefectStmt.run(now, o, row.id);
      }
    }

    // Record open defects for each failed check.
    const clearDefectAffectsStmt = this.db.prepare(
      "DELETE FROM company_graph_edges WHERE office = ? AND src = ? AND rel = 'affects'",
    );
    for (let idx = 0; idx < report.checks.length; idx++) {
      const check = report.checks[idx];
      if (check.ok) continue;

      const defectId = `defect:${p.id}:${idx}`;
      const cleanPath = check.path?.trim() ?? "";
      const message = cleanInline(
        check.issues?.[0] || check.detail || `${check.check} check failed`,
        280,
      );

      this.upsertNode(
        o,
        {
          id: defectId,
          kind: "defect",
          label: `${check.check}: ${cleanPath || p.id}`,
          department: p.ongoing?.department ?? "",
          status: "open",
          summary: message,
          meta: {
            taskId: p.id,
            path: cleanPath || undefined,
            check: check.check,
            issues: (check.issues ?? []).slice(0, 4),
            goalId,
          },
        },
        now,
      );

      this.upsertEdge(o, taskNodeId, "flags_defect", defectId, undefined, now);
      if (goalId) {
        this.upsertEdge(o, defectId, "belongs_to", `goal:${goalId}`, undefined, now);
      }
      clearDefectAffectsStmt.run(o, defectId);
      if (cleanPath) {
        const artNodeId = `artifact:${cleanPath}`;
        this.ensureNodeIfMissing(
          o,
          {
            id: artNodeId,
            kind: "artifact",
            label: cleanPath,
            department: p.ongoing?.department ?? "",
            status: "failed",
            meta: { kind: "code", symbols: [], calls: [], imports: [], projectId: p.id, goalId },
          },
          now,
        );
        this.upsertEdge(o, defectId, "affects", artNodeId, undefined, now);
      }
    }

    // Update artifact node statuses for all checked paths.
    const updateArtStatusStmt = this.db.prepare(
      "UPDATE company_graph_nodes SET status = ?, updated_at = ? WHERE office = ? AND id = ?",
    );
    for (const path of checkedPaths) {
      const nextStatus = failedByPath.has(path) ? "failed" : "verified";
      updateArtStatusStmt.run(nextStatus, now, o, `artifact:${path}`);
    }
  }

  indexLearning(
    o: Office,
    p: Project,
    noteId: string,
    title: string,
    summary: string,
    artifactPaths?: readonly string[],
  ): void {
    if (isPrivateProject(p)) return;
    const cleanNoteId = noteId.trim();
    if (!cleanNoteId) return;

    this.indexProject(o, p);
    const now = Date.now();
    const memNodeId = `memory:${cleanNoteId}`;
    const goalId = p.ongoing?.goalId ?? "";

    this.upsertNode(
      o,
      {
        id: memNodeId,
        kind: "memory",
        label: title || p.goal || "Learning",
        department: p.ongoing?.department ?? "",
        status: "active",
        summary: summary || "",
        meta: {
          noteId: cleanNoteId,
          taskId: p.id,
          goalId,
          refTag: `[ref:${p.id.slice(0, 8)}]`,
        },
      },
      now,
    );

    this.upsertEdge(o, memNodeId, "learned_from", `task:${p.id}`, undefined, now);
    if (goalId) {
      this.upsertEdge(o, memNodeId, "belongs_to", `goal:${goalId}`, undefined, now);
    }

    for (const rawPath of artifactPaths ?? []) {
      const cleanPath = rawPath.trim();
      if (!cleanPath) continue;
      this.upsertEdge(
        o,
        memNodeId,
        "references",
        `artifact:${cleanPath}`,
        undefined,
        now,
      );
    }
  }

  indexCrmLeads(
    o: Office,
    goalId: string,
    leads: readonly { company: string; domain: string; stage?: string; serviceFit?: string }[],
  ): void {
    if (!leads.length) return;
    const now = Date.now();
    const cleanGoalId = goalId.trim();
    if (cleanGoalId) {
      this.ensureNodeIfMissing(
        o,
        {
          id: `goal:${cleanGoalId}`,
          kind: "goal",
          label: cleanGoalId,
          status: "active",
          meta: { goalId: cleanGoalId },
        },
        now,
      );
    }

    for (const lead of leads) {
      const domain = (lead.domain ?? "").trim().toLowerCase().replace(/^www\./, "");
      if (!domain) continue;
      const company = cleanInline(lead.company || domain, 120);
      const stage = cleanInline(lead.stage || "Research", 60);
      const serviceFit = cleanInline(lead.serviceFit || "", 180);
      const leadNodeId = `crm_lead:${domain}`;

      this.upsertNode(
        o,
        {
          id: leadNodeId,
          kind: "crm_lead",
          label: company,
          department: "Growth",
          status: stage,
          summary: serviceFit,
          meta: {
            company,
            domain,
            stage,
            serviceFit,
            goalId: cleanGoalId,
          },
        },
        now,
      );

      if (cleanGoalId) {
        this.upsertEdge(o, leadNodeId, "belongs_to", `goal:${cleanGoalId}`, undefined, now);
      }
    }
  }

  contextForProject(
    o: Office,
    p: Project,
    opts: {
      department?: string;
      goalFiles: readonly ArtifactInput[];
      relatedGoalIds?: readonly string[];
      reviewNote?: string;
    },
  ): WorkGraphContext | undefined {
    if (isPrivateProject(p)) return undefined;

    const isTechnical = isTechnicalContext(p, opts.department, opts.reviewNote);

    const goalIds = new Set<string>();
    if (p.ongoing?.goalId) goalIds.add(p.ongoing.goalId);
    for (const gid of p.ongoing?.sourceGoalIds ?? []) {
      if (gid) goalIds.add(gid);
    }
    if (p.ongoing?.previousGoalId) goalIds.add(p.ongoing.previousGoalId);
    for (const gid of opts.relatedGoalIds ?? []) {
      if (gid) goalIds.add(gid);
    }

    const goalFiles = opts.goalFiles;
    const goalPathSet = new Set(goalFiles.map((f) => f.path));
    const contentLenByPath = new Map(goalFiles.map((f) => [f.path, f.content.length]));

    // 1. Build artifactMap using stored SQLite nodes (hydrating in-memory if unindexed).
    const artifactMap: GraphArtifactSummary[] = [];
    const fallbackImportMap = new Map<string, string[]>();

    for (const f of goalFiles) {
      const node = this.getNode(o, `artifact:${f.path}`);
      const meta = node ? parseMeta(node.meta_json) : {};
      let symbols = stringArray(meta.symbols, 12);
      let imports = stringArray(meta.imports, 12);

      if (!node && f.kind !== "deliverable") {
        const extracted = extractCodeStructureSync(f.path, f.content, {
          python: this.python ?? "",
        });
        symbols = extracted.symbols.slice(0, 12);
        imports = extracted.imports.slice(0, 12);
        fallbackImportMap.set(f.path, extracted.imports);
      }

      artifactMap.push({
        path: f.path,
        kind: f.kind,
        department: f.department,
        status: node ? normalizeArtifactStatus(node.status) : "unverified",
        symbols,
        imports,
        summary: f.summary,
      });
    }

    // 2. Gather open defects scoped to this goal, project dependencies, or goalFiles.
    const openDefects = this.loadOpenDefects(o, p, goalIds, goalPathSet);

    // 3. Gather related memories.
    const relatedMemories = this.loadRelatedMemories(o, p, goalIds, goalPathSet);

    // 4. Gather CRM leads.
    const crmLeads = this.loadCrmLeads(o, goalIds);

    // 5. Compute focus vs pruned artifact paths and exact saved chars estimate.
    let focusArtifactPaths: string[] = [];
    let prunedArtifactPaths: string[] = [];

    if (!isTechnical) {
      focusArtifactPaths = [];
      prunedArtifactPaths = goalFiles.map((f) => f.path);
    } else {
      const totalChars = goalFiles.reduce((sum, f) => sum + f.content.length, 0);
      if (goalFiles.length <= TINY_APP_MAX_FILES && totalChars <= TINY_APP_MAX_CHARS) {
        focusArtifactPaths = goalFiles.map((f) => f.path);
        prunedArtifactPaths = [];
      } else {
        const focused = this.selectTechnicalFocus(
          o,
          p,
          goalFiles,
          goalPathSet,
          openDefects,
          fallbackImportMap,
          opts.reviewNote,
        );
        for (const f of goalFiles) {
          if (focused.has(f.path)) {
            focusArtifactPaths.push(f.path);
          } else {
            prunedArtifactPaths.push(f.path);
          }
        }
      }
    }

    const savedCharsEstimate = prunedArtifactPaths.reduce(
      (sum, path) => sum + (contentLenByPath.get(path) ?? 0),
      0,
    );

    return {
      engine: this.engine,
      isTechnical,
      focusArtifactPaths,
      prunedArtifactPaths,
      savedCharsEstimate,
      artifactMap,
      openDefects,
      relatedMemories,
      crmLeads,
    };
  }

  private loadOpenDefects(
    o: Office,
    p: Project,
    goalIds: Set<string>,
    goalPathSet: Set<string>,
  ): GraphDefectSummary[] {
    const rows = this.db
      .prepare(
        `SELECT id, label, summary, meta_json
         FROM company_graph_nodes
         WHERE office = ? AND kind = 'defect' AND status = 'open'
         ORDER BY updated_at DESC
         LIMIT 60`,
      )
      .all(o) as { id: string; label: string; summary: string; meta_json: string }[];

    if (!rows.length) return [];

    const relevantTasks = new Set<string>([p.id, ...(p.dependsOnProjects ?? [])]);
    const affectsStmt = this.db.prepare(
      "SELECT dst FROM company_graph_edges WHERE office = ? AND src = ? AND rel = 'affects'",
    );
    const goalStmt = this.db.prepare(
      "SELECT dst FROM company_graph_edges WHERE office = ? AND src = ? AND rel = 'belongs_to'",
    );

    const result: GraphDefectSummary[] = [];
    for (const row of rows) {
      if (result.length >= 12) break;
      const meta = parseMeta(row.meta_json);
      const taskId = typeof meta.taskId === "string" ? meta.taskId : "";

      const affectRows = affectsStmt.all(o, row.id) as { dst: string }[];
      const affectedPaths = affectRows.map((r) => stripNodePrefix(r.dst, "artifact:"));
      const primaryPath =
        affectedPaths[0] ?? (typeof meta.path === "string" ? meta.path : undefined);

      const goalRows = goalStmt.all(o, row.id) as { dst: string }[];
      const defectGoals = goalRows.map((r) => stripNodePrefix(r.dst, "goal:"));

      const matchesGoal = defectGoals.some((gid) => goalIds.has(gid));
      const matchesArtifact = affectedPaths.some((ap) => goalPathSet.has(ap));
      const matchesTask = taskId.length > 0 && relevantTasks.has(taskId);

      if (!matchesGoal && !matchesArtifact && !matchesTask) continue;

      result.push({
        id: row.id,
        ...(primaryPath ? { path: primaryPath } : {}),
        message: row.summary || row.label,
        taskId,
      });
    }

    return result;
  }

  private loadRelatedMemories(
    o: Office,
    p: Project,
    goalIds: Set<string>,
    goalPathSet: Set<string>,
  ): { id: string; title: string; via: string }[] {
    const found: { id: string; title: string; via: string }[] = [];
    const seen = new Set<string>();
    const now = Date.now();

    const addMemory = (memNodeId: string, via: string) => {
      if (found.length >= 8) return;
      const noteId = stripNodePrefix(memNodeId, "memory:");
      if (!noteId || seen.has(noteId)) return;
      const node = this.getNode(o, memNodeId);
      if (!node || node.kind !== "memory") return;
      if (!this.isActiveSharedNote(o, noteId, now)) {
        seen.add(noteId);
        this.deleteMemoryNode(o, memNodeId);
        return;
      }
      seen.add(noteId);
      found.push({ id: noteId, title: node.label, via });
    };

    const incomingStmt = this.db.prepare(
      "SELECT src FROM company_graph_edges WHERE office = ? AND rel = ? AND dst = ? ORDER BY updated_at DESC LIMIT 8",
    );

    for (const path of goalPathSet) {
      if (found.length >= 8) break;
      const rows = incomingStmt.all(o, "references", `artifact:${path}`) as { src: string }[];
      for (const r of rows) addMemory(r.src, `artifact:${path}`);
    }

    for (const gid of goalIds) {
      if (found.length >= 8) break;
      const rows = incomingStmt.all(o, "belongs_to", `goal:${gid}`) as { src: string }[];
      for (const r of rows) {
        if (r.src.startsWith("memory:")) addMemory(r.src, `goal:${gid}`);
      }
    }

    for (const depId of p.dependsOnProjects ?? []) {
      if (found.length >= 8) break;
      const rows = incomingStmt.all(o, "learned_from", `task:${depId}`) as { src: string }[];
      for (const r of rows) addMemory(r.src, `dependency:${depId}`);
    }

    return found;
  }

  private loadCrmLeads(
    o: Office,
    goalIds: Set<string>,
  ): { company: string; domain: string; stage: string }[] {
    const out: { company: string; domain: string; stage: string }[] = [];
    const seen = new Set<string>();

    const pushRow = (row: NodeRow) => {
      if (out.length >= 12) return;
      const meta = parseMeta(row.meta_json);
      const domain =
        typeof meta.domain === "string" && meta.domain
          ? meta.domain
          : stripNodePrefix(row.id, "crm_lead:");
      if (!domain || seen.has(domain)) return;
      seen.add(domain);
      out.push({
        company:
          typeof meta.company === "string" && meta.company ? meta.company : row.label,
        domain,
        stage:
          typeof meta.stage === "string" && meta.stage
            ? meta.stage
            : row.status || "Research",
      });
    };

    // Prioritize leads explicitly linked to this goal.
    if (goalIds.size > 0) {
      const byGoalStmt = this.db.prepare(
        `SELECT n.id, n.kind, n.label, n.department, n.status, n.summary, n.meta_json, n.updated_at
         FROM company_graph_edges e
         JOIN company_graph_nodes n ON n.office = e.office AND n.id = e.src
         WHERE e.office = ? AND e.rel = 'belongs_to' AND e.dst = ? AND n.kind = 'crm_lead'
         ORDER BY n.updated_at DESC
         LIMIT 12`,
      );
      for (const gid of goalIds) {
        const rows = byGoalStmt.all(o, `goal:${gid}`) as NodeRow[];
        for (const r of rows) pushRow(r);
      }
    }

    // Fill with recent office leads if room remains.
    if (out.length < 12) {
      const recentRows = this.db
        .prepare(
          `SELECT id, kind, label, department, status, summary, meta_json, updated_at
           FROM company_graph_nodes
           WHERE office = ? AND kind = 'crm_lead'
           ORDER BY updated_at DESC
           LIMIT 12`,
        )
        .all(o) as NodeRow[];
      for (const r of recentRows) pushRow(r);
    }

    return out;
  }

  private getOneHopNeighbors(
    o: Office,
    path: string,
    goalPathSet: Set<string>,
    fallbackImportMap: Map<string, string[]>,
  ): Set<string> {
    const neighbors = new Set<string>();
    const nodeId = `artifact:${path}`;

    const outRows = this.db
      .prepare(
        "SELECT dst FROM company_graph_edges WHERE office = ? AND src = ? AND rel = 'imports'",
      )
      .all(o, nodeId) as { dst: string }[];
    for (const r of outRows) {
      const p = stripNodePrefix(r.dst, "artifact:");
      if (goalPathSet.has(p)) neighbors.add(p);
    }

    const inRows = this.db
      .prepare(
        "SELECT src FROM company_graph_edges WHERE office = ? AND dst = ? AND rel = 'imports'",
      )
      .all(o, nodeId) as { src: string }[];
    for (const r of inRows) {
      const p = stripNodePrefix(r.src, "artifact:");
      if (goalPathSet.has(p)) neighbors.add(p);
    }

    // Also include in-memory resolved imports for files not yet persisted in SQLite.
    const rawOutgoing = fallbackImportMap.get(path);
    if (rawOutgoing) {
      for (const spec of rawOutgoing) {
        const resolved = resolveLocalImport(path, spec, goalPathSet);
        if (resolved && resolved !== path) neighbors.add(resolved);
      }
    }
    for (const [otherPath, specs] of fallbackImportMap) {
      if (otherPath === path) continue;
      for (const spec of specs) {
        if (resolveLocalImport(otherPath, spec, goalPathSet) === path) {
          neighbors.add(otherPath);
        }
      }
    }

    return neighbors;
  }

  private selectTechnicalFocus(
    o: Office,
    p: Project,
    goalFiles: readonly ArtifactInput[],
    goalPathSet: Set<string>,
    openDefects: GraphDefectSummary[],
    fallbackImportMap: Map<string, string[]>,
    reviewNote?: string,
  ): Set<string> {
    const seeds = new Set<string>();

    // 1. Artifacts linked to any open defect.
    for (const defect of openDefects) {
      if (defect.path && goalPathSet.has(defect.path)) {
        seeds.add(defect.path);
      }
    }

    // 2. Artifacts mentioned by path or basename in goal, latest ticket, or reviewNote.
    const lastTicket = p.tickets.at(-1);
    const ticketBrief = (lastTicket as { brief?: string } | undefined)?.brief ?? "";
    const mentionText = [
      p.goal,
      lastTicket?.task,
      lastTicket?.criteria,
      lastTicket?.feedback,
      ticketBrief,
      reviewNote,
    ]
      .filter((s): s is string => typeof s === "string" && s.length > 0)
      .join("\n");

    for (const mentioned of extractMentionedPaths(goalFiles, mentionText)) {
      seeds.add(mentioned);
    }

    // 3. Artifacts produced by upstream dependency projects.
    if (p.dependsOnProjects?.length) {
      const prodStmt = this.db.prepare(
        "SELECT dst FROM company_graph_edges WHERE office = ? AND src = ? AND rel = 'produces'",
      );
      for (const depId of p.dependsOnProjects) {
        const rows = prodStmt.all(o, `task:${depId}`) as { dst: string }[];
        for (const r of rows) {
          const ap = stripNodePrefix(r.dst, "artifact:");
          if (goalPathSet.has(ap)) seeds.add(ap);
        }
      }
    }

    // 4. For test or HTML entry seeds that have no explicit import edges yet, include same-dir siblings.
    const fileByPath = new Map(goalFiles.map((f) => [f.path, f]));
    const initialSeeds = [...seeds];
    for (const seedPath of initialSeeds) {
      const meta = fileByPath.get(seedPath);
      const isTestOrHtml =
        meta?.kind === "test" || /\.(?:test\.|spec\.|html?$)/i.test(seedPath);
      if (!isTestOrHtml) continue;
      const directNeighbors = this.getOneHopNeighbors(
        o,
        seedPath,
        goalPathSet,
        fallbackImportMap,
      );
      if (directNeighbors.size === 0) {
        const seedDir = posix.dirname(seedPath.replace(/\\/g, "/"));
        for (const candidate of goalFiles) {
          if (posix.dirname(candidate.path.replace(/\\/g, "/")) === seedDir) {
            seeds.add(candidate.path);
          }
        }
      }
    }

    if (seeds.size > 0) {
      // Expand seeds by 1 hop along forward and reverse `imports` edges.
      const expanded = new Set<string>(seeds);
      for (const seedPath of seeds) {
        const neighbors = this.getOneHopNeighbors(
          o,
          seedPath,
          goalPathSet,
          fallbackImportMap,
        );
        for (const n of neighbors) expanded.add(n);
      }
      return expanded;
    }

    // Broad task fallback: pick primary entrypoints + their 1-hop imports up to cap.
    const ordered: string[] = [];
    const seen = new Set<string>();
    const pushPath = (path: string) => {
      if (!seen.has(path) && goalPathSet.has(path)) {
        seen.add(path);
        ordered.push(path);
      }
    };

    const entries = goalFiles
      .filter((f) => PRIMARY_ENTRY_RE.test(posix.basename(f.path.replace(/\\/g, "/"))))
      .map((f) => f.path);

    for (const entry of entries) {
      pushPath(entry);
      const neighbors = this.getOneHopNeighbors(o, entry, goalPathSet, fallbackImportMap);
      for (const n of neighbors) pushPath(n);
    }

    if (ordered.length === 0) {
      for (const f of goalFiles) pushPath(f.path);
    }

    const selected = new Set<string>();
    let usedChars = 0;
    for (const path of ordered) {
      const len = fileByPath.get(path)?.content.length ?? 0;
      if (
        selected.size > 0 &&
        (selected.size >= BROAD_TASK_MAX_FILES || usedChars + len > BROAD_TASK_MAX_CHARS)
      ) {
        break;
      }
      selected.add(path);
      usedChars += len;
    }

    return selected;
  }

  relationsForNotes(
    o: Office,
    noteIds: readonly string[],
  ): Record<string, GraphMemoryRelation> {
    const result: Record<string, GraphMemoryRelation> = {};
    if (!noteIds.length) return result;

    const hasNotebook = this.hasTable("notebook");
    const now = Date.now();
    const notebookStmt = hasNotebook
      ? this.db.prepare(
          "SELECT note FROM notebook WHERE office = ? AND id = ? AND scope != 'owner'",
        )
      : undefined;

    const outEdgesStmt = this.db.prepare(
      "SELECT rel, dst FROM company_graph_edges WHERE office = ? AND src = ?",
    );
    const taskProducesStmt = this.db.prepare(
      "SELECT dst FROM company_graph_edges WHERE office = ? AND src = ? AND rel = 'produces'",
    );
    const taskDefectsStmt = this.db.prepare(
      "SELECT dst FROM company_graph_edges WHERE office = ? AND src = ? AND rel = 'flags_defect'",
    );
    const artDefectsStmt = this.db.prepare(
      "SELECT src FROM company_graph_edges WHERE office = ? AND dst = ? AND rel = 'affects'",
    );
    const siblingNotesStmt = this.db.prepare(
      "SELECT src FROM company_graph_edges WHERE office = ? AND rel = ? AND dst = ? AND src != ? LIMIT 6",
    );
    const taskPrefixStmt = this.db.prepare(
      "SELECT id, label FROM company_graph_nodes WHERE office = ? AND kind = 'task' AND id LIKE ? LIMIT 3",
    );

    for (const rawNoteId of noteIds) {
      const noteId = rawNoteId.trim();
      if (!noteId) continue;

      const memNodeId = `memory:${noteId}`;
      const memNode = this.getNode(o, memNodeId);
      const outEdges = outEdgesStmt.all(o, memNodeId) as { rel: string; dst: string }[];

      const tasks: { id: string; label: string }[] = [];
      const seenTasks = new Set<string>();
      const artifactNodeIds: string[] = [];
      const seenArtifactIds = new Set<string>();
      const goalNodeIds: string[] = [];

      for (const edge of outEdges) {
        if (edge.rel === "learned_from" && edge.dst.startsWith("task:")) {
          const taskId = stripNodePrefix(edge.dst, "task:");
          if (!seenTasks.has(taskId) && tasks.length < 3) {
            const tn = this.getNode(o, edge.dst);
            seenTasks.add(taskId);
            tasks.push({ id: taskId, label: tn?.label ?? taskId });
          }
        } else if (edge.rel === "references" && edge.dst.startsWith("artifact:")) {
          if (!seenArtifactIds.has(edge.dst)) {
            seenArtifactIds.add(edge.dst);
            artifactNodeIds.push(edge.dst);
          }
        } else if (edge.rel === "belongs_to" && edge.dst.startsWith("goal:")) {
          goalNodeIds.push(edge.dst);
        }
      }

      // Fallback to [ref:<id8>] prefix match on task nodes if no direct learned_from edge exists.
      if (tasks.length === 0) {
        let refPrefix = "";
        const meta = memNode ? parseMeta(memNode.meta_json) : {};
        if (typeof meta.refTag === "string") {
          const m = meta.refTag.match(REF_TAG_RE);
          if (m) refPrefix = m[1];
        }
        if (!refPrefix && notebookStmt) {
          const nbRow = notebookStmt.get(o, noteId) as { note?: string } | undefined;
          const m = nbRow?.note?.match(REF_TAG_RE);
          if (m) refPrefix = m[1];
        }
        if (refPrefix) {
          const matchedTasks = taskPrefixStmt.all(o, `task:${refPrefix}%`) as {
            id: string;
            label: string;
          }[];
          for (const mt of matchedTasks) {
            const taskId = stripNodePrefix(mt.id, "task:");
            if (!seenTasks.has(taskId) && tasks.length < 3) {
              seenTasks.add(taskId);
              tasks.push({ id: taskId, label: mt.label });
            }
          }
        }
      }

      // Expand artifacts from linked tasks if fewer than 4 direct references.
      for (const task of tasks) {
        if (artifactNodeIds.length >= 4) break;
        const prodRows = taskProducesStmt.all(o, `task:${task.id}`) as { dst: string }[];
        for (const pr of prodRows) {
          if (!seenArtifactIds.has(pr.dst) && artifactNodeIds.length < 4) {
            seenArtifactIds.add(pr.dst);
            artifactNodeIds.push(pr.dst);
          }
        }
      }

      const artifacts: { path: string; status: string; symbols: string[] }[] = [];
      for (const artId of artifactNodeIds.slice(0, 4)) {
        const an = this.getNode(o, artId);
        const meta = an ? parseMeta(an.meta_json) : {};
        artifacts.push({
          path: stripNodePrefix(artId, "artifact:"),
          status: an?.status || "unverified",
          symbols: stringArray(meta.symbols, 4),
        });
      }

      // Collect defects from linked tasks and linked artifacts (max 3).
      const defects: { id: string; message: string; status: string }[] = [];
      const seenDefects = new Set<string>();
      const pushDefect = (defectId: string) => {
        if (seenDefects.has(defectId) || defects.length >= 3) return;
        const dn = this.getNode(o, defectId);
        if (!dn || dn.kind !== "defect") return;
        seenDefects.add(defectId);
        defects.push({
          id: dn.id,
          message: dn.summary || dn.label,
          status: dn.status || "open",
        });
      };

      for (const task of tasks) {
        const rows = taskDefectsStmt.all(o, `task:${task.id}`) as { dst: string }[];
        for (const r of rows) pushDefect(r.dst);
      }
      for (const artId of artifactNodeIds) {
        const rows = artDefectsStmt.all(o, artId) as { src: string }[];
        for (const r of rows) pushDefect(r.src);
      }

      // Collect sibling related notes sharing the same goal or referenced artifacts (max 3).
      const relatedNotes: { id: string; label: string }[] = [];
      const seenRelated = new Set<string>([noteId]);
      const pushSibling = (otherMemId: string) => {
        if (!otherMemId.startsWith("memory:") || relatedNotes.length >= 3) return;
        const otherId = stripNodePrefix(otherMemId, "memory:");
        if (seenRelated.has(otherId)) return;
        const on = this.getNode(o, otherMemId);
        if (!on || on.kind !== "memory") return;
        if (!this.isActiveSharedNote(o, otherId, now)) {
          seenRelated.add(otherId);
          this.deleteMemoryNode(o, otherMemId);
          return;
        }
        seenRelated.add(otherId);
        relatedNotes.push({ id: otherId, label: on.label });
      };

      for (const goalId of goalNodeIds) {
        const rows = siblingNotesStmt.all(o, "belongs_to", goalId, memNodeId) as {
          src: string;
        }[];
        for (const r of rows) pushSibling(r.src);
      }
      for (const artId of artifactNodeIds) {
        const rows = siblingNotesStmt.all(o, "references", artId, memNodeId) as {
          src: string;
        }[];
        for (const r of rows) pushSibling(r.src);
      }

      result[noteId] = { tasks, artifacts, defects, relatedNotes };
    }

    return result;
  }

  officeStats(o: Office): {
    engine: "graphify" | "static";
    nodes: number;
    edges: number;
    openDefects: number;
    indexedArtifacts: number;
  } {
    const count = (sql: string, ...params: string[]) => {
      const row = this.db.prepare(sql).get(...params) as { c?: number } | undefined;
      return Number(row?.c ?? 0);
    };
    return {
      engine: this.engine,
      nodes: count("SELECT COUNT(*) AS c FROM company_graph_nodes WHERE office = ?", o),
      edges: count("SELECT COUNT(*) AS c FROM company_graph_edges WHERE office = ?", o),
      openDefects: count(
        "SELECT COUNT(*) AS c FROM company_graph_nodes WHERE office = ? AND kind = 'defect' AND status = 'open'",
        o,
      ),
      indexedArtifacts: count(
        "SELECT COUNT(*) AS c FROM company_graph_nodes WHERE office = ? AND kind = 'artifact'",
        o,
      ),
    };
  }

  backfillOffice(
    o: Office,
    artifacts: CompanyArtifacts,
    verifications: ArtifactVerifications,
    limit = 60,
  ): { projects: number; artifacts: number; notes: number; leads: number } {
    const cap = Math.max(
      0,
      Math.min(Math.floor(Number.isFinite(limit) ? limit : 60), 200),
    );
    const counts = { projects: 0, artifacts: 0, notes: 0, leads: 0 };
    if (cap === 0) return counts;

    const projectMap = new Map<string, Project>();

    // 1. Backfill non-private projects.
    if (this.hasTable("projects")) {
      const rows = this.db
        .prepare("SELECT body FROM projects WHERE office = ? ORDER BY rowid DESC LIMIT ?")
        .all(o, cap) as { body: string }[];
      for (const row of rows) {
        let p: Project;
        try {
          p = JSON.parse(String(row.body)) as Project;
        } catch {
          continue;
        }
        if (!p?.id || isPrivateProject(p)) continue;
        this.indexProject(o, p);
        projectMap.set(p.id, p);
        counts.projects++;
      }
    }

    const projectIds = [...projectMap.keys()];

    // 2. Backfill artifacts belonging to non-private projects.
    if (projectIds.length > 0 && this.hasTable("company_artifacts")) {
      const allArts = artifacts.forProjects(o, projectIds, 512_000);
      const byProject = new Map<string, ArtifactInput[]>();
      for (const art of allArts) {
        if (art.kind === "deliverable") continue;
        const list = byProject.get(art.projectId) ?? [];
        list.push({
          path: art.path,
          kind: art.kind,
          department: art.department,
          summary: art.summary,
          content: art.content,
        });
        byProject.set(art.projectId, list);
      }
      for (const [pid, list] of byProject) {
        const proj = projectMap.get(pid);
        if (!proj) continue;
        this.indexArtifacts(o, proj, list);
        counts.artifacts += list.length;
      }
    }

    // 3. Backfill verification reports chronologically (oldest first so newer passes resolve older defects).
    if (projectIds.length > 0 && this.hasTable("artifact_verifications")) {
      const reports = [...verifications.forProjects(o, projectIds)].sort(
        (a, b) => a.checkedAt - b.checkedAt,
      );
      for (const report of reports) {
        const proj = projectMap.get(report.projectId);
        if (!proj) continue;
        this.indexVerification(o, proj, report);
      }
    }

    // 4. Backfill notebook learnings linked to non-private projects.
    if (projectIds.length > 0 && this.hasTable("notebook")) {
      const now = Date.now();
      const noteRows = this.hasTable("note_scope")
        ? (this.db
            .prepare(
              `SELECT n.id, n.scope, n.target, n.note
               FROM notebook n
               LEFT JOIN note_scope s ON s.office = n.office AND s.id = n.id
               WHERE n.office = ?
                 AND n.scope != 'owner'
                 AND (s.expires IS NULL OR s.expires > ?)
               ORDER BY n.rowid DESC
               LIMIT ?`,
            )
            .all(o, now, cap * 2) as {
            id: string;
            scope: string;
            target: string;
            note: string;
          }[])
        : (this.db
            .prepare(
              `SELECT id, scope, target, note
               FROM notebook
               WHERE office = ?
                 AND scope != 'owner'
               ORDER BY rowid DESC
               LIMIT ?`,
            )
            .all(o, cap * 2) as {
            id: string;
            scope: string;
            target: string;
            note: string;
          }[]);

      for (const row of noteRows) {
        let proj: Project | undefined;
        if (row.scope === "project") {
          proj = projectMap.get(row.target);
        }
        if (!proj) {
          const refMatch = row.note.match(REF_TAG_RE);
          if (refMatch) {
            const prefix = refMatch[1].toLowerCase();
            for (const [pid, candidate] of projectMap) {
              if (pid.toLowerCase().startsWith(prefix)) {
                proj = candidate;
                break;
              }
            }
          }
        }
        if (!proj) continue;

        const titleMatch = row.note.match(/^\[([^\]]{2,80})\]/);
        const title = titleMatch ? titleMatch[1] : cleanInline(row.note, 80);
        const paths = extractFilesFromNote(row.note);
        this.indexLearning(o, proj, row.id, title, row.note, paths);
        counts.notes++;
      }
    }

    // 5. Backfill CRM leads from `crm_leads` (if present) and/or `company_tools` (if present).
    const indexedLeadDomains = new Set<string>();
    if (this.hasTable("crm_leads")) {
      const leadRows = this.db
        .prepare("SELECT * FROM crm_leads WHERE office = ? LIMIT ?")
        .all(o, cap) as Record<string, unknown>[];
      for (const row of leadRows) {
        const domain = typeof row.domain === "string" ? row.domain.trim().toLowerCase() : "";
        if (!domain || indexedLeadDomains.has(domain)) continue;
        indexedLeadDomains.add(domain);
        const company = typeof row.company === "string" ? row.company : domain;
        const stage = typeof row.stage === "string" ? row.stage : "Research";
        const serviceFit =
          typeof row.service_fit === "string"
            ? row.service_fit
            : typeof row.serviceFit === "string"
              ? row.serviceFit
              : "";
        const goalId =
          typeof row.goal_id === "string"
            ? row.goal_id
            : typeof row.goalId === "string"
              ? row.goalId
              : "";
        this.indexCrmLeads(o, goalId, [{ company, domain, stage, serviceFit }]);
        counts.leads++;
      }
    }

    if (this.hasTable("company_tools")) {
      const toolRow = this.db
        .prepare("SELECT body FROM company_tools WHERE office = ?")
        .get(o) as { body?: string } | undefined;
      if (toolRow?.body) {
        try {
          const parsed = JSON.parse(String(toolRow.body)) as {
            leads?: { company?: string; domain?: string; stage?: string; serviceFit?: string }[];
          };
          for (const lead of parsed.leads ?? []) {
            const domain = (lead.domain ?? "").trim().toLowerCase().replace(/^www\./, "");
            if (!domain || indexedLeadDomains.has(domain)) continue;
            indexedLeadDomains.add(domain);
            this.indexCrmLeads(o, "", [
              {
                company: lead.company || domain,
                domain,
                stage: lead.stage,
                serviceFit: lead.serviceFit,
              },
            ]);
            counts.leads++;
          }
        } catch {
          // Ignore malformed company_tools JSON
        }
      }
    }

    return counts;
  }
}
