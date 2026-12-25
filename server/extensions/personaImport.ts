import { parseDocument, isMap, isScalar } from "yaml";
import { boundedJson } from "../runtime/bounded.ts";
import { screenNote } from "../workspace/vault.ts";

const unsafeChars =
  /[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;

export type ImportedPersona = {
  personaId: string;
  source: string;
  name: string;
  remit: string;
  mission: string;
  rules: string;
  metrics: string;
  voice: string;
};

type ParsedGitHubFile = {
  repository: string;
  ref?: string;
  path: string;
};

export function parseGitHubPersonaUrl(input: unknown): ParsedGitHubFile {
  if (typeof input !== "string")
    throw Error("Enter a public GitHub Markdown URL for a persona or agent.");
  const raw = input.trim();
  const blobMatch =
    /^https?:\/\/(?:www\.)?github\.com\/([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9_.-]{0,99})\/blob\/([A-Za-z0-9_.-]+)\/(.+\.md)(?:[?#].*)?$/i.exec(
      raw,
    );
  if (blobMatch) {
    const path = validateMarkdownPath(blobMatch[3]);
    return {
      repository: blobMatch[1].toLowerCase(),
      ref: blobMatch[2],
      path,
    };
  }
  const rawMatch =
    /^https?:\/\/raw\.githubusercontent\.com\/([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9_.-]{0,99})\/([A-Za-z0-9_.-]+)\/(.+\.md)(?:[?#].*)?$/i.exec(
      raw,
    );
  if (rawMatch) {
    const path = validateMarkdownPath(rawMatch[3]);
    return {
      repository: rawMatch[1].toLowerCase(),
      ref: rawMatch[2],
      path,
    };
  }
  const shorthand =
    /^([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9_.-]{0,99}):(.+\.md)$/i.exec(
      raw,
    );
  if (shorthand) {
    const path = validateMarkdownPath(shorthand[2]);
    return {
      repository: shorthand[1].toLowerCase(),
      path,
    };
  }
  throw Error(
    "Paste a public GitHub .md file URL (for example https://github.com/owner/repo/blob/main/agents/personas/growth-marketer.md).",
  );
}

function validateMarkdownPath(path: string): string {
  const clean = path.replace(/^\/+/, "");
  if (
    clean.length > 240 ||
    !clean
      .split("/")
      .every(
        (seg) =>
          /^[A-Za-z0-9_.-]+$/.test(seg) && seg !== "." && seg !== "..",
      )
  )
    throw Error("Invalid GitHub Markdown file path.");
  return clean;
}

function cleanLine(text: string): string {
  return text
    .replaceAll("\r\n", "\n")
    .replace(unsafeChars, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function compact(text: string, maxLen: number): string {
  const normalized = cleanLine(text);
  if (!normalized) return "";
  if (normalized.length <= maxLen) return normalized;
  const cut = normalized.slice(0, maxLen - 3);
  const space = cut.lastIndexOf(" ");
  return (space > maxLen * 0.6 ? cut.slice(0, space) : cut).trimEnd() + "...";
}

function extractBullets(sectionBody: string, maxItems = 5): string {
  const lines = sectionBody.split("\n");
  const picked: string[] = [];
  let inFence = false;
  for (const raw of lines) {
    const t = raw.trim();
    if (t.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !t || /^-{3,}$/.test(t)) continue;
    if (/^([-*+]|\d+[.)])\s+/.test(t)) {
      const cleaned = cleanLine(t.replace(/^([-*+]|\d+[.)])\s+/, ""));
      if (cleaned.length >= 6) picked.push(cleaned);
    } else if (!t.startsWith("#") && picked.length === 0) {
      const cleaned = cleanLine(t);
      if (cleaned.length >= 12) picked.push(cleaned);
    }
    if (picked.length >= maxItems) break;
  }
  return picked.join(" ");
}

export function parsePersonaMarkdown(
  input: string,
  source: string,
): ImportedPersona {
  if (Buffer.byteLength(input) > 65536)
    throw Error("Choose a persona Markdown file under 64 KB.");
  const text = input.replaceAll("\r\n", "\n").trim();
  if (!text) throw Error("Persona file is empty.");
  if (unsafeChars.test(text))
    throw Error("Remove hidden control characters before importing.");
  try {
    screenNote(text);
  } catch {
    throw Error("Remove credentials or secrets from the persona file before importing.");
  }

  let body = text;
  const meta = new Map<string, string>();
  const lines = text.split("\n");
  if (lines[0]?.trim() === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) {
      const header = lines.slice(1, end).join("\n");
      body = lines.slice(end + 1).join("\n").trim();
      try {
        const doc = parseDocument(header, { strict: false });
        if (isMap(doc.contents)) {
          for (const item of doc.contents.items) {
            if (isScalar(item.key) && isScalar(item.value)) {
              const k = String(item.key.value ?? "").trim().toLowerCase();
              const v = String(item.value.value ?? "").trim();
              if (k && v) meta.set(k, v);
            }
          }
        }
      } catch {
        // Non-YAML frontmatter: fall back to body sections cleanly.
      }
    }
  }

  // Split markdown body by level-2 headings (## Heading)
  const sections = new Map<string, string>();
  let currentHeading = "intro";
  let buf: string[] = [];
  for (const line of body.split("\n")) {
    const h2 = /^##\s+(.+)$/.exec(line.trim());
    if (h2) {
      sections.set(currentHeading, buf.join("\n").trim());
      currentHeading = cleanLine(h2[1]).toLowerCase();
      buf = [];
    } else {
      buf.push(line);
    }
  }
  sections.set(currentHeading, buf.join("\n").trim());

  const findSection = (pattern: RegExp) => {
    for (const [heading, content] of sections) {
      if (pattern.test(heading) && content) return content;
    }
    return "";
  };

  const fallbackName =
    source
      .split("/")
      .at(-1)
      ?.replace(/\.md$/i, "")
      .replace(/^cs-/, "")
      .replace(/[-_]+/g, " ")
      .trim() || "Imported persona";
  const name = compact(meta.get("name") || fallbackName, 60);

  const identitySec = findSection(/identity|role|purpose|overview|about|intro/);
  const missionSec = findSection(/mission|purpose|capabilities|workflow|focus/);
  const rulesSec = findSection(/rule|guardrail|constraint|boundary|anti-pattern|principle/);
  const metricsSec = findSection(/metric|success|outcome|kpi|deliverable/);
  const voiceSec = findSection(/communication|voice|style|tone|personality/);

  const rawRemit =
    meta.get("description") ||
    extractBullets(identitySec, 3) ||
    extractBullets(body, 3);
  const rawMission =
    extractBullets(missionSec, 4) ||
    extractBullets(identitySec, 3) ||
    rawRemit;
  const rawRules =
    extractBullets(rulesSec, 4) ||
    "Verify claims against real evidence, respect company approval boundaries, and flag gaps clearly.";
  const rawMetrics =
    extractBullets(metricsSec, 3) ||
    "Evidence-backed, usable deliverables aligned with the assignment brief.";
  const rawVoice =
    meta.get("vibe") ||
    extractBullets(voiceSec, 2) ||
    "Direct, practical, and evidence-led.";

  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);

  return {
    personaId: slug ? "imported:" + slug : "custom",
    source,
    name,
    remit: compact(rawRemit, 360) || "Own specialist assignments with verified evidence.",
    mission: compact(rawMission, 420),
    rules: compact(rawRules, 480),
    metrics: compact(rawMetrics, 280),
    voice: compact(rawVoice, 180) || "Direct, practical, and evidence-led.",
  };
}

type Transport = (url: string, init: RequestInit) => Promise<Response>;

export async function importPersonaFromGitHub(
  input: unknown,
  transport: Transport = fetch,
): Promise<ImportedPersona> {
  const parsed = parseGitHubPersonaUrl(input);
  const query = parsed.ref ? "?ref=" + encodeURIComponent(parsed.ref) : "";
  const url =
    "https://api.github.com/repos/" +
    parsed.repository +
    "/contents/" +
    parsed.path
      .split("/")
      .map(encodeURIComponent)
      .join("/") +
    query;
  let res: Response;
  try {
    res = await transport(url, {
      method: "GET",
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(15000),
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "AgentsUpstairs-Community",
      },
    });
  } catch {
    throw Error("Could not reach GitHub. Check your connection and try again.");
  }
  if (res.status !== 200 || res.redirected) {
    void res.body?.cancel().catch(() => {});
    throw Error(
      "Could not load persona from GitHub (" +
        res.status +
        "). Verify the public repository and .md file path.",
    );
  }
  const data = (await boundedJson(res, 256 * 1024)) as {
    type?: string;
    encoding?: string;
    content?: string;
    size?: number;
  };
  if (
    data?.type !== "file" ||
    data.encoding !== "base64" ||
    typeof data.content !== "string"
  )
    throw Error("Expected a Markdown file in that GitHub repository.");
  const bytes = Buffer.from(data.content, "base64");
  if (bytes.length > 65536)
    throw Error("Choose a persona Markdown file under 64 KB.");
  const markdown = new TextDecoder("utf8", { fatal: true }).decode(bytes);
  return parsePersonaMarkdown(
    markdown,
    parsed.repository + "/" + parsed.path,
  );
}
