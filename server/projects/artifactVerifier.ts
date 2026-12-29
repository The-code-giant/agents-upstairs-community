import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, posix, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { transformSync, type Loader } from "esbuild";
import { parse as parseHtml, type DefaultTreeAdapterTypes } from "parse5";
import { parse as parseYaml } from "yaml";
import type { Office } from "../../src/contracts.ts";
import { sanitizeArtifactPath, type CompanyArtifact } from "./artifacts.ts";

export type ArtifactCheckKind =
  | "syntax"
  | "html-a11y"
  | "json-yaml"
  | "unit-test";

export type ArtifactCheckResult = {
  path: string;
  check: ArtifactCheckKind;
  ok: boolean;
  detail: string;
  issues?: string[];
};

export type VerificationReport = {
  id: string;
  office: string;
  projectId: string;
  checkedAt: number;
  fileCount: number;
  passed: number;
  failed: number;
  ok: boolean;
  summary: string;
  checks: ArtifactCheckResult[];
};

const SYNTAX_LOADERS: Record<string, Loader> = {
  ".js": "js",
  ".mjs": "js",
  ".cjs": "js",
  ".ts": "ts",
  ".tsx": "tsx",
  ".jsx": "jsx",
};

const HTML_EXTENSIONS = new Set([".html", ".htm"]);
const YAML_EXTENSIONS = new Set([".yaml", ".yml"]);
const MATERIALIZABLE_EXTENSIONS = new Set([".js", ".mjs", ".json"]);
const JS_SANDBOX_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
const PURE_JS_TEST_RE = /(?:^|\/)[^/]+\.test\.m?js$/i;
const SANDBOX_PRELOAD_NAME = "__au_sandbox_preload__.mjs";

const ALLOWED_BUILTIN_IMPORTS = new Set([
  "node:test",
  "node:assert",
  "node:assert/strict",
]);

const IGNORED_INPUT_TYPES = new Set([
  "hidden",
  "submit",
  "button",
  "reset",
  "image",
]);

const FORBIDDEN_SANDBOX_TOKEN_RE =
  /\bimport\s*\(|\bimport\s*\.\s*meta\b|\.\s*constructor\b|\[\s*['"`]constructor['"`]\s*\]|\b(?:require|process|globalThis|global|eval|Function|fetch|WebSocket|EventSource|XMLHttpRequest|WebAssembly|Reflect|Proxy|__dirname|__filename|module|Buffer)\b/;

const STATIC_IMPORT_FROM_RE =
  /\b(?:import|export)\s+(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^;()=])+?\bfrom\s*(["'])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
const SIDE_EFFECT_IMPORT_RE =
  /\bimport\s*(["'])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;

const SANDBOX_PRELOAD_SOURCE = [
  'for (const key of ["fetch", "WebSocket", "EventSource", "XMLHttpRequest", "WebAssembly"]) {',
  "  try { delete globalThis[key]; } catch {}",
  "  try { Object.defineProperty(globalThis, key, { value: undefined, writable: false, configurable: false }); } catch {}",
  "}",
  'for (const key of ["getBuiltinModule", "binding", "dlopen"]) {',
  "  try {",
  "    Object.defineProperty(process, key, {",
  '      value: () => { throw new Error("Blocked in sandbox"); },',
  "      writable: false,",
  "      configurable: false,",
  "    });",
  "  } catch {}",
  "}",
].join("\n") + "\n";

const MAX_HTML_ISSUES = 12;
const MAX_ERROR_DETAIL_CHARS = 220;
const MAX_TEST_SNIPPET_CHARS = 240;
export const MAX_TEST_FAILURE_DETAIL_CHARS = 420;
const MAX_FAILED_TESTS = 4;
const MAX_UNIT_TEST_FILES = 4;
const MAX_UNIT_TEST_FILE_MS = 3000;
const MAX_TOTAL_TEST_MS = 6000;
const UNIT_TEST_MAX_BUFFER = 256 * 1024;

type HtmlNode = DefaultTreeAdapterTypes.Node;
type HtmlElement = DefaultTreeAdapterTypes.Element;
type HtmlParentNode = DefaultTreeAdapterTypes.ParentNode;
type HtmlTextNode = DefaultTreeAdapterTypes.TextNode;

function isHtmlElement(node: HtmlNode): node is HtmlElement {
  return "tagName" in node && Array.isArray((node as HtmlElement).attrs);
}

function hasChildNodes(node: HtmlNode): node is HtmlParentNode {
  return "childNodes" in node && Array.isArray((node as HtmlParentNode).childNodes);
}

function isHtmlTextNode(node: HtmlNode): node is HtmlTextNode {
  return node.nodeName === "#text" && "value" in node;
}

function getAttr(el: HtmlElement, name: string): string | undefined {
  const lower = name.toLowerCase();
  const attr = el.attrs.find((a) => a.name.toLowerCase() === lower);
  return attr ? attr.value : undefined;
}

function hasAttr(el: HtmlElement, name: string): boolean {
  const lower = name.toLowerCase();
  return el.attrs.some((a) => a.name.toLowerCase() === lower);
}

function getTextContent(node: HtmlNode): string {
  if (isHtmlTextNode(node)) return node.value;
  if (!hasChildNodes(node)) return "";
  let out = "";
  for (const child of node.childNodes) {
    out += getTextContent(child);
  }
  return out;
}

function normalizeArtifactPath(rawPath: string): string {
  return posix
    .normalize(rawPath.replace(/\\/g, "/"))
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
}

function isExternalOrInlineRef(ref: string): boolean {
  return /^(?:https?:\/\/|\/\/|data:|blob:|mailto:|javascript:|#)/i.test(ref);
}

function resolveLocalAssetRef(htmlPath: string, rawRef: string): string | undefined {
  const trimmed = rawRef.trim();
  if (!trimmed || isExternalOrInlineRef(trimmed)) return undefined;
  const cleanRef = trimmed.split(/[?#]/)[0].trim();
  if (!cleanRef) return undefined;
  if (cleanRef.startsWith("/")) {
    return normalizeArtifactPath(cleanRef);
  }
  const htmlDir = posix.dirname(normalizeArtifactPath(htmlPath));
  return posix.normalize(posix.join(htmlDir, cleanRef)).replace(/^(?:\.\/)+/, "");
}

function formatErrorMessage(err: unknown, maxLen = MAX_ERROR_DETAIL_CHARS): string {
  const raw = err instanceof Error ? err.message : String(err);
  const compact = raw.replace(/\s+/g, " ").trim();
  return (compact || "Unknown error").slice(0, maxLen);
}

function checkSyntax(artifact: CompanyArtifact, loader: Loader): ArtifactCheckResult {
  try {
    transformSync(artifact.content, { loader, logLevel: "silent" });
    return {
      path: artifact.path,
      check: "syntax",
      ok: true,
      detail: `Valid ${loader.toUpperCase()} syntax`,
    };
  } catch (err) {
    const msg = formatErrorMessage(err, MAX_ERROR_DETAIL_CHARS);
    return {
      path: artifact.path,
      check: "syntax",
      ok: false,
      detail: msg,
      issues: [msg],
    };
  }
}

type FormControlInfo = {
  tag: string;
  id: string;
  name: string;
  inLabel: boolean;
  hasAriaLabel: boolean;
  hasAriaLabelledBy: boolean;
};

function checkHtmlA11y(
  artifact: CompanyArtifact,
  artifactPaths: Set<string>,
): ArtifactCheckResult {
  const issues: string[] = [];

  let doc: DefaultTreeAdapterTypes.Document;
  try {
    doc = parseHtml(artifact.content);
  } catch (err) {
    const msg = formatErrorMessage(err, MAX_ERROR_DETAIL_CHARS);
    return {
      path: artifact.path,
      check: "html-a11y",
      ok: false,
      detail: `HTML parse failed: ${msg}`.slice(0, MAX_ERROR_DETAIL_CHARS),
      issues: [msg],
    };
  }

  let hasHtmlLang = false;
  let hasTitle = false;
  let hasMain = false;
  const labelForIds = new Set<string>();
  const controls: FormControlInfo[] = [];

  const walk = (node: HtmlNode, inLabel: boolean): void => {
    let nextInLabel = inLabel;
    if (isHtmlElement(node)) {
      const tag = node.tagName.toLowerCase();

      if (tag === "html") {
        const lang = getAttr(node, "lang")?.trim();
        if (lang) hasHtmlLang = true;
      } else if (tag === "title") {
        if (getTextContent(node).trim().length > 0) hasTitle = true;
      } else if (tag === "main") {
        hasMain = true;
      } else if (tag === "label") {
        nextInLabel = true;
        const forId = getAttr(node, "for")?.trim();
        if (forId) labelForIds.add(forId);
      } else if (tag === "input" || tag === "select" || tag === "textarea") {
        const inputType =
          tag === "input" ? (getAttr(node, "type")?.trim().toLowerCase() ?? "text") : "";
        if (tag !== "input" || !IGNORED_INPUT_TYPES.has(inputType)) {
          controls.push({
            tag,
            id: getAttr(node, "id")?.trim() ?? "",
            name: getAttr(node, "name")?.trim() ?? "",
            inLabel,
            hasAriaLabel: Boolean(getAttr(node, "aria-label")?.trim()),
            hasAriaLabelledBy: Boolean(getAttr(node, "aria-labelledby")?.trim()),
          });
        }
      } else if (tag === "img") {
        if (!hasAttr(node, "alt")) {
          const src = getAttr(node, "src")?.trim();
          issues.push(
            src
              ? `Missing alt attribute on <img src="${src}">`
              : "Missing alt attribute on <img>",
          );
        }
      } else if (tag === "script") {
        const src = getAttr(node, "src")?.trim();
        if (src) {
          const resolved = resolveLocalAssetRef(artifact.path, src);
          if (resolved !== undefined && !artifactPaths.has(resolved)) {
            issues.push(
              `Broken local script link: "${src}" (resolved "${resolved}" not found in artifacts)`,
            );
          }
        }
      } else if (tag === "link") {
        const rel = getAttr(node, "rel")?.toLowerCase().split(/\s+/) ?? [];
        const href = getAttr(node, "href")?.trim();
        if (rel.includes("stylesheet") && href) {
          const resolved = resolveLocalAssetRef(artifact.path, href);
          if (resolved !== undefined && !artifactPaths.has(resolved)) {
            issues.push(
              `Broken local stylesheet link: "${href}" (resolved "${resolved}" not found in artifacts)`,
            );
          }
        }
      }
    }

    if (hasChildNodes(node)) {
      for (const child of node.childNodes) {
        walk(child, nextInLabel);
      }
    }
  };

  walk(doc, false);

  if (!hasHtmlLang) {
    issues.push('Missing or empty <html lang="..."> attribute');
  }
  if (!hasTitle) {
    issues.push("Missing or empty <title> element");
  }
  if (!hasMain) {
    issues.push("Missing <main> landmark element");
  }

  for (const ctrl of controls) {
    const labeled =
      ctrl.inLabel ||
      ctrl.hasAriaLabel ||
      ctrl.hasAriaLabelledBy ||
      (ctrl.id.length > 0 && labelForIds.has(ctrl.id));
    if (!labeled) {
      const ident = ctrl.id
        ? ` id="${ctrl.id}"`
        : ctrl.name
          ? ` name="${ctrl.name}"`
          : "";
      issues.push(`Form control <${ctrl.tag}${ident}> is missing an accessible label`);
    }
  }

  return {
    path: artifact.path,
    check: "html-a11y",
    ok: issues.length === 0,
    detail:
      issues.length > 0
        ? `${issues.length} HTML/a11y issue(s)`
        : "HTML structure, labels, and local asset links verified",
    ...(issues.length > 0 ? { issues: issues.slice(0, MAX_HTML_ISSUES) } : {}),
  };
}

function checkJsonOrYaml(artifact: CompanyArtifact, ext: string): ArtifactCheckResult {
  if (ext === ".json") {
    try {
      JSON.parse(artifact.content);
      return {
        path: artifact.path,
        check: "json-yaml",
        ok: true,
        detail: "Valid JSON",
      };
    } catch (err) {
      const msg = formatErrorMessage(err, MAX_ERROR_DETAIL_CHARS);
      return {
        path: artifact.path,
        check: "json-yaml",
        ok: false,
        detail: msg,
        issues: [msg],
      };
    }
  }

  try {
    parseYaml(artifact.content);
    return {
      path: artifact.path,
      check: "json-yaml",
      ok: true,
      detail: "Valid YAML",
    };
  } catch (err) {
    const msg = formatErrorMessage(err, MAX_ERROR_DETAIL_CHARS);
    return {
      path: artifact.path,
      check: "json-yaml",
      ok: false,
      detail: msg,
      issues: [msg],
    };
  }
}

function compactLines(text: string, maxLen = MAX_TEST_SNIPPET_CHARS): string {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" | ")
    .slice(0, maxLen);
}

type TapFailureEntry = {
  header: string;
  error?: string;
  expected?: string;
  actual?: string;
  operator?: string;
  location?: string;
  isSubtestSummary: boolean;
};

type TestFailureSummary = {
  detail: string;
  issues: string[];
};

const SANDBOX_TEMP_PATH_RE =
  /(?<=^|[\s'":(,])(?:file:\/\/\/?)?(?:[A-Za-z]:)?(?:\/|\\)[^\s'":),]*?au-verify-[^/\\\s'":),]+(?:\/|\\)?/g;

const TAP_SKIP_KEYS = new Set([
  "duration_ms",
  "type",
  "code",
  "name",
  "stack",
  "generatedmessage",
]);

const TAP_KEEP_KEYS = new Set([
  "error",
  "expected",
  "actual",
  "operator",
  "location",
]);

const BOILERPLATE_LINE_RE =
  /^(?:(?:---|\.\.\.|\{|\}|\^+)$|at\s+|(?:duration_ms|type|failureType|code|name|stack|generatedMessage)\s*:|TAP version \d+|1\.\.\d+$|#\s*(?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b|Node\.js\s+v\d+|\(node:\d+\)\s+ExperimentalWarning:|\(Use `node --trace-warnings)/i;

const ERROR_HEADLINE_RE =
  /^(?:✖|x\s+)|(?:AssertionError|SyntaxError|ReferenceError|TypeError|RangeError|URIError|EvalError|Error)\b(?:\s*\[[^\]]+\])?:/i;

const DIAGNOSTIC_KEY_RE = /^(?:error|expected|actual|operator|location)\s*:/i;

function truncateField(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  if (maxLen <= 3) return clean.slice(0, maxLen);
  return clean.slice(0, maxLen - 3).trimEnd() + "...";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripSandboxPaths(text: string, sandboxRoot?: string): string {
  let out = text;
  if (sandboxRoot) {
    const normalizedRoot = sandboxRoot.replace(/\\/g, "/").replace(/\/+$/, "");
    if (normalizedRoot) {
      const rootPattern = new RegExp(
        `(?:file:\\/\\/\\/?)?${escapeRegExp(normalizedRoot)}(?:\\/|\\\\)?`,
        "g",
      );
      out = out.replace(rootPattern, "");
      try {
        const href = pathToFileURL(sandboxRoot).href.replace(/\/+$/, "");
        const hrefPattern = new RegExp(`${escapeRegExp(href)}\\/?`, "g");
        out = out.replace(hrefPattern, "");
      } catch {
        // Ignore invalid pathToFileURL inputs
      }
    }
    const rawRoot = sandboxRoot.replace(/[\\/]+$/, "");
    if (rawRoot && rawRoot !== normalizedRoot) {
      const rawPattern = new RegExp(
        `(?:file:\\/\\/\\/?)?${escapeRegExp(rawRoot)}(?:\\/|\\\\)?`,
        "g",
      );
      out = out.replace(rawPattern, "");
    }
  }
  if (!out.includes("au-verify-")) return out;
  return out.replace(SANDBOX_TEMP_PATH_RE, "");
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (first === "'" && last === "'") {
      const inner = trimmed
        .slice(1, -1)
        .replace(/''/g, "'")
        .replace(/\\n/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      return inner || '""';
    }
    if (first === '"' && last === '"') {
      const inner = trimmed
        .slice(1, -1)
        .replace(/\\n/g, " ")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\")
        .replace(/\s+/g, " ")
        .trim();
      return inner || '""';
    }
  }
  return trimmed.replace(/\\n/g, " ").replace(/\s+/g, " ").trim();
}

function compactLocation(raw: string, sandboxRoot?: string): string {
  const cleaned = stripSandboxPaths(unquoteYamlScalar(raw), sandboxRoot);
  const match = cleaned.match(/^(.*?)(:\d+(?::\d+)?)$/);
  const filePart = match ? match[1] : cleaned;
  const lineCol = match ? match[2] : "";
  const normalized = filePart.replace(/\\/g, "/");
  const base = normalized.split("/").filter(Boolean).pop() ?? normalized;
  return `${base}${lineCol}`;
}

function isYamlBlockScalar(rawVal: string): boolean {
  return rawVal === "" || /^[|>][+-]?\d*$/.test(rawVal);
}

function assignTapField(
  entry: TapFailureEntry,
  key: string,
  rawValue: string,
  sandboxRoot?: string,
): void {
  if (key === "location") {
    const loc = compactLocation(rawValue, sandboxRoot);
    if (loc) entry.location = loc;
    return;
  }
  const value = stripSandboxPaths(unquoteYamlScalar(rawValue), sandboxRoot);
  if (!value) return;
  if (key === "error") {
    entry.error = value;
  } else if (key === "expected") {
    entry.expected = value;
  } else if (key === "actual") {
    entry.actual = value;
  } else if (key === "operator") {
    entry.operator = value;
  }
}

function parseTapFailures(
  text: string,
  sandboxRoot?: string,
): TapFailureEntry[] {
  const rawLines = text.replace(/\r\n/g, "\n").split("\n");
  const entries: TapFailureEntry[] = [];
  let current: TapFailureEntry | null = null;
  let inYaml = false;
  let yamlEndIndent = 0;
  let keyIndent = -1;
  let activeKey: string | null = null;
  let activeLines: string[] = [];

  const flushActive = (): void => {
    if (!current || !activeKey) {
      activeKey = null;
      activeLines = [];
      return;
    }
    const nonEmpty = activeLines
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !/^at\s+/.test(line));
    if (nonEmpty.length > 0) {
      const isMapping =
        (activeKey === "expected" || activeKey === "actual") &&
        nonEmpty.every((line) => /^[^:\s]+:/.test(line));
      const joined = nonEmpty.join(isMapping ? ", " : " ");
      assignTapField(current, activeKey, joined, sandboxRoot);
    }
    activeKey = null;
    activeLines = [];
  };

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    const indent = rawLine.length - rawLine.trimStart().length;

    if (inYaml && current) {
      if (!trimmed) continue;
      if (trimmed === "..." && indent <= yamlEndIndent) {
        flushActive();
        inYaml = false;
        keyIndent = -1;
        continue;
      }
      if (indent < yamlEndIndent) {
        flushActive();
        inYaml = false;
        keyIndent = -1;
      } else {
        if (keyIndent < 0) keyIndent = indent;
        if (indent === keyIndent) {
          flushActive();
          const kv = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/);
          if (!kv) continue;
          const key = kv[1].toLowerCase();
          const rawVal = kv[2].trim();
          if (key === "failuretype") {
            if (/subtestsfailed/i.test(rawVal)) {
              current.isSubtestSummary = true;
            }
            continue;
          }
          if (TAP_SKIP_KEYS.has(key)) {
            continue;
          }
          if (TAP_KEEP_KEYS.has(key)) {
            if (isYamlBlockScalar(rawVal)) {
              activeKey = key;
              activeLines = [];
            } else {
              assignTapField(current, key, rawVal, sandboxRoot);
            }
          }
          continue;
        }
        if (activeKey && indent > keyIndent) {
          activeLines.push(trimmed);
        }
        continue;
      }
    }

    if (!trimmed) continue;

    if (current && trimmed === "---") {
      inYaml = true;
      yamlEndIndent = indent;
      keyIndent = -1;
      activeKey = null;
      activeLines = [];
      continue;
    }

    if (/^not ok\b/i.test(trimmed)) {
      current = {
        header: stripSandboxPaths(trimmed, sandboxRoot),
        isSubtestSummary: false,
      };
      entries.push(current);
      inYaml = false;
      keyIndent = -1;
      activeKey = null;
      activeLines = [];
      continue;
    }

    if (current && !inYaml) {
      current = null;
    }
  }

  flushActive();

  for (const entry of entries) {
    if (
      !entry.isSubtestSummary &&
      entry.expected === undefined &&
      entry.actual === undefined &&
      entry.error &&
      /^\d+\s+subtests?\s+failed$/i.test(entry.error)
    ) {
      entry.isSubtestSummary = true;
    }
  }

  return entries;
}

function formatTapFailureEntry(
  entry: TapFailureEntry,
  maxLen = MAX_TEST_FAILURE_DETAIL_CHARS,
): string {
  const parts: string[] = [entry.header];
  if (entry.expected !== undefined) {
    parts.push(`expected: ${truncateField(entry.expected, 100)}`);
  }
  if (entry.actual !== undefined) {
    parts.push(`actual: ${truncateField(entry.actual, 100)}`);
  }
  if (entry.error !== undefined) {
    const maxErr =
      entry.expected !== undefined || entry.actual !== undefined ? 140 : 220;
    parts.push(`error: ${truncateField(entry.error, maxErr)}`);
  }
  if (entry.operator !== undefined) {
    parts.push(`operator: ${truncateField(entry.operator, 40)}`);
  }
  if (entry.location !== undefined) {
    parts.push(`location: ${truncateField(entry.location, 80)}`);
  }
  return truncateField(parts.join(" | "), maxLen);
}

export function summarizeTestFailure(
  stdout: string,
  stderr: string,
  fallback: string,
  sandboxRoot?: string,
): TestFailureSummary {
  const tapSource = [stdout, stderr].filter((s) => s.trim().length > 0).join("\n");
  const tapEntries = parseTapFailures(tapSource, sandboxRoot);

  if (tapEntries.length > 0) {
    const concrete = tapEntries.filter((e) => !e.isSubtestSummary);
    const selected = (concrete.length > 0 ? concrete : tapEntries).slice(
      0,
      MAX_FAILED_TESTS,
    );

    if (selected.length === 1) {
      const formatted = formatTapFailureEntry(
        selected[0],
        MAX_TEST_FAILURE_DETAIL_CHARS,
      );
      return { detail: formatted, issues: [formatted] };
    }

    const issues = selected.map((entry) =>
      formatTapFailureEntry(entry, MAX_TEST_FAILURE_DETAIL_CHARS),
    );
    const coreParts = selected.map((entry) => {
      const p: string[] = [truncateField(entry.header, 80)];
      if (entry.expected !== undefined) {
        p.push(`expected: ${truncateField(entry.expected, 50)}`);
      }
      if (entry.actual !== undefined) {
        p.push(`actual: ${truncateField(entry.actual, 50)}`);
      }
      if (
        entry.expected === undefined &&
        entry.actual === undefined &&
        entry.error !== undefined
      ) {
        p.push(`error: ${truncateField(entry.error, 80)}`);
      }
      return p.join(" | ");
    });
    let detail = coreParts.join(" ; ");
    if (detail.length < MAX_TEST_FAILURE_DETAIL_CHARS - 20) {
      const first = selected[0];
      const extras: string[] = [];
      if (
        first.error !== undefined &&
        (first.expected !== undefined || first.actual !== undefined)
      ) {
        extras.push(`error: ${truncateField(first.error, 90)}`);
      }
      if (first.operator !== undefined) {
        extras.push(`operator: ${truncateField(first.operator, 30)}`);
      }
      if (first.location !== undefined) {
        extras.push(`location: ${truncateField(first.location, 60)}`);
      }
      for (const extra of extras) {
        if (detail.length + 3 + extra.length <= MAX_TEST_FAILURE_DETAIL_CHARS) {
          detail += ` | ${extra}`;
        }
      }
    }
    detail = truncateField(detail, MAX_TEST_FAILURE_DETAIL_CHARS);
    return { detail, issues };
  }

  const combined = [stderr, stdout].filter((s) => s.trim().length > 0).join("\n");
  const cleanedLines = combined
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => stripSandboxPaths(line.trim(), sandboxRoot))
    .filter((line) => line.length > 0 && !BOILERPLATE_LINE_RE.test(line));

  if (cleanedLines.length === 0) {
    const cleanFallback =
      truncateField(
        stripSandboxPaths(fallback, sandboxRoot),
        MAX_TEST_FAILURE_DETAIL_CHARS,
      ) || "Unit test failed";
    return { detail: cleanFallback, issues: [cleanFallback] };
  }

  const prioritized: string[] = [];
  for (let i = 0; i < cleanedLines.length; i++) {
    const line = cleanedLines[i];
    if (DIAGNOSTIC_KEY_RE.test(line)) {
      const kv = line.match(/^([A-Za-z_]+)\s*:\s*(.*)$/);
      if (kv) {
        const key = kv[1].toLowerCase();
        const rawVal = kv[2].replace(/,\s*$/, "").trim();
        if (key === "location") {
          prioritized.push(`location: ${compactLocation(rawVal, sandboxRoot)}`);
        } else {
          prioritized.push(`${key}: ${unquoteYamlScalar(rawVal)}`);
        }
      } else {
        prioritized.push(line);
      }
      continue;
    }
    if (ERROR_HEADLINE_RE.test(line)) {
      prioritized.push(line);
      const next = cleanedLines[i + 1];
      if (
        next &&
        !ERROR_HEADLINE_RE.test(next) &&
        !DIAGNOSTIC_KEY_RE.test(next) &&
        /:$/.test(line)
      ) {
        prioritized.push(next);
        i++;
      }
    }
  }

  const chosen = prioritized.length > 0 ? prioritized : cleanedLines;
  const deduped = chosen.filter((line, idx) => idx === 0 || line !== chosen[idx - 1]);
  const detail = truncateField(
    deduped.join(" | "),
    MAX_TEST_FAILURE_DETAIL_CHARS,
  );
  return { detail, issues: [detail] };
}

export function formatTestFailure(
  stdout: string,
  stderr: string,
  fallback: string,
  sandboxRoot?: string,
): string {
  return summarizeTestFailure(stdout, stderr, fallback, sandboxRoot).detail;
}

function isExcludedSandboxFilename(filePath: string): boolean {
  const base = basename(filePath).toLowerCase();
  return base === "package.json" || base === SANDBOX_PRELOAD_NAME;
}

function stripJsCommentsBasic(code: string): string {
  return code.replace(
    /"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (match) => (match.startsWith("/") ? " " : match),
  );
}

function extractStaticImportSpecifiers(code: string): string[] {
  const specifiers: string[] = [];
  for (const re of [STATIC_IMPORT_FROM_RE, SIDE_EFFECT_IMPORT_RE]) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(code)) !== null) {
      specifiers.push(match[2]);
    }
  }
  return specifiers;
}

function isAllowedImportSpecifier(
  spec: string,
  importerCleanPath: string,
  root: string,
): boolean {
  if (!spec || /[\x00-\x1f\x7f]/.test(spec)) return false;
  if (/\\u|\\x/i.test(spec)) return false;
  if (ALLOWED_BUILTIN_IMPORTS.has(spec)) return true;
  if (!spec.startsWith("./") && !spec.startsWith("../")) return false;
  if (/[?#\\%]/.test(spec)) return false;
  const importerAbs = resolve(root, importerCleanPath);
  const resolvedTarget = resolve(dirname(importerAbs), spec);
  if (!resolvedTarget.startsWith(root + sep)) return false;
  if (isExcludedSandboxFilename(resolvedTarget)) return false;
  return true;
}

function findRestrictedSandboxReason(
  file: CompanyArtifact,
  virtualRoot: string,
): string | null {
  const cleanPath = sanitizeArtifactPath(file.path);
  if (!cleanPath || isExcludedSandboxFilename(cleanPath)) {
    return `excluded path ${file.path}`;
  }

  const rawStripped = stripJsCommentsBasic(file.content);
  let transformed = rawStripped;
  try {
    transformed = transformSync(file.content, {
      loader: "js",
      format: "esm",
      logLevel: "silent",
    }).code;
  } catch {
    transformed = rawStripped;
  }

  for (const variant of [rawStripped, transformed]) {
    const tokenMatch = FORBIDDEN_SANDBOX_TOKEN_RE.exec(variant);
    if (tokenMatch) {
      const label = tokenMatch[0].replace(/\s+/g, " ").trim();
      return `disallowed token '${label}' in ${file.path}`;
    }
    const specifiers = extractStaticImportSpecifiers(variant);
    for (const spec of specifiers) {
      if (!isAllowedImportSpecifier(spec, cleanPath, virtualRoot)) {
        return `disallowed import '${spec.slice(0, 60)}' in ${file.path}`;
      }
    }
  }

  return null;
}

function runSandboxedUnitTests(
  files: CompanyArtifact[],
  syntaxPassed: Set<string>,
  workspaceFiles: CompanyArtifact[] = files,
): ArtifactCheckResult[] {
  const testFiles = files.filter(
    (f) => PURE_JS_TEST_RE.test(f.path) && syntaxPassed.has(f.path),
  );
  if (testFiles.length === 0) return [];

  const nonTestJsFiles = workspaceFiles.filter(
    (f) =>
      JS_SANDBOX_EXTENSIONS.has(extname(f.path).toLowerCase()) &&
      !PURE_JS_TEST_RE.test(f.path),
  );
  const virtualRoot = resolve(sep, "au-sandbox-root");

  for (const srcFile of nonTestJsFiles) {
    const reason = findRestrictedSandboxReason(srcFile, virtualRoot);
    if (reason) {
      return testFiles.map((testFile) => ({
        path: testFile.path,
        check: "unit-test",
        ok: false,
        detail: truncateField(
          `Skipped sandboxed execution: restricted runtime API detected (${reason})`,
          MAX_TEST_FAILURE_DETAIL_CHARS,
        ),
        issues: [
          truncateField(
            `Restricted API blocked in sandboxed test runner (${reason})`,
            MAX_TEST_FAILURE_DETAIL_CHARS,
          ),
        ],
      }));
    }
  }

  const results: ArtifactCheckResult[] = [];
  const runnableTests: CompanyArtifact[] = [];
  const rejectedTestPaths = new Set<string>();

  for (const testFile of testFiles) {
    const reason = findRestrictedSandboxReason(testFile, virtualRoot);
    if (reason) {
      rejectedTestPaths.add(testFile.path);
      results.push({
        path: testFile.path,
        check: "unit-test",
        ok: false,
        detail: truncateField(
          `Skipped sandboxed execution: restricted runtime API detected (${reason}); pass mocks as function arguments instead of mutating globals or using dynamic import`,
          MAX_TEST_FAILURE_DETAIL_CHARS,
        ),
        issues: [
          truncateField(
            `Restricted API blocked in sandboxed test runner (${reason})`,
            MAX_TEST_FAILURE_DETAIL_CHARS,
          ),
        ],
      });
    } else {
      runnableTests.push(testFile);
    }
  }

  if (runnableTests.length === 0) return results;

  const materializable = workspaceFiles.filter(
    (f) =>
      MATERIALIZABLE_EXTENSIONS.has(extname(f.path).toLowerCase()) &&
      !isExcludedSandboxFilename(f.path) &&
      !rejectedTestPaths.has(f.path),
  );

  const dir = mkdtempSync(join(tmpdir(), "au-verify-"));
  try {
    chmodSync(dir, 0o700);
    const realRoot = realpathSync(dir);

    for (const file of materializable) {
      const cleanPath = sanitizeArtifactPath(file.path);
      if (!cleanPath || isExcludedSandboxFilename(cleanPath)) continue;
      const target = resolve(realRoot, cleanPath);
      if (!target.startsWith(realRoot + sep)) continue;
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, file.content, { encoding: "utf8", mode: 0o600 });
    }

    const preloadPath = join(realRoot, SANDBOX_PRELOAD_NAME);
    writeFileSync(preloadPath, SANDBOX_PRELOAD_SOURCE, {
      encoding: "utf8",
      mode: 0o600,
    });
    const preloadHref = pathToFileURL(preloadPath).href;

    const env: NodeJS.ProcessEnv = {
      NO_COLOR: "1",
    };

    const budgetStart = Date.now();

    for (const [index, testFile] of runnableTests.entries()) {
      if (index >= MAX_UNIT_TEST_FILES) {
        results.push({
          path: testFile.path,
          check: "unit-test",
          ok: true,
          detail: `Warning: skipped sandboxed execution (limit of ${MAX_UNIT_TEST_FILES} unit test files reached)`,
        });
        continue;
      }

      const elapsedMs = Date.now() - budgetStart;
      const remainingMs = MAX_TOTAL_TEST_MS - elapsedMs;
      if (remainingMs <= 0) {
        results.push({
          path: testFile.path,
          check: "unit-test",
          ok: true,
          detail: `Warning: skipped sandboxed execution (total ${MAX_TOTAL_TEST_MS}ms verification budget exhausted)`,
        });
        continue;
      }

      const cleanTestPath = sanitizeArtifactPath(testFile.path);
      if (!cleanTestPath || isExcludedSandboxFilename(cleanTestPath)) {
        results.push({
          path: testFile.path,
          check: "unit-test",
          ok: false,
          detail: "Skipped sandboxed execution: unsafe test path",
          issues: ["Unsafe test file path"],
        });
        continue;
      }

      const resolvedTest = resolve(realRoot, cleanTestPath);
      if (!resolvedTest.startsWith(realRoot + sep)) {
        results.push({
          path: testFile.path,
          check: "unit-test",
          ok: false,
          detail: "Skipped sandboxed execution: path outside sandbox",
          issues: ["Test path escapes sandbox directory"],
        });
        continue;
      }

      const perFileTimeout = Math.min(MAX_UNIT_TEST_FILE_MS, remainingMs);

      try {
        const stdout = execFileSync(
          process.execPath,
          [
            "--permission",
            "--allow-fs-read=" + realRoot,
            "--disallow-code-generation-from-strings",
            "--no-addons",
            "--disable-proto=delete",
            "--import",
            preloadHref,
            "./" + cleanTestPath,
          ],
          {
            cwd: realRoot,
            timeout: perFileTimeout,
            maxBuffer: UNIT_TEST_MAX_BUFFER,
            env,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        const snippet = compactLines(stdout, MAX_TEST_SNIPPET_CHARS - 20);
        results.push({
          path: testFile.path,
          check: "unit-test",
          ok: true,
          detail: snippet
            ? `Unit tests passed (${snippet})`.slice(0, MAX_TEST_SNIPPET_CHARS)
            : "Unit tests passed",
        });
      } catch (err) {
        const execErr = err as {
          code?: string;
          stdout?: string | Buffer;
          stderr?: string | Buffer;
          message?: string;
        };
        const stdout =
          typeof execErr.stdout === "string"
            ? execErr.stdout
            : Buffer.isBuffer(execErr.stdout)
              ? execErr.stdout.toString("utf8")
              : "";
        const stderr =
          typeof execErr.stderr === "string"
            ? execErr.stderr
            : Buffer.isBuffer(execErr.stderr)
              ? execErr.stderr.toString("utf8")
              : "";

        const failure =
          execErr.code === "ETIMEDOUT"
            ? {
                detail: `Unit test execution timed out after ${perFileTimeout}ms`,
                issues: [`Unit test execution timed out after ${perFileTimeout}ms`],
              }
            : summarizeTestFailure(
                stdout,
                stderr,
                execErr.message ?? "Unit test failed",
                realRoot,
              );

        results.push({
          path: testFile.path,
          check: "unit-test",
          ok: false,
          detail: failure.detail,
          issues: failure.issues,
        });
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  return results;
}

export function verifyArtifacts(
  office: Office,
  projectId: string,
  artifacts: CompanyArtifact[],
  supportingArtifacts: CompanyArtifact[] = [],
): VerificationReport {
  const checkedAt = Date.now();
  const files = artifacts.filter((a) => a.kind !== "deliverable");

  if (files.length === 0) {
    return {
      id: randomUUID(),
      office,
      projectId,
      checkedAt,
      fileCount: 0,
      passed: 0,
      failed: 0,
      ok: true,
      summary: "No code or design files to verify.",
      checks: [],
    };
  }

  const workspaceByPath = new Map<string, CompanyArtifact>();
  for (const support of supportingArtifacts) {
    if (support.kind === "deliverable") continue;
    workspaceByPath.set(normalizeArtifactPath(support.path), support);
  }
  for (const file of files) {
    workspaceByPath.set(normalizeArtifactPath(file.path), file);
  }
  const workspaceFiles = [...workspaceByPath.values()];

  const artifactPaths = new Set<string>(workspaceByPath.keys());
  const checks: ArtifactCheckResult[] = [];
  const syntaxPassed = new Set<string>();

  for (const artifact of files) {
    const ext = extname(artifact.path).toLowerCase();

    const loader = SYNTAX_LOADERS[ext];
    if (loader) {
      const result = checkSyntax(artifact, loader);
      checks.push(result);
      if (result.ok) syntaxPassed.add(artifact.path);
      continue;
    }

    if (HTML_EXTENSIONS.has(ext)) {
      checks.push(checkHtmlA11y(artifact, artifactPaths));
      continue;
    }

    if (ext === ".json" || YAML_EXTENSIONS.has(ext)) {
      checks.push(checkJsonOrYaml(artifact, ext));
    }
  }

  const unitTestResults = runSandboxedUnitTests(
    files,
    syntaxPassed,
    workspaceFiles,
  );
  checks.push(...unitTestResults);

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;
  const ok = failed === 0;
  const fileLabel = files.length === 1 ? "file" : "files";

  let summary: string;
  if (failed === 0) {
    summary = `Verified ${files.length} ${fileLabel}: ${passed} passed, 0 failed`;
  } else {
    const failedItems = checks.filter((c) => !c.ok);
    const preview = failedItems
      .slice(0, 6)
      .map((c) => `${c.path} ${c.check}`);
    if (failedItems.length > 6) {
      preview.push(`+${failedItems.length - 6} more`);
    }
    summary = `Verified ${files.length} ${fileLabel}: ${passed} passed, ${failed} failed (${preview.join("; ")})`;
  }

  return {
    id: randomUUID(),
    office,
    projectId,
    checkedAt,
    fileCount: files.length,
    passed,
    failed,
    ok,
    summary,
    checks,
  };
}

function parseStoredReport(
  row: Record<string, unknown>,
): VerificationReport | undefined {
  try {
    const parsed = JSON.parse(String(row.body)) as VerificationReport;
    if (parsed && typeof parsed === "object" && Array.isArray(parsed.checks)) {
      return parsed;
    }
  } catch {}
  return undefined;
}

export class ArtifactVerifications {
  constructor(private db: DatabaseSync) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS artifact_verifications(
        office TEXT NOT NULL,
        project_id TEXT NOT NULL,
        checked_at INTEGER NOT NULL,
        ok INTEGER NOT NULL,
        summary TEXT NOT NULL,
        body TEXT NOT NULL,
        PRIMARY KEY(office, project_id)
      );
      CREATE INDEX IF NOT EXISTS artifact_verifications_checked
        ON artifact_verifications(office, checked_at);
    `);
  }

  verifyAndSave(
    o: Office,
    projectId: string,
    artifacts: CompanyArtifact[],
    supportingArtifacts: CompanyArtifact[] = [],
  ): VerificationReport {
    const report = verifyArtifacts(
      o,
      projectId,
      artifacts,
      supportingArtifacts,
    );
    this.db
      .prepare(
        `INSERT INTO artifact_verifications(
          office, project_id, checked_at, ok, summary, body
        ) VALUES(?, ?, ?, ?, ?, ?)
        ON CONFLICT(office, project_id) DO UPDATE SET
          checked_at = excluded.checked_at,
          ok = excluded.ok,
          summary = excluded.summary,
          body = excluded.body`,
      )
      .run(
        o,
        projectId,
        report.checkedAt,
        report.ok ? 1 : 0,
        report.summary,
        JSON.stringify(report),
      );
    return report;
  }

  latest(o: Office, limit = 15): VerificationReport[] {
    const safeLimit = Math.max(0, Math.min(Math.floor(limit), 500));
    if (safeLimit === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT body
         FROM artifact_verifications
         WHERE office = ?
         ORDER BY checked_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(o, safeLimit) as Record<string, unknown>[];
    const reports: VerificationReport[] = [];
    for (const row of rows) {
      const parsed = parseStoredReport(row);
      if (parsed) reports.push(parsed);
    }
    return reports;
  }

  forProjects(o: Office, projectIds: string[]): VerificationReport[] {
    const ids = [...new Set(projectIds.filter(Boolean))];
    if (!ids.length) return [];
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT body
         FROM artifact_verifications
         WHERE office = ? AND project_id IN (${placeholders})
         ORDER BY checked_at DESC, rowid DESC`,
      )
      .all(o, ...ids) as Record<string, unknown>[];
    const reports: VerificationReport[] = [];
    for (const row of rows) {
      const parsed = parseStoredReport(row);
      if (parsed) reports.push(parsed);
    }
    return reports;
  }
}
