import type { Office } from "../../src/contracts.ts";
import type { Conversations } from "../conversation/conversations.ts";
import type { Project } from "../projects/projects.ts";
import { Notebook } from "./notebook.ts";
import { Vault, screenNote } from "../workspace/vault.ts";

export type LearnedMemoryInput = {
  title?: string;
  note?: string;
  scope?: "company" | "department" | "project";
};

export type AutoMemoryResult = {
  notebookId?: string;
  vaultSource?: string;
};

const MAX_NOTEBOOK_NOTES = 200;
const MAX_VAULT_ENTRIES = 150;
const MAX_NOTEBOOK_TEXT = 760;
const MIN_NOTEBOOK_BODY = 10;
const MAX_VAULT_SOURCE = 96;
const MAX_VAULT_TEXT = 1200;
const MAX_DISTILLED_POINTS = 5;
const MAX_POINT_LENGTH = 180;

const BOILERPLATE_PREFIX =
  /^(?:status|date|updated|timestamp|revision|ticket|project|author|owner|ref|files?)\s*:/i;

const GENERIC_HEADING =
  /^(?:status|summary|overview|introduction|intro|conclusion|deliverable|notes|details|background|context|files?|output|result|results|next\s+steps|changes|checklist|verification|appendix)\s*:?$/i;

function cleanInline(value: string): string {
  return value
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripEmphasis(value: string): string {
  return value.replace(/\*\*([^*]+)\*\*/g, "$1").trim();
}

function normalizeForDedup(value: string): string {
  return cleanInline(value).toLowerCase();
}

function truncate(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  if (maxLen <= 1) return value.slice(0, maxLen);
  return value.slice(0, maxLen - 1).trimEnd() + "…";
}

function fitWithSuffix(body: string, suffix: string, maxLen: number): string {
  const cleanBody = cleanInline(body);
  if (!cleanBody) return "";
  const budget = maxLen - suffix.length;
  if (budget <= 0) return suffix.trim().slice(0, maxLen);
  return truncate(cleanBody, budget) + suffix;
}

function stripFencedCodeBlocks(raw: string): string {
  return raw
    .replace(/```[\s\S]*?(?:```|$)/g, "\n")
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, "\n");
}

function distillOutput(raw: string): string[] {
  if (!raw) return [];
  const stripped = stripFencedCodeBlocks(raw);
  const lines = stripped.split(/\r?\n/);

  const structured: string[] = [];
  const fallback: string[] = [];
  const seenStructured = new Set<string>();
  const seenFallback = new Set<string>();

  const pushUnique = (list: string[], seen: Set<string>, text: string) => {
    const cleaned = truncate(stripEmphasis(cleanInline(text)), MAX_POINT_LENGTH);
    if (cleaned.length < 4) return;
    if (/^[_\-*=]{3,}$/.test(cleaned)) return;
    if (BOILERPLATE_PREFIX.test(cleaned)) return;
    if (GENERIC_HEADING.test(cleaned)) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    list.push(cleaned);
  };

  for (const rawLine of lines) {
    const line = cleanInline(rawLine);
    if (!line || /^[_\-*=]{3,}$/.test(line)) continue;

    const heading = line.match(/^#{1,6}\s+(.+?)\s*#*$/);
    if (heading) {
      if (structured.length < MAX_DISTILLED_POINTS) {
        pushUnique(structured, seenStructured, heading[1]);
      }
      continue;
    }

    const bullet = line.match(/^(?:[-*+•]|(?:\d+[.)]))\s+(.+)$/);
    if (bullet) {
      if (structured.length < MAX_DISTILLED_POINTS) {
        pushUnique(structured, seenStructured, bullet[1]);
      }
      continue;
    }

    if (fallback.length < MAX_DISTILLED_POINTS) {
      pushUnique(fallback, seenFallback, line);
    }
  }

  return structured.length ? structured : fallback;
}

function stripLeadSuffix(department: string): string {
  const cleaned = cleanInline(department);
  const idx = cleaned.indexOf(" · ");
  return idx > 0 ? cleaned.slice(0, idx).trim() : cleaned;
}

function resolveDepartmentKey(
  c: Conversations,
  o: Office,
  candidate?: string,
): string | undefined {
  if (!candidate) return undefined;
  const cleaned = cleanInline(candidate);
  if (!cleaned) return undefined;
  const base = stripLeadSuffix(cleaned);
  const variants = base && base !== cleaned ? [cleaned, base] : [cleaned];

  const exactStmt = c.r.db.prepare(
    "SELECT name FROM department_keys WHERE office=? AND name=?",
  );
  const ciStmt = c.r.db.prepare(
    "SELECT name FROM department_keys WHERE office=? AND lower(name)=lower(?)",
  );

  for (const name of variants) {
    const exact = exactStmt.get(o, name) as { name?: string } | undefined;
    if (exact?.name) return exact.name;
    const ci = ciStmt.get(o, name) as { name?: string } | undefined;
    if (ci?.name) return ci.name;
  }
  return undefined;
}

function cleanArtifactPaths(paths?: string[]): string[] {
  if (!paths?.length) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of paths) {
    const cleaned = cleanInline(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
  }
  return result;
}

function buildVaultText(
  outcome: string,
  points: string[],
  artifactPaths: string[],
  safeAuthor: string,
  refTag: string,
): string {
  const footer = `Author: ${safeAuthor} · Ref: ${refTag}`;
  const filesLine = artifactPaths.length
    ? truncate(`Files: ${artifactPaths.slice(0, 6).join(", ")}`, 220)
    : "";

  const tailParts = [filesLine, footer].filter(Boolean);
  const tail = tailParts.join("\n");
  const bodyBudget = MAX_VAULT_TEXT - tail.length - 2;

  const sections: string[] = [];
  if (outcome) sections.push(outcome);
  if (points.length) {
    const bulletLines = points
      .filter((pt) => pt.toLowerCase() !== outcome.toLowerCase())
      .map((pt) => `- ${pt}`);
    if (bulletLines.length) {
      sections.push(`Key takeaways:\n${bulletLines.join("\n")}`);
    }
  }

  if (!sections.length) return "";
  const rawBody = sections.join("\n\n");
  const body =
    bodyBudget > 0 ? truncate(rawBody, bodyBudget) : "";
  if (!body) return "";

  return `${body}\n\n${tail}`;
}

function disambiguateSource(base: string, suffixToken: string): string {
  const suffix = ` (${suffixToken})`;
  const trimmed = base.slice(0, Math.max(1, MAX_VAULT_SOURCE - suffix.length)).trimEnd();
  return `${trimmed}${suffix}`;
}

export function recordProjectLearning(
  c: Conversations,
  o: Office,
  p: Project,
  ticket: Project["tickets"][number],
  input: {
    reason: string;
    department?: string;
    authorName: string;
    artifactPaths?: string[];
    memory?: LearnedMemoryInput;
  },
): AutoMemoryResult {
  if (p.document || p.attachment || p.publicResearch || !p.ongoing?.managerRuns) {
    return {};
  }

  const result: AutoMemoryResult = {};
  const refTag = `[ref:${p.id.slice(0, 8)}]`;
  const safeAuthor = cleanInline(input.authorName || "Team").slice(0, 40) || "Team";
  const points = distillOutput(ticket.output ?? "");
  const cleanPaths = cleanArtifactPaths(input.artifactPaths);
  const cleanReason = cleanInline(input.reason || "");
  const memoryTitle = input.memory?.title ? cleanInline(input.memory.title) : "";
  const memoryNote = input.memory?.note ? cleanInline(input.memory.note) : "";
  const shortTaskTitle = truncate(cleanInline(ticket.task || p.goal || "Project learning"), 56);
  const shortTitle = truncate(memoryTitle || cleanInline(ticket.task || p.goal || "Learning"), 64);

  // 1. Ensure Notebook tables and department_keys are initialized.
  const notebook = new Notebook(c);

  const reportingRow = c.r.db
    .prepare("SELECT department FROM reporting WHERE office=? AND id=?")
    .get(o, ticket.employee) as { department?: string } | undefined;

  const deptName =
    resolveDepartmentKey(c, o, reportingRow?.department) ??
    resolveDepartmentKey(c, o, input.department) ??
    resolveDepartmentKey(c, o, p.ongoing?.department);

  const deptLabel =
    deptName ||
    stripLeadSuffix(reportingRow?.department ?? "") ||
    stripLeadSuffix(input.department ?? "") ||
    stripLeadSuffix(p.ongoing?.department ?? "") ||
    "Team";

  // 2. Write to Company Memory (Notebook -> notebook table).
  const scope: "department" | "project" =
    input.memory?.scope !== "project" && deptName ? "department" : "project";
  const target = scope === "department" ? deptName! : p.id;

  const filesSummary = cleanPaths.length
    ? `Files: ${cleanPaths.slice(0, 4).join(", ")}`
    : "";

  let rawNoteBody = "";
  if (memoryNote.length >= MIN_NOTEBOOK_BODY) {
    rawNoteBody = [
      shortTitle ? `[${shortTitle}] ${memoryNote}` : memoryNote,
      filesSummary,
    ]
      .filter(Boolean)
      .join(" · ");
  } else {
    const distilledParts: string[] = [];
    if (cleanReason) distilledParts.push(cleanReason);
    for (const pt of points) {
      if (pt.toLowerCase() !== cleanReason.toLowerCase()) {
        distilledParts.push(pt);
      }
    }
    if (distilledParts.length) {
      rawNoteBody = [
        shortTitle ? `[${shortTitle}]` : "",
        distilledParts.join(" · "),
        filesSummary,
      ]
        .filter(Boolean)
        .join(" ");
    }
  }

  if (cleanInline(rawNoteBody).length >= MIN_NOTEBOOK_BODY) {
    const noteText = fitWithSuffix(rawNoteBody, ` ${refTag}`, MAX_NOTEBOOK_TEXT);
    const existingNotes = notebook.all(o);
    const normalizedCandidate = normalizeForDedup(noteText);
    const duplicate = existingNotes.some(
      (n) =>
        n.scope === scope &&
        n.target === target &&
        (n.note.includes(refTag) ||
          normalizeForDedup(n.note) === normalizedCandidate),
    );

    if (!duplicate && existingNotes.length < MAX_NOTEBOOK_NOTES) {
      try {
        if (memoryNote) screenNote(memoryNote);
        screenNote(noteText);
        const savedId = notebook.edit(
          o,
          { scope, target, text: noteText },
          `Learned · ${safeAuthor}`,
        );
        if (savedId) result.notebookId = savedId;
      } catch {
        // Blocked by credential screening or invalid destination; fail silently.
      }
    }
  }

  // 3. Write to Knowledge Base (Vault -> knowledge table).
  const vault = new Vault(c.r.lab);
  const outcome = memoryNote || cleanReason;
  const vaultText = buildVaultText(
    outcome,
    points,
    cleanPaths,
    safeAuthor,
    refTag,
  );

  if (vaultText) {
    // Expire stale entries first, then inspect full active set for dedup & cap.
    vault.read(o);
    const existingVault = c.r.lab.db
      .prepare(
        "SELECT id,source,text FROM knowledge WHERE office=? ORDER BY rowid DESC",
      )
      .all(o) as { id: string; source: string; text: string }[];

    const existingForProject = existingVault.find((entry) =>
      entry.text.includes(refTag),
    );

    if (existingForProject) {
      if (existingForProject.text !== vaultText) {
        try {
          screenNote(`${existingForProject.source} ${vaultText}`);
          vault.handle(o, {
            kind: "save",
            previous: existingForProject.id,
            draft: { source: existingForProject.source, text: vaultText },
          });
          result.vaultSource = existingForProject.source;
        } catch {
          // Blocked by credential screening or vault constraint; fail silently.
        }
      }
    } else if (existingVault.length < MAX_VAULT_ENTRIES) {
      let baseSource = memoryTitle
        ? truncate(memoryTitle, MAX_VAULT_SOURCE)
        : shortTaskTitle.toLowerCase().startsWith(`${deptLabel.toLowerCase()}:`)
          ? truncate(shortTaskTitle, MAX_VAULT_SOURCE)
          : truncate(cleanInline(`${deptLabel}: ${shortTaskTitle}`), MAX_VAULT_SOURCE);

      if (!baseSource) {
        baseSource = truncate(`${deptLabel}: Project learning`, MAX_VAULT_SOURCE);
      }

      const usedSources = new Set(
        existingVault.map((entry) => entry.source.toLowerCase()),
      );
      let source = baseSource;
      if (usedSources.has(source.toLowerCase())) {
        source = disambiguateSource(baseSource, p.id.slice(0, 6));
      }
      if (usedSources.has(source.toLowerCase())) {
        source = disambiguateSource(baseSource, p.id.slice(0, 8));
      }

      if (!usedSources.has(source.toLowerCase())) {
        try {
          screenNote(`${source} ${vaultText}`);
          vault.handle(o, {
            kind: "save",
            draft: { source, text: vaultText },
          });
          result.vaultSource = source;
        } catch {
          // Blocked by credential screening or vault constraint; fail silently.
        }
      }
    }
  }

  return result;
}

export function backfillOfficeLearning(
  c: Conversations,
  o: Office,
  limit = 15,
): { savedNotebook: number; savedVault: number } {
  const cap = Math.max(
    0,
    Math.min(Math.floor(Number.isFinite(limit) ? limit : 15), 30),
  );
  if (cap === 0) return { savedNotebook: 0, savedVault: 0 };

  const hasProjects = c.r.db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'",
    )
    .get();
  if (!hasProjects) return { savedNotebook: 0, savedVault: 0 };

  const hasArtifacts = !!c.r.db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='company_artifacts'",
    )
    .get();
  const artifactStmt = hasArtifacts
    ? c.r.db.prepare(
        "SELECT path FROM company_artifacts WHERE office=? AND project_id=? ORDER BY created_at DESC LIMIT 6",
      )
    : undefined;

  const rows = c.r.db
    .prepare(
      "SELECT body FROM projects WHERE office=? AND json_extract(body,'$.state')='Ready' ORDER BY rowid DESC LIMIT ?",
    )
    .all(o, cap) as { body: string }[];

  const roster = c.people(o);
  let savedNotebook = 0;
  let savedVault = 0;

  for (const row of rows) {
    let p: Project;
    try {
      p = JSON.parse(String(row.body)) as Project;
    } catch {
      continue;
    }
    if (
      !p.ongoing?.managerRuns ||
      p.document ||
      p.attachment ||
      p.publicResearch
    ) {
      continue;
    }

    const ticket = [...(p.tickets ?? [])]
      .reverse()
      .find((t) => t.accepted && t.output?.trim());
    if (!ticket) continue;

    const reviewLog = [...(p.log ?? [])]
      .reverse()
      .find(
        (entry) =>
          (entry.kind === "review" || (entry.kind as string) === "finished") &&
          !entry.returned &&
          typeof entry.text === "string" &&
          entry.text.trim().length > 0,
      );
    const reason =
      reviewLog?.text.trim() || p.summary?.trim() || p.goal || "Completed managed project.";

    const authorName =
      roster.find((person) => person.id === ticket.employee)?.name ?? "Team";

    const artifactPaths = artifactStmt
      ? (
          artifactStmt.all(o, p.id) as { path?: string }[]
        )
          .map((r) => String(r.path ?? ""))
          .filter(Boolean)
      : undefined;

    const outcome = recordProjectLearning(c, o, p, ticket, {
      reason,
      department: p.ongoing?.department,
      authorName,
      artifactPaths: artifactPaths?.length ? artifactPaths : undefined,
    });
    if (outcome.notebookId) savedNotebook++;
    if (outcome.vaultSource) savedVault++;
  }

  return { savedNotebook, savedVault };
}
