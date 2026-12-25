import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export type ExtractedCodeStructure = {
  engine: "graphify" | "static";
  symbols: string[];
  calls: { caller: string; callee: string }[];
  imports: string[];
};

const MAX_SYMBOLS = 24;
const MAX_CALLS = 40;
const MAX_IMPORTS = 24;
const MAX_CACHE_ENTRIES = 256;
const MAX_GRAPHIFY_CHARS = 60_000;
const DEFAULT_TIMEOUT_MS = 2500;

// The desktop service is a CommonJS bundle. A Python subprocess cannot read ASAR.
// An in-memory module has no adjacent helper. Never fall back to the caller's cwd.
const base = import.meta.url
  ? import.meta.url.startsWith("file:")
    ? dirname(dirname(fileURLToPath(import.meta.url)))
    : undefined
  : typeof __dirname === "undefined"
    ? undefined
    : basename(__dirname) === "app.asar"
      ? dirname(__dirname)
      : resolve(__dirname, "server");

function here(s: string): string | undefined {
  if (!base) return undefined;
  return resolve(base, s);
}

const GRAPHIFY_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".tsx",
  ".py",
  ".swift",
  ".kt",
  ".dart",
  ".go",
  ".rs",
]);

const JS_TS_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx"]);
const HTML_EXTENSIONS = new Set([".html", ".htm"]);
const CSS_EXTENSIONS = new Set([".css", ".scss"]);
const EXTERNAL_REF_RE = /^(?:https?:\/\/|\/\/|data:|blob:|mailto:|javascript:|#|node:)/i;

const KEYWORD_BLOCKLIST = new Set([
  "if",
  "else",
  "for",
  "while",
  "switch",
  "case",
  "return",
  "catch",
  "try",
  "finally",
  "new",
  "throw",
  "typeof",
  "await",
  "async",
  "import",
  "export",
  "default",
  "class",
  "function",
  "const",
  "let",
  "var",
  "def",
  "elif",
  "except",
  "with",
  "yield",
  "lambda",
  "from",
  "pass",
  "break",
  "continue",
  "super",
  "this",
  "constructor",
]);

const graphifyOutputSchema = z
  .object({
    engine: z.literal("graphify"),
    symbols: z.array(z.string().min(1).max(80)).max(MAX_SYMBOLS),
    calls: z
      .array(
        z
          .object({
            caller: z.string().min(1).max(80),
            callee: z.string().min(1).max(80),
          })
          .strict(),
      )
      .max(MAX_CALLS),
    imports: z.array(z.string().min(1).max(240)).max(MAX_IMPORTS),
  })
  .strict();

const extractionCache = new Map<string, ExtractedCodeStructure>();
const unavailableExtsByPython = new Map<string, Set<string>>();

function cloneResult(res: ExtractedCodeStructure): ExtractedCodeStructure {
  return {
    engine: res.engine,
    symbols: [...res.symbols],
    calls: res.calls.map((c) => ({ caller: c.caller, callee: c.callee })),
    imports: [...res.imports],
  };
}

function cacheGet(key: string): ExtractedCodeStructure | undefined {
  const hit = extractionCache.get(key);
  if (!hit) return undefined;
  extractionCache.delete(key);
  extractionCache.set(key, hit);
  return cloneResult(hit);
}

function cacheSet(key: string, value: ExtractedCodeStructure): void {
  if (extractionCache.has(key)) {
    extractionCache.delete(key);
  } else if (extractionCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = extractionCache.keys().next().value;
    if (oldest !== undefined) extractionCache.delete(oldest);
  }
  extractionCache.set(key, cloneResult(value));
}

export function detectGraphifyPython(configured?: string): string | undefined {
  const explicit = (configured ?? process.env.COMPANYOS_GRAPHIFY_PYTHON ?? "").trim();
  if (explicit && isAbsolute(explicit) && existsSync(explicit)) {
    return explicit;
  }
  const harness = here("../.data/harness-env/bin/python");
  if (harness && existsSync(harness)) {
    return harness;
  }
  return undefined;
}

/**
 * Linear-time comment stripper for C-like languages (JS/TS/Swift/Kotlin/Dart/Go/Rust/CSS).
 * Preserves string literals and newlines so line structure stays intact.
 */
function stripCLikeComments(src: string): string {
  const out: string[] = [];
  let i = 0;
  const len = src.length;
  let quote = "";

  while (i < len) {
    const ch = src[i];
    const next = i + 1 < len ? src[i + 1] : "";

    if (quote) {
      out.push(ch);
      if (ch === "\\" && i + 1 < len) {
        out.push(next);
        i += 2;
        continue;
      }
      if (ch === quote) quote = "";
      i++;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out.push(ch);
      i++;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && src[i] !== "\n") i++;
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len) {
        if (src[i] === "*" && i + 1 < len && src[i + 1] === "/") {
          i += 2;
          break;
        }
        if (src[i] === "\n") out.push("\n");
        i++;
      }
      continue;
    }

    out.push(ch);
    i++;
  }

  return out.join("");
}

/**
 * Linear-time comment stripper for Python (# comments outside strings).
 */
function stripPythonComments(src: string): string {
  const out: string[] = [];
  let i = 0;
  const len = src.length;
  let quote = "";
  let triple = false;

  while (i < len) {
    const ch = src[i];

    if (quote) {
      out.push(ch);
      if (ch === "\\" && i + 1 < len) {
        out.push(src[i + 1]);
        i += 2;
        continue;
      }
      if (triple) {
        if (ch === quote && src[i + 1] === quote && src[i + 2] === quote) {
          out.push(quote, quote);
          i += 3;
          quote = "";
          triple = false;
          continue;
        }
      } else if (ch === quote) {
        quote = "";
      }
      i++;
      continue;
    }

    if (ch === '"' || ch === "'") {
      if (src[i + 1] === ch && src[i + 2] === ch) {
        quote = ch;
        triple = true;
        out.push(ch, ch, ch);
        i += 3;
        continue;
      }
      quote = ch;
      triple = false;
      out.push(ch);
      i++;
      continue;
    }

    if (ch === "#") {
      while (i < len && src[i] !== "\n") i++;
      continue;
    }

    out.push(ch);
    i++;
  }

  return out.join("");
}

function stripHtmlComments(src: string): string {
  return src.replace(/<!--[\s\S]*?-->/g, "");
}

function pushUnique(target: string[], seen: Set<string>, value: string, max: number): void {
  if (target.length >= max) return;
  const clean = value.trim();
  if (!clean || seen.has(clean)) return;
  seen.add(clean);
  target.push(clean);
}

function addImportSpec(
  target: string[],
  seen: Set<string>,
  raw: string,
  requireRelative: boolean,
): void {
  if (target.length >= MAX_IMPORTS) return;
  const spec = raw.trim();
  if (!spec || spec.length > 240) return;
  if (EXTERNAL_REF_RE.test(spec)) return;
  if (requireRelative && !spec.startsWith("./") && !spec.startsWith("../") && !spec.startsWith("/")) {
    return;
  }
  pushUnique(target, seen, spec, MAX_IMPORTS);
}

type SymbolSpan = { name: string; start: number; bodyStart: number };

function extractBraceCalls(src: string, spans: SymbolSpan[], knownSymbols: Set<string>): { caller: string; callee: string }[] {
  const calls: { caller: string; callee: string }[] = [];
  const seen = new Set<string>();
  const callRe = /\b([A-Za-z_$][A-Za-z0-9_$]{0,79})\s*\(/g;

  for (let idx = 0; idx < spans.length; idx++) {
    if (calls.length >= MAX_CALLS) break;
    const span = spans[idx];
    const openBrace = src.indexOf("{", span.bodyStart);
    const nextStart = idx + 1 < spans.length ? spans[idx + 1].start : src.length;
    let body = "";

    if (openBrace !== -1 && openBrace < nextStart) {
      let depth = 0;
      let end = openBrace;
      for (let i = openBrace; i < src.length && i - openBrace < 8000; i++) {
        if (src[i] === "{") depth++;
        else if (src[i] === "}") {
          depth--;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      body = src.slice(openBrace + 1, end > openBrace ? end : nextStart);
    } else {
      body = src.slice(span.bodyStart, nextStart);
    }

    callRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = callRe.exec(body)) !== null) {
      const callee = m[1];
      if (callee === span.name || !knownSymbols.has(callee)) continue;
      const key = `${span.name}\0${callee}`;
      if (!seen.has(key)) {
        seen.add(key);
        calls.push({ caller: span.name, callee });
        if (calls.length >= MAX_CALLS) break;
      }
    }
  }

  return calls;
}

function extractPythonCalls(src: string, knownSymbols: Set<string>): { caller: string; callee: string }[] {
  const calls: { caller: string; callee: string }[] = [];
  const seen = new Set<string>();
  const lines = src.split(/\r?\n/);
  const defRe = /^([ \t]*)(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]{0,79})\s*\(/;
  const callRe = /\b([A-Za-z_][A-Za-z0-9_]{0,79})\s*\(/g;

  let currentCaller = "";
  let currentIndent = -1;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const indent = line.length - line.trimStart().length;

    const defMatch = line.match(defRe);
    if (defMatch) {
      currentCaller = defMatch[2];
      currentIndent = defMatch[1].length;
      continue;
    }

    if (currentCaller && indent <= currentIndent) {
      currentCaller = "";
      currentIndent = -1;
    }

    if (!currentCaller) continue;

    callRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = callRe.exec(trimmed)) !== null) {
      const callee = m[1];
      if (callee === currentCaller || !knownSymbols.has(callee)) continue;
      const key = `${currentCaller}\0${callee}`;
      if (!seen.has(key)) {
        seen.add(key);
        calls.push({ caller: currentCaller, callee });
        if (calls.length >= MAX_CALLS) return calls;
      }
    }
  }

  return calls;
}

function extractJsTsFromSource(src: string): {
  symbols: string[];
  calls: { caller: string; callee: string }[];
  imports: string[];
} {
  const symbols: string[] = [];
  const seenSymbols = new Set<string>();
  const imports: string[] = [];
  const seenImports = new Set<string>();
  const spans: SymbolSpan[] = [];

  // Imports (bounded, non-backtracking)
  const fromRe = /\b(?:import|export)\s+[^;\r\n]{1,200}?\bfrom\s*["']([^"'\r\n]{1,200})["']/g;
  const sideEffectRe = /(?:^|[;\r\n])\s*import\s*["']([^"'\r\n]{1,200})["']/g;
  const reqRe = /\b(?:require|import)\(\s*["']([^"'\r\n]{1,200})["']\s*\)/g;

  for (const re of [fromRe, sideEffectRe, reqRe]) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      addImportSpec(imports, seenImports, m[1], true);
    }
  }

  // Declarations: functions, classes, arrow/function consts
  const declPatterns: RegExp[] = [
    /(?:^|[;\r\n])\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]{0,79})\s*\(/g,
    /(?:^|[;\r\n])\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]{0,79})\b/g,
    /(?:^|[;\r\n])\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]{0,79})\s*(?::[^=\r\n]{1,80})?=\s*(?:async\s*)?(?:\([^)\r\n]{0,160}\)|[A-Za-z_$][A-Za-z0-9_$]{0,79})\s*=>/g,
    /(?:^|[;\r\n])\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]{0,79})\s*=\s*(?:async\s+)?function\b/g,
  ];

  for (const re of declPatterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      const name = m[1];
      if (!name || KEYWORD_BLOCKLIST.has(name)) continue;
      if (!seenSymbols.has(name) && symbols.length < MAX_SYMBOLS) {
        seenSymbols.add(name);
        symbols.push(name);
        spans.push({ name, start: m.index, bodyStart: m.index + m[0].length });
      }
    }
  }

  spans.sort((a, b) => a.start - b.start);
  const calls = extractBraceCalls(src, spans, seenSymbols);

  return { symbols, calls, imports };
}

export function extractStaticCodeStructure(
  path: string,
  content: string,
): ExtractedCodeStructure {
  const ext = extname(path).toLowerCase();
  const safeContent = typeof content === "string" ? content : "";

  if (!safeContent.trim()) {
    return { engine: "static", symbols: [], calls: [], imports: [] };
  }

  if (JS_TS_EXTENSIONS.has(ext)) {
    const cleaned = stripCLikeComments(safeContent);
    return { engine: "static", ...extractJsTsFromSource(cleaned) };
  }

  if (ext === ".py") {
    const cleaned = stripPythonComments(safeContent);
    const symbols: string[] = [];
    const seenSymbols = new Set<string>();
    const imports: string[] = [];
    const seenImports = new Set<string>();

    const relFromRe = /^[ \t]*from[ \t]+(\.{1,3}[A-Za-z0-9_.]*)[ \t]+import[ \t]+([^\r\n]{1,200})/gm;
    let m: RegExpExecArray | null;
    while ((m = relFromRe.exec(cleaned)) !== null) {
      const moduleSpec = m[1];
      const namesPart = m[2];
      let dots = 0;
      while (dots < moduleSpec.length && moduleSpec[dots] === ".") dots++;
      const rest = moduleSpec.slice(dots);
      const prefix = dots === 1 ? "./" : "../".repeat(dots - 1);
      if (rest) {
        addImportSpec(imports, seenImports, prefix + rest.replace(/\./g, "/"), true);
      } else {
        for (const piece of namesPart.replace(/[()]/g, "").split(",")) {
          const token = piece.trim().split(/\s+/)[0]?.trim() ?? "";
          if (/^[A-Za-z_][A-Za-z0-9_]{0,79}$/.test(token)) {
            addImportSpec(imports, seenImports, prefix + token, true);
          }
        }
      }
    }

    const topDeclRe = /^(?:(?:async\s+)?def|class)\s+([A-Za-z_][A-Za-z0-9_]{0,79})\b/gm;
    while ((m = topDeclRe.exec(cleaned)) !== null) {
      if (!KEYWORD_BLOCKLIST.has(m[1])) {
        pushUnique(symbols, seenSymbols, m[1], MAX_SYMBOLS);
      }
    }

    const methodRe = /^[ \t]+(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]{0,79})\s*\(/gm;
    while ((m = methodRe.exec(cleaned)) !== null) {
      if (!KEYWORD_BLOCKLIST.has(m[1])) {
        pushUnique(symbols, seenSymbols, m[1], MAX_SYMBOLS);
      }
    }

    const calls = extractPythonCalls(cleaned, seenSymbols);
    return { engine: "static", symbols, calls, imports };
  }

  if (HTML_EXTENSIONS.has(ext)) {
    const cleaned = stripHtmlComments(safeContent);
    const imports: string[] = [];
    const seenImports = new Set<string>();
    const symbols: string[] = [];
    const seenSymbols = new Set<string>();
    const calls: { caller: string; callee: string }[] = [];

    const scriptSrcRe = /<script\b[^>]{0,300}\bsrc\s*=\s*["']([^"'\r\n]{1,240})["']/gi;
    const linkHrefRe = /<link\b[^>]{0,300}\bhref\s*=\s*["']([^"'\r\n]{1,240})["']/gi;
    let m: RegExpExecArray | null;
    while ((m = scriptSrcRe.exec(cleaned)) !== null) {
      addImportSpec(imports, seenImports, m[1], false);
    }
    while ((m = linkHrefRe.exec(cleaned)) !== null) {
      addImportSpec(imports, seenImports, m[1], false);
    }

    // Extract inline <script> JS functions if present
    const inlineScriptRe = /<script\b(?![^>]{0,200}\bsrc\s*=)[^>]{0,200}>([\s\S]{1,12000}?)<\/script>/gi;
    while ((m = inlineScriptRe.exec(cleaned)) !== null) {
      const inner = extractJsTsFromSource(stripCLikeComments(m[1]));
      for (const sym of inner.symbols) pushUnique(symbols, seenSymbols, sym, MAX_SYMBOLS);
      for (const imp of inner.imports) addImportSpec(imports, seenImports, imp, true);
      for (const call of inner.calls) {
        if (calls.length < MAX_CALLS) calls.push(call);
      }
    }

    return { engine: "static", symbols, calls, imports };
  }

  if (CSS_EXTENSIONS.has(ext)) {
    const cleaned = stripCLikeComments(safeContent);
    const imports: string[] = [];
    const seenImports = new Set<string>();
    const importRe = /@import\s+(?:url\(\s*)?["']([^"'\r\n]{1,240})["']/gi;
    let m: RegExpExecArray | null;
    while ((m = importRe.exec(cleaned)) !== null) {
      addImportSpec(imports, seenImports, m[1], false);
    }
    return { engine: "static", symbols: [], calls: [], imports };
  }

  if (ext === ".swift" || ext === ".kt" || ext === ".dart" || ext === ".go" || ext === ".rs") {
    const cleaned = stripCLikeComments(safeContent);
    const symbols: string[] = [];
    const seenSymbols = new Set<string>();
    const imports: string[] = [];
    const seenImports = new Set<string>();
    const spans: SymbolSpan[] = [];

    const patterns: RegExp[] =
      ext === ".swift"
        ? [/\b(?:func|class|struct|enum|protocol|actor)\s+([A-Za-z_][A-Za-z0-9_]{0,79})\b/g]
        : ext === ".kt"
          ? [/\b(?:fun|class|object|interface)\s+([A-Za-z_][A-Za-z0-9_]{0,79})\b/g]
          : ext === ".dart"
            ? [
                /\b(?:class|mixin|enum|extension)\s+([A-Za-z_][A-Za-z0-9_]{0,79})\b/g,
                /^[ \t]*(?:[A-Za-z_][A-Za-z0-9_<>,? ]{0,40}\s+)?([A-Za-z_][A-Za-z0-9_]{0,79})\s*\([^)\r\n]{0,160}\)\s*(?:async\s*)?\{/gm,
              ]
            : ext === ".go"
              ? [
                  /\bfunc\s+(?:\([^)\r\n]{1,60}\)\s*)?([A-Za-z_][A-Za-z0-9_]{0,79})\s*\(/g,
                  /\btype\s+([A-Za-z_][A-Za-z0-9_]{0,79})\s+(?:struct|interface)\b/g,
                ]
              : [
                  /\b(?:pub(?:\([^)\r\n]{1,24}\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]{0,79})\b/g,
                  /\b(?:pub(?:\([^)\r\n]{1,24}\))?\s+)?(?:struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]{0,79})\b/g,
                ];

    for (const re of patterns) {
      let m: RegExpExecArray | null;
      while ((m = re.exec(cleaned)) !== null) {
        const name = m[1];
        if (!name || KEYWORD_BLOCKLIST.has(name)) continue;
        if (!seenSymbols.has(name) && symbols.length < MAX_SYMBOLS) {
          seenSymbols.add(name);
          symbols.push(name);
          spans.push({ name, start: m.index, bodyStart: m.index + m[0].length });
        }
      }
    }

    if (ext === ".dart") {
      const dartImportRe = /^[ \t]*(?:import|export|part)\s+["']([^"'\r\n]{1,200})["']/gm;
      let m: RegExpExecArray | null;
      while ((m = dartImportRe.exec(cleaned)) !== null) {
        if (!/^(?:dart:|package:)/i.test(m[1])) {
          addImportSpec(imports, seenImports, m[1], false);
        }
      }
    }

    spans.sort((a, b) => a.start - b.start);
    const calls = extractBraceCalls(cleaned, spans, seenSymbols);
    return { engine: "static", symbols, calls, imports };
  }

  return { engine: "static", symbols: [], calls: [], imports: [] };
}

export function extractCodeStructureSync(
  path: string,
  content: string,
  opts?: { python?: string; timeoutMs?: number },
): ExtractedCodeStructure {
  let python: string | undefined;
  if (opts && "python" in opts) {
    const explicit = (opts.python ?? "").trim();
    python = explicit && isAbsolute(explicit) && existsSync(explicit) ? explicit : undefined;
  } else {
    python = detectGraphifyPython();
  }

  const cacheKey = createHash("sha256")
    .update(`${path}\0${content}\0${python ?? "static"}`)
    .digest("hex");

  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const ext = extname(path).toLowerCase();
  const scriptPath = here("./graphifyArtifact.py");
  const unavailableExts = python ? unavailableExtsByPython.get(python) : undefined;

  if (
    python &&
    base &&
    scriptPath &&
    existsSync(scriptPath) &&
    GRAPHIFY_EXTENSIONS.has(ext) &&
    !unavailableExts?.has(ext) &&
    path.trim().length > 0 &&
    path.trim().length <= 256 &&
    !content.includes("\0") &&
    content.length <= MAX_GRAPHIFY_CHARS
  ) {
    const payload = JSON.stringify({ path, content });
    if (Buffer.byteLength(payload, "utf8") <= 65_536) {
      try {
        const raw = execFileSync(python, ["-IB", scriptPath], {
          input: payload,
          cwd: base,
          env: { PATH: "/usr/bin:/bin" },
          timeout: Math.max(100, Math.min(opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS, 10_000)),
          killSignal: "SIGKILL",
          maxBuffer: 262144,
          encoding: "utf8",
        });
        const parsed = graphifyOutputSchema.parse(JSON.parse(raw));
        cacheSet(cacheKey, parsed);
        return cloneResult(parsed);
      } catch (err) {
        const status =
          err && typeof err === "object" && "status" in err
            ? (err as { status?: unknown }).status
            : undefined;
        if (status === 2) {
          let missing = unavailableExtsByPython.get(python);
          if (!missing) {
            missing = new Set<string>();
            unavailableExtsByPython.set(python, missing);
          }
          missing.add(ext);
        }
        // Fall back silently to static extraction so task execution never blocks or fails.
      }
    }
  }

  const fallback = extractStaticCodeStructure(path, content);
  cacheSet(cacheKey, fallback);
  return cloneResult(fallback);
}

function normalizePosixPath(raw: string): string {
  return posix
    .normalize(raw.replace(/\\/g, "/"))
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
}

const RESOLVE_SUFFIXES = [
  "",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".py",
  ".css",
  ".html",
  "/index.js",
  "/index.mjs",
  "/index.ts",
  "/index.tsx",
  "/index.jsx",
  "/__init__.py",
];

export function resolveLocalImport(
  fromPath: string,
  spec: string,
  knownPaths: ReadonlySet<string>,
): string | undefined {
  if (!spec || typeof spec !== "string" || knownPaths.size === 0) return undefined;
  const trimmed = spec.trim();
  if (!trimmed || EXTERNAL_REF_RE.test(trimmed)) return undefined;
  const cleanSpec = trimmed.split(/[?#]/)[0].trim();
  if (!cleanSpec) return undefined;

  const knownMap = new Map<string, string>();
  for (const kp of knownPaths) {
    knownMap.set(normalizePosixPath(kp), kp);
  }

  const normFrom = normalizePosixPath(fromPath);
  const fromDir = posix.dirname(normFrom);
  const bases: string[] = [];

  if (cleanSpec.startsWith("/")) {
    const rootRel = normalizePosixPath(cleanSpec);
    if (rootRel && !rootRel.startsWith("..")) bases.push(rootRel);
  } else if (cleanSpec.startsWith("./") || cleanSpec.startsWith("../")) {
    const joined = posix.normalize(fromDir === "." ? cleanSpec : posix.join(fromDir, cleanSpec));
    if (joined && joined !== "." && !joined.startsWith("..")) {
      bases.push(joined.replace(/^(?:\.\/)+/, ""));
    }
  } else {
    // Handle relative HTML/CSS asset paths without leading "./" (e.g. src="app.js")
    const dirJoined = posix.normalize(fromDir === "." ? cleanSpec : posix.join(fromDir, cleanSpec));
    if (dirJoined && dirJoined !== "." && !dirJoined.startsWith("..")) {
      bases.push(dirJoined.replace(/^(?:\.\/)+/, ""));
    }
    const bare = normalizePosixPath(cleanSpec);
    if (bare && !bare.startsWith("..") && !bases.includes(bare)) {
      bases.push(bare);
    }
  }

  for (const candidateBase of bases) {
    for (const suffix of RESOLVE_SUFFIXES) {
      const probe = candidateBase + suffix;
      const match = knownMap.get(probe);
      if (match) return match;
    }

    // Support TypeScript ESM imports referencing .js/.jsx for .ts/.tsx files
    if (candidateBase.endsWith(".js")) {
      const stem = candidateBase.slice(0, -3);
      for (const alt of [".ts", ".tsx", ".mjs"]) {
        const match = knownMap.get(stem + alt);
        if (match) return match;
      }
    } else if (candidateBase.endsWith(".jsx")) {
      const match = knownMap.get(candidateBase.slice(0, -4) + ".tsx");
      if (match) return match;
    }
  }

  return undefined;
}
