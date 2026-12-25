import { parseDocument, LineCounter, isMap, isScalar, isNode } from "yaml";
import { screenNote } from "../workspace/vault.ts";

const hidden =
  /[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]|<!--/;
const supported = new Set([
  "name",
  "description",
  "license",
  "compatibility",
  "allowed-tools",
  "metadata",
]);
export function parseSkillFile(input: string, path = "SKILL.md") {
  function fail(line: number, reason: string): never {
    throw Error(path + ":" + line + " · " + reason);
  }
  if (Buffer.byteLength(input) > 65536) fail(1, "Choose a file up to 64 KB.");
  const text = input.replaceAll("\r\n", "\n");
  const lines = text.split("\n");
  function check(value: string, line: number) {
    if (hidden.test(value))
      fail(line, "Remove hidden characters or HTML comments.");
    try {
      screenNote(value);
    } catch {
      fail(line, "Remove credentials before importing.");
    }
  }
  lines.forEach((s, i) => check(s, i + 1));
  check(text, 1);
  if (lines[0] !== "---") fail(1, "Start the file with --- on its own line.");
  const end = lines.indexOf("---", 1);
  if (end < 0)
    fail(lines.length, "Close the metadata with --- on its own line.");
  const header = lines.slice(1, end).join("\n");
  if (header.length > 8192) fail(2, "Keep metadata within 8192 characters.");
  const counter = new LineCounter();
  const parse = () =>
    parseDocument(header, {
      lineCounter: counter,
      strict: true,
      uniqueKeys: true,
      prettyErrors: false,
      resolveKnownTags: false,
    });
  let doc: ReturnType<typeof parse>;
  try {
    doc = parse();
  } catch {
    return fail(2, "Simplify the YAML metadata.");
  }
  const issue = doc.errors[0] ?? doc.warnings[0];
  if (issue)
    fail(
      counter.linePos(issue.pos[0]).line + 1,
      issue.code === "DUPLICATE_KEY"
        ? "Remove the duplicate field."
        : "Check YAML syntax and remove custom tags.",
    );
  const root = doc.contents;
  if (!isMap(root) || root.tag || root.anchor)
    return fail(2, "Use a mapping with name and description.");
  const at = (node: unknown) =>
    isNode(node) && node.range ? counter.linePos(node.range[0]).line + 1 : 2;
  const scalar = (node: unknown, line: number) => {
    if (
      !isScalar(node) ||
      node.tag ||
      node.anchor ||
      typeof node.value !== "string" ||
      !node.value.trim()
    )
      return fail(line, "Use nonempty text. Quote numbers or special values.");
    check(node.value, line);
    return node.value;
  };
  const fields = new Map<string, string>();
  const metadata: [string, string][] = [];
  for (const { key, value } of root.items) {
    const line = at(key);
    const field = scalar(key, line);
    if (!supported.has(field))
      fail(line, "Unsupported field. Put extra text fields under metadata.");
    if (field === "metadata") {
      if (!isMap(value) || value.tag || value.anchor)
        return fail(line, "Use a simple text mapping for metadata.");
      for (const entry of value.items)
        metadata.push([
          scalar(entry.key, at(entry.key)),
          scalar(entry.value, at(entry.key)),
        ]);
      continue;
    }
    const raw = scalar(value, line);
    if (field === "name") {
      if (!/^[a-z][a-z0-9-]{1,44}[a-z0-9]$/.test(raw) || raw.includes("--"))
        fail(
          line,
          "Agents Upstairs names need 3–46 lowercase letters, digits or single hyphens. Start with a letter and end with a letter or digit.",
        );
      if (path.includes("/") && path.split("/").at(-2) !== raw)
        fail(line, "The name must match the skill folder.");
    }
    if (field === "description" && Array.from(raw.trim()).length > 1024)
      fail(line, "Shorten description to 1024 characters.");
    if (field === "compatibility" && Array.from(raw.trim()).length > 500)
      fail(line, "Shorten compatibility to 500 characters.");
    fields.set(field, raw.trim());
  }
  const id = fields.get("name") ?? fail(end + 1, "Add a name above this line.");
  const description =
    fields.get("description") ??
    fail(end + 1, "Add a description above this line.");
  const body = lines
    .slice(end + 1)
    .join("\n")
    .trim();
  if (!body) fail(end + 2, "Include instructions after the metadata.");
  const title = description.replace(/\s+/g, " ");
  return {
    id,
    body,
    title: title.length > 70 ? id : title,
    details: {
      description,
      license: fields.get("license"),
      compatibility: fields.get("compatibility"),
      tools: fields.get("allowed-tools"),
      metadata,
    },
  };
}
export type SkillDetails = ReturnType<typeof parseSkillFile>["details"];

const stripChecklistUnsafe = (s: string) =>
  s
    .replaceAll("\r\n", "\n")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, "")
    .replace(/^[ \t]*-{3,}[ \t]*$/gm, "")
    .trim();

export function distillSkillChecklist(
  description: string,
  body: string,
  maxLen = 900,
): string {
  const cleanBody = stripChecklistUnsafe(body);
  if (cleanBody && cleanBody.length <= maxLen) return cleanBody;

  const summary = stripChecklistUnsafe(description).replace(/\s+/g, " ");
  const lines = cleanBody.split("\n");
  const points: string[] = [];
  let inFence = false;
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed) continue;
    if (/^#{1,4}\s+/.test(trimmed)) {
      const heading = trimmed.replace(/^#{1,4}\s+/, "").replace(/[*_`]/g, "").trim();
      if (heading && heading.length <= 90) points.push(heading + ":");
      continue;
    }
    if (/^([-*+]|\d+[.)])\s+/.test(trimmed)) {
      const item = trimmed
        .replace(/^([-*+]|\d+[.)])\s+/, "")
        .replace(/[*_`]/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (item && item.length >= 8) {
        points.push("- " + (item.length > 140 ? item.slice(0, 137).trimEnd() + "..." : item));
      }
    }
  }

  let out = summary;
  for (const pt of points) {
    const candidate = out ? out + "\n" + pt : pt;
    if (candidate.length > maxLen) break;
    out = candidate;
  }

  if (!out) out = cleanBody;
  if (out.length > maxLen) {
    const cut = out.slice(0, maxLen - 3);
    const space = cut.lastIndexOf(" ");
    out = (space > maxLen * 0.6 ? cut.slice(0, space) : cut).trimEnd() + "...";
  }
  return out || "Follow the pinned skill guidelines.";
}
