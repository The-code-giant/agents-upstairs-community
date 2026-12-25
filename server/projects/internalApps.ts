import type { Office } from "../../src/contracts.ts";
import type { CompanyTools } from "../extensions/companyTools.ts";
import type {
  CompanyArtifactMeta,
  CompanyArtifacts,
} from "./artifacts.ts";
import type {
  ArtifactVerifications,
  VerificationReport,
} from "./artifactVerifier.ts";

export type InternalAppEntry = {
  id: string;
  kind: "web-app" | "crm";
  title: string;
  entry: string;
  department: string;
  author: string;
  status: "verified" | "issues" | "active" | "unverified";
  summary: string;
  fileCount: number;
  updatedAt: number;
};

const MAX_SUMMARY_CHARS = 160;
const MAX_HTML_TITLE_CHARS = 48;

const TITLE_ACRONYMS: Record<string, string> = {
  roi: "ROI",
  crm: "CRM",
  qa: "QA",
  seo: "SEO",
  aeo: "AEO",
  geo: "GEO",
  api: "API",
  ai: "AI",
  ui: "UI",
  ux: "UX",
  kpi: "KPI",
  b2b: "B2B",
  b2c: "B2C",
  saas: "SaaS",
  html: "HTML",
  css: "CSS",
  js: "JS",
  ts: "TS",
  url: "URL",
  sla: "SLA",
};

const GENERIC_PARENT_DIRS = new Set([
  "src",
  "public",
  "dist",
  "build",
  "web",
  "pages",
  "www",
]);

const CRM_STAGE_ORDER = [
  "Research",
  "Qualified",
  "Contacted",
  "Proposal ready",
  "On hold",
  "Closed",
];

function truncateSummary(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= MAX_SUMMARY_CHARS) return clean;
  return clean.slice(0, MAX_SUMMARY_CHARS - 3).trimEnd() + "...";
}

function isHtmlPath(path: string): boolean {
  return /\.html?$/i.test(path.trim());
}

function isIndexHtmlPath(path: string): boolean {
  return /(?:^|\/)index\.html?$/i.test(path.trim());
}

function folderOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx >= 0 ? path.slice(0, idx) : "";
}

function extractHtmlTitle(htmlContent?: string): string {
  if (typeof htmlContent !== "string" || !htmlContent) return "";
  const match = htmlContent.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return "";
  const cleaned = match[1]
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= MAX_HTML_TITLE_CHARS) return cleaned;
  return cleaned.slice(0, MAX_HTML_TITLE_CHARS).trimEnd();
}

export function formatInternalAppTitle(
  entryPath: string,
  htmlContent?: string,
): string {
  const normalized = entryPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+|\/+$/g, "");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length === 0) {
    return extractHtmlTitle(htmlContent) || "Web App";
  }

  const file = parts[parts.length - 1];
  const stem = file.replace(/\.html?$/i, "");

  let source = "";
  if (parts.length === 1) {
    source = /^index$/i.test(stem) ? "" : stem;
  } else {
    const parent = parts[parts.length - 2];
    if (GENERIC_PARENT_DIRS.has(parent.toLowerCase())) {
      if (stem && !/^(?:index|app|main)$/i.test(stem)) {
        source = stem;
      } else if (parts.length >= 3) {
        source = parts[parts.length - 3];
      } else {
        source = parent;
      }
    } else {
      source = parent;
    }
  }

  const words = source
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_/]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (words.length === 0) {
    return extractHtmlTitle(htmlContent) || "Web App";
  }

  return words
    .map((word) => {
      const lower = word.toLowerCase();
      if (Object.hasOwn(TITLE_ACRONYMS, lower)) {
        return TITLE_ACRONYMS[lower];
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

function resolveAppStatus(
  entry: CompanyArtifactMeta,
  relatedFiles: readonly CompanyArtifactMeta[],
  reportsByProject: ReadonlyMap<string, VerificationReport>,
  hasFolder: boolean,
): "verified" | "issues" | "unverified" {
  let chosen = reportsByProject.get(entry.projectId);
  const hasChecks = (r: VerificationReport | undefined): boolean =>
    Boolean(r && (r.passed > 0 || r.failed > 0));

  if (hasFolder) {
    for (const file of relatedFiles) {
      if (!file.projectId || file.projectId === entry.projectId) continue;
      const candidate = reportsByProject.get(file.projectId);
      if (!hasChecks(candidate)) continue;
      if (
        !hasChecks(chosen) ||
        (chosen && candidate && candidate.checkedAt > chosen.checkedAt)
      ) {
        chosen = candidate;
      }
    }
  }

  if (!chosen) return "unverified";
  if (chosen.failed > 0) return "issues";
  if (chosen.ok === true && chosen.passed > 0) return "verified";
  return "unverified";
}

function formatCrmSummary(leads: readonly { stage: string }[]): string {
  if (leads.length === 0) {
    return "Local SQLite CRM ready for staging leads and tracking follow-ups.";
  }

  const counts = new Map<string, number>();
  for (const lead of leads) {
    const stage = lead.stage?.trim() || "Research";
    counts.set(stage, (counts.get(stage) ?? 0) + 1);
  }

  const orderedStages = [
    ...CRM_STAGE_ORDER.filter((s) => counts.has(s)),
    ...[...counts.keys()].filter((s) => !CRM_STAGE_ORDER.includes(s)).sort(),
  ];
  const stageText = orderedStages
    .map((stage) => `${counts.get(stage)} ${stage}`)
    .join(", ");
  const leadLabel = leads.length === 1 ? "lead" : "leads";
  return truncateSummary(`${leads.length} staged ${leadLabel} (${stageText})`);
}

export function listInternalApps(
  o: Office,
  artifacts: CompanyArtifacts,
  verifications: ArtifactVerifications,
  companyTools: CompanyTools,
): InternalAppEntry[] {
  let indexed: CompanyArtifactMeta[] = [];
  try {
    indexed = artifacts.index(o, 80);
  } catch {
    indexed = [];
  }

  const nonDeliverables = indexed.filter((a) => a.kind !== "deliverable");
  const htmlArtifacts = nonDeliverables.filter((a) => isHtmlPath(a.path));

  const htmlByFolder = new Map<string, CompanyArtifactMeta[]>();
  for (const item of htmlArtifacts) {
    const folder = folderOf(item.path);
    const list = htmlByFolder.get(folder);
    if (list) list.push(item);
    else htmlByFolder.set(folder, [item]);
  }

  const entrypoints: {
    entry: CompanyArtifactMeta;
    folder: string;
    relatedFiles: CompanyArtifactMeta[];
  }[] = [];

  for (const [folder, htmlFiles] of htmlByFolder) {
    const relatedFiles = folder
      ? nonDeliverables.filter((a) => a.path.startsWith(folder + "/"))
      : nonDeliverables.filter((a) => !a.path.includes("/"));

    const indexCandidates = htmlFiles.filter((a) => isIndexHtmlPath(a.path));
    if (indexCandidates.length > 0) {
      indexCandidates.sort((a, b) => {
        const aHtml = /\.html$/i.test(a.path) ? 0 : 1;
        const bHtml = /\.html$/i.test(b.path) ? 0 : 1;
        if (aHtml !== bHtml) return aHtml - bHtml;
        return b.createdAt - a.createdAt || a.path.localeCompare(b.path);
      });
      entrypoints.push({
        entry: indexCandidates[0],
        folder,
        relatedFiles: relatedFiles.length ? relatedFiles : [indexCandidates[0]],
      });
    } else {
      for (const htmlFile of htmlFiles) {
        entrypoints.push({
          entry: htmlFile,
          folder,
          relatedFiles: relatedFiles.length ? relatedFiles : [htmlFile],
        });
      }
    }
  }

  const projectIds = new Set<string>();
  for (const item of entrypoints) {
    if (item.entry.projectId) projectIds.add(item.entry.projectId);
    if (item.folder) {
      for (const related of item.relatedFiles) {
        if (related.projectId) projectIds.add(related.projectId);
      }
    }
  }

  const reportsByProject = new Map<string, VerificationReport>();
  if (projectIds.size > 0) {
    try {
      const reports = verifications.forProjects(o, [...projectIds]);
      for (const report of reports) {
        const prev = reportsByProject.get(report.projectId);
        if (!prev || report.checkedAt > prev.checkedAt) {
          reportsByProject.set(report.projectId, report);
        }
      }
    } catch {
      // Treat missing/empty verification storage as unverified.
    }
  }

  const webApps: InternalAppEntry[] = entrypoints.map(
    ({ entry, folder, relatedFiles }) => {
      const fileCount = Math.max(1, relatedFiles.length);
      const updatedAt = folder
        ? relatedFiles.reduce(
            (max, file) => Math.max(max, file.createdAt),
            entry.createdAt,
          )
        : entry.createdAt;
      const status = resolveAppStatus(
        entry,
        relatedFiles,
        reportsByProject,
        Boolean(folder),
      );
      const rawSummary = entry.summary?.trim();
      const isInternalReviewNote = Boolean(
        rawSummary &&
          /^(?:accept(?:ed)?|approve[d]?|source review indicates)\b/i.test(
            rawSummary,
          ),
      );
      const summary =
        rawSummary && !isInternalReviewNote
          ? truncateSummary(rawSummary)
          : `Interactive web app (${fileCount} ${fileCount === 1 ? "file" : "files"})`;

      let title = formatInternalAppTitle(entry.path);
      if (title === "Web App") {
        try {
          const artifact = artifacts.read(o, entry.path);
          if (artifact?.content) {
            title = formatInternalAppTitle(entry.path, artifact.content);
          }
        } catch {
          // Keep generic fallback title if artifact content cannot be read.
        }
      }

      return {
        id: `app:${entry.path}`,
        kind: "web-app",
        title,
        entry: entry.path,
        department: entry.department?.trim() || "Company",
        author: entry.author?.trim() || "Team",
        status,
        summary,
        fileCount,
        updatedAt,
      };
    },
  );

  webApps.sort(
    (a, b) => b.updatedAt - a.updatedAt || a.entry.localeCompare(b.entry),
  );

  const results: InternalAppEntry[] = [...webApps];

  try {
    const toolsView = companyTools.view(o, false);
    if (toolsView && (toolsView.mode === "local" || Boolean(toolsView.createdBy))) {
      const leads = Array.isArray(toolsView.leads) ? toolsView.leads : [];
      const observations = toolsView.research?.results ?? [];
      const updatedAt = observations.reduce(
        (max, obs) => Math.max(max, typeof obs.checked === "number" ? obs.checked : 0),
        0,
      );
      results.push({
        id: "crm:local",
        kind: "crm",
        title: "Local CRM",
        entry: "local-crm",
        department: "Operations",
        author: "Company",
        status: "active",
        summary: formatCrmSummary(leads),
        fileCount: leads.length,
        updatedAt,
      });
    }
  } catch {
    // Never fail if company tools storage is unavailable.
  }

  return results;
}

export function internalAppsForContext(
  apps: readonly InternalAppEntry[],
): {
  id: string;
  kind: "web-app" | "crm";
  title: string;
  entry: string;
  department: string;
  status: string;
  summary: string;
  fileCount: number;
}[] {
  return apps.map(
    ({ id, kind, title, entry, department, status, summary, fileCount }) => ({
      id,
      kind,
      title,
      entry,
      department,
      status,
      summary,
      fileCount,
    }),
  );
}
