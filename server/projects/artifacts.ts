import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { Office } from "../../src/contracts.ts";
import { screenNote } from "../workspace/vault.ts";
import { hashText } from "./projects.ts";

export type ArtifactKind =
  | "deliverable"
  | "code"
  | "design"
  | "spec"
  | "test"
  | "data";

export type CompanyArtifactMeta = {
  id: string;
  path: string;
  kind: ArtifactKind;
  department: string;
  author: string;
  projectId: string;
  goalId: string;
  revision: number;
  digest: string;
  summary: string;
  size: number;
  createdAt: number;
};

export type CompanyArtifact = CompanyArtifactMeta & { content: string };

export type ExtractedArtifactFile = {
  path: string;
  kind: ArtifactKind;
  content: string;
};

export type SaveArtifactInput = {
  path: string;
  kind: ArtifactKind;
  department: string;
  author: string;
  projectId: string;
  goalId?: string;
  revision?: number;
  summary?: string;
  content: string;
  createdAt?: number;
};

export type DeliverableInput = {
  projectId: string;
  goalId: string;
  department: string;
  author: string;
  task: string;
  summary: string;
  output: string;
  revision: number;
};

const MAX_PATH_LENGTH = 120;
const MAX_FILES_PER_DELIVERABLE = 16;
const MAX_FILE_CONTENT_CHARS = 24_000;
const MAX_PREFIX_LIMIT = 50;
const MAX_PREFIX_CONTENT_CHARS = 512 * 1024;
const TRUNCATION_SUFFIX = "\n... [truncated]";
const MIN_TRAILING_BUDGET = 64;

export function sanitizeArtifactPath(raw: string): string | undefined {
  if (typeof raw !== "string") return undefined;
  if (/[\x00-\x1f\x7f]/.test(raw)) return undefined;
  let normalized = raw.trim().replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/")) return undefined;
  normalized = normalized.replace(/^(?:\.\/)+/, "");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.endsWith("/") ||
    normalized.length > MAX_PATH_LENGTH
  )
    return undefined;
  if (!/^[A-Za-z0-9._/-]+$/.test(normalized)) return undefined;
  if (!/[A-Za-z0-9]/.test(normalized)) return undefined;
  const segments = normalized.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") return undefined;
  }
  return normalized;
}

export function inferArtifactKind(path: string): ArtifactKind {
  if (/(?:\.test\.|\.spec\.|__tests__|(?:^|\/)tests\/)/i.test(path))
    return "test";
  if (/\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|sh|sql)$/i.test(path)) return "code";
  if (/\.(?:css|scss|html|svg)$/i.test(path)) return "design";
  if (/\.(?:json|yaml|yml|csv|toml)$/i.test(path)) return "data";
  if (/\.md$/i.test(path)) return "spec";
  return "spec";
}

function parseFencePath(info: string): string | undefined {
  const trimmed = info.trim();
  if (!trimmed) return undefined;
  const attr = trimmed.match(
    /(?:^|\s)(?:file|path)=(?:"([^"]+)"|'([^']+)'|(\S+))/i,
  );
  if (attr) return attr[1] ?? attr[2] ?? attr[3];
  const filePrefix = trimmed.match(/^file:(\S+)/i);
  if (filePrefix) return filePrefix[1];
  const langPrefix = trimmed.match(/^[A-Za-z0-9_+-]+:(\S+)/);
  if (langPrefix) return langPrefix[1];
  return undefined;
}

export function extractArtifactFiles(markdown: string): ExtractedArtifactFile[] {
  if (typeof markdown !== "string" || !markdown) return [];
  const lines = markdown.split(/\r?\n/);
  const files = new Map<string, ExtractedArtifactFile>();
  let fence: {
    char: string;
    len: number;
    path?: string;
    lines: string[];
  } | null = null;

  for (const line of lines) {
    if (!fence) {
      const open = line.match(/^[ \t]{0,3}(`{3,}|~{3,})([^\n]*)$/);
      if (!open) continue;
      const marker = open[1];
      const char = marker[0];
      const info = open[2];
      if (char === "`" && info.includes("`")) continue;
      const rawPath = parseFencePath(info);
      const cleanPath = rawPath ? sanitizeArtifactPath(rawPath) : undefined;
      fence = { char, len: marker.length, path: cleanPath, lines: [] };
      continue;
    }

    const closeMatch = line.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/);
    if (
      closeMatch &&
      closeMatch[1][0] === fence.char &&
      closeMatch[1].length >= fence.len
    ) {
      if (fence.path) {
        const rawContent = fence.lines.join("\n");
        if (rawContent.trim().length > 0) {
          const content = rawContent.slice(0, MAX_FILE_CONTENT_CHARS);
          files.set(fence.path, {
            path: fence.path,
            kind: inferArtifactKind(fence.path),
            content,
          });
        }
      }
      fence = null;
      continue;
    }

    if (fence.path) fence.lines.push(line);
  }

  return Array.from(files.values()).slice(0, MAX_FILES_PER_DELIVERABLE);
}

function slugify(value: string, fallback: string, maxLen: number): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
  return slug || fallback;
}

function buildDeliverablePath(
  department: string,
  task: string,
  projectId: string,
): string {
  const deptSlug = slugify(department, "general", 32);
  const idSuffix =
    projectId
      .slice(0, 8)
      .replace(/[^A-Za-z0-9_-]/g, "") || "project";
  const overhead = `deliverables/${deptSlug}/-${idSuffix}.md`.length;
  const maxTaskLen = Math.max(8, MAX_PATH_LENGTH - overhead);
  const taskSlug = slugify(task, "deliverable", maxTaskLen);
  return `deliverables/${deptSlug}/${taskSlug}-${idSuffix}.md`;
}

function toMeta(row: Record<string, unknown>): CompanyArtifactMeta {
  return {
    id: String(row.id),
    path: String(row.path),
    kind: String(row.kind) as ArtifactKind,
    department: String(row.department),
    author: String(row.author),
    projectId: String(row.project_id),
    goalId: String(row.goal_id),
    revision: Number(row.revision),
    digest: String(row.digest),
    summary: String(row.summary),
    size: Number(row.size),
    createdAt: Number(row.created_at),
  };
}

function applyContentBudget(
  rows: Record<string, unknown>[],
  maxTotalChars: number,
): CompanyArtifact[] {
  const result: CompanyArtifact[] = [];
  let remaining = maxTotalChars;

  for (const row of rows) {
    if (remaining <= 0) break;
    const rawContent = String(row.content);
    let content: string;
    if (rawContent.length <= remaining) {
      content = rawContent;
      remaining -= rawContent.length;
    } else {
      if (result.length > 0 && remaining < MIN_TRAILING_BUDGET) break;
      if (remaining > TRUNCATION_SUFFIX.length) {
        content =
          rawContent.slice(0, remaining - TRUNCATION_SUFFIX.length) +
          TRUNCATION_SUFFIX;
      } else {
        content = rawContent.slice(0, remaining);
      }
      remaining = 0;
    }
    result.push({
      ...toMeta(row),
      content,
    });
  }

  return result;
}

export class CompanyArtifacts {
  constructor(private db: DatabaseSync) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS company_artifacts(
        office TEXT NOT NULL,
        id TEXT NOT NULL,
        path TEXT NOT NULL,
        kind TEXT NOT NULL,
        department TEXT NOT NULL,
        author TEXT NOT NULL,
        project_id TEXT NOT NULL,
        goal_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        digest TEXT NOT NULL,
        summary TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY(office, path)
      );
      CREATE INDEX IF NOT EXISTS company_artifacts_project
        ON company_artifacts(office, project_id);
      CREATE INDEX IF NOT EXISTS company_artifacts_goal
        ON company_artifacts(office, goal_id);
      CREATE INDEX IF NOT EXISTS company_artifacts_created
        ON company_artifacts(office, created_at);
    `);
  }

  mirrorRoot(office: string): string | undefined {
    if (!/^[a-z0-9_-]+$/i.test(office)) return undefined;
    const rows = this.db.prepare("PRAGMA database_list").all() as {
      name?: unknown;
      file?: unknown;
    }[];
    const main = rows.find((r) => String(r.name ?? "") === "main");
    const file = typeof main?.file === "string" ? main.file.trim() : "";
    if (!file || file === ":memory:") return undefined;
    return resolve(join(dirname(file), "artifacts", office));
  }

  saveOne(o: Office, item: SaveArtifactInput): CompanyArtifactMeta | undefined {
    const cleanPath = sanitizeArtifactPath(item.path);
    if (!cleanPath || !item.content || !item.content.trim()) return undefined;
    const summary = (item.summary ?? "").replace(/\s+/g, " ").trim().slice(0, 240);
    try {
      screenNote(cleanPath);
      screenNote(item.content);
      screenNote(summary);
    } catch {
      return undefined;
    }

    const id = randomUUID();
    const goalId = item.goalId ?? "";
    const revision = item.revision ?? 0;
    const digest = hashText(item.content);
    const createdAt = item.createdAt ?? Date.now();

    this.db
      .prepare(
        `INSERT INTO company_artifacts(
          office, id, path, kind, department, author, project_id, goal_id,
          revision, digest, summary, content, created_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(office, path) DO UPDATE SET
          id = excluded.id,
          kind = excluded.kind,
          department = excluded.department,
          author = excluded.author,
          project_id = excluded.project_id,
          goal_id = excluded.goal_id,
          revision = excluded.revision,
          digest = excluded.digest,
          summary = excluded.summary,
          content = excluded.content,
          created_at = excluded.created_at`,
      )
      .run(
        o,
        id,
        cleanPath,
        item.kind,
        item.department,
        item.author,
        item.projectId,
        goalId,
        revision,
        digest,
        summary,
        item.content,
        createdAt,
      );

    const root = this.mirrorRoot(o);
    if (root) {
      try {
        const resolved = resolve(root, cleanPath);
        if (resolved.startsWith(root + sep)) {
          mkdirSync(root, { recursive: true, mode: 0o700 });
          const realRoot = realpathSync(root);
          mkdirSync(dirname(resolved), { recursive: true, mode: 0o700 });
          const realDir = realpathSync(dirname(resolved));
          if (realDir === realRoot || realDir.startsWith(realRoot + sep)) {
            let isSymlink = false;
            try {
              isSymlink = lstatSync(resolved).isSymbolicLink();
            } catch {}
            if (!isSymlink) {
              writeFileSync(resolved, item.content, { encoding: "utf8", mode: 0o600 });
            }
          }
        }
      } catch (err) {
        console.warn(
          "Artifact disk mirror skipped for " + cleanPath + ":",
          err instanceof Error ? err.message.slice(0, 120) : "write error",
        );
      }
    }

    return {
      id,
      path: cleanPath,
      kind: item.kind,
      department: item.department,
      author: item.author,
      projectId: item.projectId,
      goalId,
      revision,
      digest,
      summary,
      size: item.content.length,
      createdAt,
    };
  }

  recordDeliverable(
    o: Office,
    input: DeliverableInput,
  ): CompanyArtifactMeta[] {
    const saved: CompanyArtifactMeta[] = [];
    const createdAt = Date.now();
    const deliverablePath = buildDeliverablePath(
      input.department,
      input.task,
      input.projectId,
    );

    const doc = this.saveOne(o, {
      path: deliverablePath,
      kind: "deliverable",
      department: input.department,
      author: input.author,
      projectId: input.projectId,
      goalId: input.goalId,
      revision: input.revision,
      summary: input.summary,
      content: input.output,
      createdAt,
    });
    if (doc) saved.push(doc);

    const extracted = extractArtifactFiles(input.output);
    for (const file of extracted) {
      const meta = this.saveOne(o, {
        path: file.path,
        kind: file.kind,
        department: input.department,
        author: input.author,
        projectId: input.projectId,
        goalId: input.goalId,
        revision: input.revision,
        summary: input.summary,
        content: file.content,
        createdAt,
      });
      if (meta) saved.push(meta);
    }

    return saved;
  }

  index(o: Office, limit = 15): CompanyArtifactMeta[] {
    const safeLimit = Math.max(0, Math.min(Math.floor(limit), 500));
    if (safeLimit === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT id, path, kind, department, author, project_id, goal_id,
                revision, digest, summary, length(content) AS size, created_at
         FROM company_artifacts
         WHERE office = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(o, safeLimit) as Record<string, unknown>[];
    return rows.map(toMeta);
  }

  forProjects(
    o: Office,
    projectIds: string[],
    maxTotalChars = 12_000,
  ): CompanyArtifact[] {
    const ids = [...new Set(projectIds.filter(Boolean))];
    if (!ids.length || maxTotalChars <= 0) return [];
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT id, path, kind, department, author, project_id, goal_id,
                revision, digest, summary, length(content) AS size, content, created_at
         FROM company_artifacts
         WHERE office = ? AND project_id IN (${placeholders})
         ORDER BY
           CASE kind
             WHEN 'code' THEN 0
             WHEN 'test' THEN 1
             WHEN 'design' THEN 2
             WHEN 'spec' THEN 3
             WHEN 'data' THEN 4
             WHEN 'deliverable' THEN 5
             ELSE 6
           END ASC,
           created_at DESC,
           rowid DESC`,
      )
      .all(o, ...ids) as Record<string, unknown>[];

    return applyContentBudget(rows, maxTotalChars);
  }

  forGoalFiles(
    o: Office,
    goalIds: string[],
    excludeProjectId?: string,
    maxTotalChars = 24_000,
  ): CompanyArtifact[] {
    const ids = [
      ...new Set(
        goalIds
          .map((id) => (typeof id === "string" ? id.trim() : ""))
          .filter(Boolean),
      ),
    ].slice(0, 10);
    if (!ids.length) return [];

    const excludeId =
      typeof excludeProjectId === "string" ? excludeProjectId.trim() : "";
    const placeholders = ids.map(() => "?").join(",");
    const excludeClause = excludeId ? " AND project_id != ?" : "";
    const params: string[] = excludeId ? [o, ...ids, excludeId] : [o, ...ids];

    if (maxTotalChars <= 0) {
      const rows = this.db
        .prepare(
          `SELECT id, path, kind, department, author, project_id, goal_id,
                  revision, digest, summary, length(content) AS size, created_at
           FROM company_artifacts
           WHERE office = ? AND kind != 'deliverable' AND goal_id IN (${placeholders})${excludeClause}
           ORDER BY created_at DESC, rowid DESC
           LIMIT 16`,
        )
        .all(...params) as Record<string, unknown>[];
      return rows.map((row) => ({
        ...toMeta(row),
        content: "",
      }));
    }

    const rows = this.db
      .prepare(
        `SELECT id, path, kind, department, author, project_id, goal_id,
                revision, digest, summary, length(content) AS size, content, created_at
         FROM company_artifacts
         WHERE office = ? AND kind != 'deliverable' AND goal_id IN (${placeholders})${excludeClause}
         ORDER BY created_at DESC, rowid DESC
         LIMIT 16`,
      )
      .all(...params) as Record<string, unknown>[];

    return applyContentBudget(rows, maxTotalChars);
  }

  read(o: Office, path: string): CompanyArtifact | undefined {
    const cleanPath = sanitizeArtifactPath(path);
    if (!cleanPath) return undefined;
    const row = this.db
      .prepare(
        `SELECT id, path, kind, department, author, project_id, goal_id,
                revision, digest, summary, length(content) AS size, content, created_at
         FROM company_artifacts
         WHERE office = ? AND path = ?`,
      )
      .get(o, cleanPath) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      ...toMeta(row),
      content: String(row.content),
    };
  }

  listByPrefix(o: Office, prefix: string, limit = 40): CompanyArtifact[] {
    if (typeof prefix !== "string") return [];
    const safeLimit = Number.isFinite(limit)
      ? Math.max(0, Math.min(Math.floor(limit), MAX_PREFIX_LIMIT))
      : 40;
    if (safeLimit === 0) return [];

    const trimmed = prefix.trim();
    if (/[\x00-\x1f\x7f]/.test(trimmed)) return [];

    let rows: Record<string, unknown>[];
    if (!trimmed) {
      rows = this.db
        .prepare(
          `SELECT id, path, kind, department, author, project_id, goal_id,
                  revision, digest, summary, length(content) AS size, content, created_at
           FROM company_artifacts
           WHERE office = ? AND kind != 'deliverable'
           ORDER BY path ASC
           LIMIT ?`,
        )
        .all(o, safeLimit) as Record<string, unknown>[];
    } else {
      const stripped = trimmed
        .replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "")
        .replace(/^(?:\.\/)+/, "")
        .replace(/\/+$/g, "");
      if (!stripped) return [];
      const cleanPrefix = sanitizeArtifactPath(stripped);
      if (!cleanPrefix) return [];

      const escapedPrefix = cleanPrefix.replace(/[\\%_]/g, "\\$&");
      const pattern = `${escapedPrefix}/%`;
      rows = this.db
        .prepare(
          `SELECT id, path, kind, department, author, project_id, goal_id,
                  revision, digest, summary, length(content) AS size, content, created_at
           FROM company_artifacts
           WHERE office = ? AND kind != 'deliverable' AND path LIKE ? ESCAPE '\\'
           ORDER BY path ASC
           LIMIT ?`,
        )
        .all(o, pattern, safeLimit) as Record<string, unknown>[];
    }

    const result: CompanyArtifact[] = [];
    let totalChars = 0;
    for (const row of rows) {
      const content = String(row.content);
      if (totalChars + content.length > MAX_PREFIX_CONTENT_CHARS) {
        continue;
      }
      totalChars += content.length;
      result.push({
        ...toMeta(row),
        content,
      });
    }
    return result;
  }
}
