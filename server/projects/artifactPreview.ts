import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve, sep } from "node:path";
import { buildSync, transformSync, type Loader } from "esbuild";
import {
  defaultTreeAdapter,
  html as parse5Html,
  parse as parseHtml,
  serialize as serializeHtml,
  type DefaultTreeAdapterTypes,
} from "parse5";
import type { Office } from "../../src/contracts.ts";
import {
  sanitizeArtifactPath,
  type CompanyArtifact,
  type CompanyArtifacts,
} from "./artifacts.ts";

export type ArtifactAppPreview = {
  path: string;
  appRoot: string;
  title: string;
  html: string;
  filesIncluded: string[];
  warnings: string[];
};

const MAX_TITLE_LENGTH = 120;
const MAX_SIBLING_FILES = 40;
const INLINE_VIRTUAL_BASENAME = "__au_inline__.mjs";

const PREVIEW_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none';";

const STORAGE_SHIM_JS = `(() => {
  function makeMemoryStorage() {
    const store = new Map();
    return {
      get length() {
        return store.size;
      },
      key(index) {
        const idx = Number(index);
        if (!Number.isFinite(idx) || idx < 0) return null;
        const target = Math.trunc(idx);
        let i = 0;
        for (const k of store.keys()) {
          if (i === target) return k;
          i++;
        }
        return null;
      },
      getItem(key) {
        const k = String(key);
        return store.has(k) ? store.get(k) : null;
      },
      setItem(key, value) {
        store.set(String(key), String(value));
      },
      removeItem(key) {
        store.delete(String(key));
      },
      clear() {
        store.clear();
      },
    };
  }
  for (const name of ["localStorage", "sessionStorage"]) {
    let available = false;
    try {
      const storage = window[name];
      if (storage && typeof storage.getItem === "function") {
        storage.getItem("__au_probe__");
        available = true;
      }
    } catch {}
    if (!available) {
      try {
        Object.defineProperty(window, name, {
          value: makeMemoryStorage(),
          configurable: true,
          enumerable: true,
        });
      } catch {}
    }
  }
})();`;

const SCRIPT_LOADERS: Record<string, Loader> = {
  ".js": "js",
  ".mjs": "js",
  ".cjs": "js",
  ".ts": "ts",
  ".tsx": "tsx",
  ".jsx": "jsx",
  ".json": "json",
  ".css": "css",
};

const MODULE_RESOLVE_EXTENSIONS = [
  ".mjs",
  ".js",
  ".ts",
  ".jsx",
  ".tsx",
  ".json",
  ".css",
];

const MODULE_INDEX_EXTENSIONS = [".mjs", ".js", ".ts", ".jsx", ".tsx", ".json"];

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

const JS_MIME_TYPES = new Set([
  "",
  "text/javascript",
  "application/javascript",
  "application/ecmascript",
  "text/ecmascript",
  "module",
]);

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "yield",
  "await",
  "else",
  "do",
  "new",
]);

const REGEX_PRECEDING_PUNCT = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "?",
  "=",
  "!",
  "&",
  "|",
  "^",
  "~",
  "+",
  "-",
  "*",
  "%",
  "<",
  ">",
]);

type HtmlNode = DefaultTreeAdapterTypes.Node;
type HtmlElement = DefaultTreeAdapterTypes.Element;
type HtmlParentNode = DefaultTreeAdapterTypes.ParentNode;
type HtmlChildNode = DefaultTreeAdapterTypes.ChildNode;
type HtmlTextNode = DefaultTreeAdapterTypes.TextNode;
type HtmlTemplate = DefaultTreeAdapterTypes.Template;

type JsToken =
  | { type: "ident"; value: string }
  | { type: "string"; raw: string }
  | { type: "punct"; value: string }
  | { type: "other" };

type JsModuleScanResult = {
  staticImports: string[];
  hasDynamicImport: boolean;
  hasRequire: boolean;
};

function isHtmlElement(node: HtmlNode): node is HtmlElement {
  return "tagName" in node && Array.isArray((node as HtmlElement).attrs);
}

function isHtmlTemplate(node: HtmlElement): node is HtmlTemplate {
  return (
    node.tagName === "template" &&
    node.namespaceURI === parse5Html.NS.HTML &&
    "content" in node
  );
}

function isHtmlTextNode(node: HtmlNode): node is HtmlTextNode {
  return node.nodeName === "#text" && "value" in node;
}

function hasChildNodes(node: HtmlNode): node is HtmlParentNode {
  return (
    "childNodes" in node &&
    Array.isArray((node as HtmlParentNode).childNodes)
  );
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

function setAttr(el: HtmlElement, name: string, value: string): void {
  const lower = name.toLowerCase();
  const existing = el.attrs.find((a) => a.name.toLowerCase() === lower);
  if (existing) {
    existing.value = value;
  } else {
    el.attrs.push({ name: lower, value });
  }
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

function createHtmlElement(
  tagName: string,
  attrs: { name: string; value: string }[] = [],
  textContent?: string,
): HtmlElement {
  const el = defaultTreeAdapter.createElement(
    tagName,
    parse5Html.NS.HTML,
    attrs,
  );
  if (textContent !== undefined && textContent.length > 0) {
    defaultTreeAdapter.insertText(el, textContent);
  }
  return el;
}

function replaceChild(
  parent: HtmlParentNode,
  oldChild: HtmlChildNode,
  newChild: HtmlChildNode,
): void {
  const idx = parent.childNodes.indexOf(oldChild);
  if (idx === -1) return;
  oldChild.parentNode = null;
  newChild.parentNode = parent;
  parent.childNodes[idx] = newChild;
}

function prependChildren(
  parent: HtmlParentNode,
  nodes: HtmlChildNode[],
): void {
  for (const child of nodes) {
    child.parentNode = parent;
  }
  parent.childNodes.unshift(...nodes);
}

function normalizeArtifactKey(rawPath: string): string {
  return posix
    .normalize(rawPath.replace(/\\/g, "/"))
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
}

function isExternalUrl(raw: string): boolean {
  return /^(?:https?:\/\/|\/\/)/i.test(raw.trim());
}

function isIgnoredHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  return /^(?:#|mailto:|javascript:|data:|blob:|tel:|about:|https?:\/\/|\/\/)/i.test(
    trimmed,
  );
}

function escapeInlineScript(js: string): string {
  return js.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
}

function escapeInlineStyle(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}

function formatErrorMessage(err: unknown, maxLen = 200): string {
  const raw = err instanceof Error ? err.message : String(err);
  const compact = raw.replace(/\s+/g, " ").trim();
  return (compact || "Unknown error").slice(0, maxLen);
}

function tokenizeJs(code: string): JsToken[] {
  const tokens: JsToken[] = [];
  const len = code.length;
  let i = 0;
  const templateBraceStack: number[] = [];

  const canStartRegex = (): boolean => {
    const prev = tokens[tokens.length - 1];
    if (!prev) return true;
    if (prev.type === "punct") return REGEX_PRECEDING_PUNCT.has(prev.value);
    if (prev.type === "ident") return REGEX_PRECEDING_KEYWORDS.has(prev.value);
    return false;
  };

  const scanTemplateChunk = (): void => {
    while (i < len) {
      const ch = code[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "`") {
        i++;
        tokens.push({ type: "other" });
        return;
      }
      if (ch === "$" && code[i + 1] === "{") {
        i += 2;
        templateBraceStack.push(0);
        tokens.push({ type: "punct", value: "{" });
        return;
      }
      i++;
    }
    tokens.push({ type: "other" });
  };

  while (i < len) {
    const ch = code[i];

    // Whitespace
    if (ch <= " ") {
      i++;
      continue;
    }

    // Comments
    if (ch === "/" && code[i + 1] === "/") {
      i += 2;
      while (i < len && code[i] !== "\n" && code[i] !== "\r") i++;
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < len && !(code[i] === "*" && code[i + 1] === "/")) i++;
      i += 2;
      continue;
    }

    // Regex literal
    if (ch === "/" && canStartRegex()) {
      i++;
      let inClass = false;
      while (i < len) {
        const c = code[i];
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === "[") {
          inClass = true;
          i++;
          continue;
        }
        if (c === "]") {
          inClass = false;
          i++;
          continue;
        }
        if (c === "/" && !inClass) {
          i++;
          while (i < len && /[a-z]/i.test(code[i])) i++;
          break;
        }
        if (c === "\n" || c === "\r") break;
        i++;
      }
      tokens.push({ type: "other" });
      continue;
    }

    // String literal
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i + 1;
      i++;
      while (i < len) {
        const c = code[i];
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === quote) {
          break;
        }
        if (c === "\n" || c === "\r") break;
        i++;
      }
      const raw = code.slice(start, i);
      if (i < len && code[i] === quote) i++;
      tokens.push({ type: "string", raw });
      continue;
    }

    // Template literal
    if (ch === "`") {
      i++;
      scanTemplateChunk();
      continue;
    }

    // Track braces inside template literal `${ ... }` expressions
    if (ch === "{") {
      if (templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1]++;
      }
      tokens.push({ type: "punct", value: "{" });
      i++;
      continue;
    }
    if (ch === "}") {
      if (templateBraceStack.length > 0) {
        const top = templateBraceStack[templateBraceStack.length - 1];
        if (top === 0) {
          templateBraceStack.pop();
          tokens.push({ type: "punct", value: "}" });
          i++;
          scanTemplateChunk();
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1] = top - 1;
      }
      tokens.push({ type: "punct", value: "}" });
      i++;
      continue;
    }

    // Identifier / keyword
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i++;
      while (i < len && /[A-Za-z0-9_$]/.test(code[i])) i++;
      tokens.push({ type: "ident", value: code.slice(start, i) });
      continue;
    }

    // Number literal
    if (/[0-9]/.test(ch)) {
      i++;
      while (i < len && /[0-9A-Za-z_.]/.test(code[i])) i++;
      tokens.push({ type: "other" });
      continue;
    }

    // Punctuation
    tokens.push({ type: "punct", value: ch });
    i++;
  }

  return tokens;
}

function scanJsModuleDirectives(code: string): JsModuleScanResult {
  const tokens = tokenizeJs(code);
  const staticImports: string[] = [];
  let hasDynamicImport = false;
  let hasRequire = false;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type !== "ident") continue;

    const prev = i > 0 ? tokens[i - 1] : undefined;
    const next = i + 1 < tokens.length ? tokens[i + 1] : undefined;
    if (prev?.type === "punct" && prev.value === ".") continue;

    if (tok.value === "import") {
      if (next?.type === "punct" && next.value === "(") {
        hasDynamicImport = true;
        continue;
      }
      if (next?.type === "punct" && next.value === ".") {
        continue;
      }
      if (next?.type === "string") {
        staticImports.push(next.raw);
        continue;
      }
      if (
        next &&
        (next.type === "ident" ||
          (next.type === "punct" && (next.value === "*" || next.value === "{")))
      ) {
        let braceDepth = 0;
        for (let j = i + 1; j < tokens.length; j++) {
          const cur = tokens[j];
          if (cur.type === "punct" && cur.value === "{") {
            braceDepth++;
          } else if (cur.type === "punct" && cur.value === "}") {
            braceDepth = Math.max(0, braceDepth - 1);
          } else if (
            braceDepth === 0 &&
            cur.type === "ident" &&
            cur.value === "from"
          ) {
            const specTok = tokens[j + 1];
            if (specTok?.type === "string") {
              staticImports.push(specTok.raw);
            }
            break;
          } else if (
            braceDepth === 0 &&
            cur.type === "punct" &&
            cur.value === ";"
          ) {
            break;
          }
        }
      }
      continue;
    }

    if (tok.value === "export") {
      if (next?.type === "punct" && next.value === "*") {
        let j = i + 2;
        const asTok = tokens[j];
        if (
          asTok?.type === "ident" &&
          asTok.value === "as" &&
          tokens[j + 1]?.type === "ident"
        ) {
          j += 2;
        }
        const fromTok = tokens[j];
        const specTok = tokens[j + 1];
        if (
          fromTok?.type === "ident" &&
          fromTok.value === "from" &&
          specTok?.type === "string"
        ) {
          staticImports.push(specTok.raw);
        }
      } else if (next?.type === "punct" && next.value === "{") {
        let braceDepth = 1;
        let j = i + 2;
        while (j < tokens.length && braceDepth > 0) {
          const cur = tokens[j];
          if (cur.type === "punct" && cur.value === "{") braceDepth++;
          else if (cur.type === "punct" && cur.value === "}") braceDepth--;
          j++;
        }
        const fromTok = tokens[j];
        const specTok = tokens[j + 1];
        if (
          fromTok?.type === "ident" &&
          fromTok.value === "from" &&
          specTok?.type === "string"
        ) {
          staticImports.push(specTok.raw);
        }
      }
      continue;
    }

    if (tok.value === "require") {
      if (
        prev?.type === "ident" &&
        (prev.value === "function" ||
          prev.value === "class" ||
          prev.value === "const" ||
          prev.value === "let" ||
          prev.value === "var")
      ) {
        continue;
      }
      const resTok = tokens[i + 2];
      const parenTok = tokens[i + 3];
      if (next?.type === "punct" && next.value === "(") {
        hasRequire = true;
      } else if (
        next?.type === "punct" &&
        next.value === "." &&
        resTok?.type === "ident" &&
        resTok.value === "resolve" &&
        parenTok?.type === "punct" &&
        parenTok.value === "("
      ) {
        hasRequire = true;
      }
    }
  }

  return { staticImports, hasDynamicImport, hasRequire };
}

function hasUnsafeCssReference(css: string): boolean {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, " ");
  if (/@import\b/i.test(stripped)) return true;
  const urlRe = /url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi;
  let match: RegExpExecArray | null;
  while ((match = urlRe.exec(stripped)) !== null) {
    const target = match[2].trim();
    if (!target) continue;
    if (!/^data:/i.test(target) && !target.startsWith("#")) {
      return true;
    }
  }
  return false;
}

function findElementByTag(
  root: HtmlNode,
  tagName: string,
): HtmlElement | null {
  const target = tagName.toLowerCase();
  const stack: HtmlNode[] = [root];
  while (stack.length > 0) {
    const node = stack.shift()!;
    if (
      isHtmlElement(node) &&
      node.namespaceURI === parse5Html.NS.HTML &&
      node.tagName.toLowerCase() === target
    ) {
      return node;
    }
    if (hasChildNodes(node)) {
      for (const child of node.childNodes) {
        stack.push(child);
      }
    }
  }
  return null;
}

export function buildArtifactAppPreview(
  artifacts: CompanyArtifacts,
  office: Office,
  entryPath: string,
): ArtifactAppPreview | null {
  const cleanEntry = sanitizeArtifactPath(entryPath);
  if (!cleanEntry) return null;

  const entryExt = posix.extname(cleanEntry).toLowerCase();
  if (entryExt !== ".html" && entryExt !== ".htm") return null;

  const entry = artifacts.read(office, cleanEntry);
  if (!entry || entry.kind === "deliverable") return null;

  const appRoot = cleanEntry.includes("/")
    ? cleanEntry.slice(0, cleanEntry.lastIndexOf("/"))
    : "";

  const siblings = artifacts.listByPrefix(office, appRoot, MAX_SIBLING_FILES);
  const filesByPath = new Map<string, CompanyArtifact>();
  for (const artifact of siblings) {
    const key = normalizeArtifactKey(artifact.path);
    if (key) filesByPath.set(key, artifact);
  }
  filesByPath.set(cleanEntry, entry);

  const includedSet = new Set<string>([cleanEntry]);
  const warnings: string[] = [];
  const warningSet = new Set<string>();
  const addWarning = (message: string): void => {
    if (!warningSet.has(message)) {
      warningSet.add(message);
      warnings.push(message);
    }
  };

  function resolveRelativeArtifactPath(
    fromPath: string,
    href: string,
  ): string | null {
    const trimmed = href.trim();
    if (!trimmed || isIgnoredHref(trimmed)) return null;

    const cleanHref = trimmed.split(/[?#]/)[0].trim().replace(/\\/g, "/");
    if (!cleanHref || /[\x00-\x1f\x7f]/.test(cleanHref)) return null;

    if (cleanHref.startsWith("/")) {
      const normalized = posix.normalize(cleanHref);
      if (normalized === ".." || normalized.startsWith("../")) return null;
      const stripped = normalized.replace(/^\/+/, "");
      if (!stripped || stripped.split("/").includes("..")) return null;
      if (filesByPath.has(stripped)) return stripped;
      if (appRoot) {
        const underRoot = `${appRoot}/${stripped}`;
        if (filesByPath.has(underRoot)) return underRoot;
      }
      return null;
    }

    const fromDir = fromPath.includes("/")
      ? fromPath.slice(0, fromPath.lastIndexOf("/"))
      : "";
    const joined = fromDir ? `${fromDir}/${cleanHref}` : cleanHref;
    const normalized = posix.normalize(joined);
    if (
      !normalized ||
      normalized === "." ||
      normalized === ".." ||
      normalized.startsWith("../") ||
      normalized.startsWith("/")
    ) {
      return null;
    }
    const candidate = normalized.replace(/^(?:\.\/)+/, "");
    return filesByPath.has(candidate) ? candidate : null;
  }

  function resolveModuleArtifactPath(
    fromVirtualPath: string,
    specifier: string,
  ): { resolved: string | null; blocked: boolean } {
    if (
      !specifier ||
      /[\x00-\x1f\x7f]/.test(specifier) ||
      /\\(?:x|u)/i.test(specifier) ||
      /[?#\\%]/.test(specifier)
    ) {
      return { resolved: null, blocked: true };
    }
    if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
      return { resolved: null, blocked: true };
    }

    const fromDir = fromVirtualPath.includes("/")
      ? fromVirtualPath.slice(0, fromVirtualPath.lastIndexOf("/"))
      : "";
    const joined = fromDir ? `${fromDir}/${specifier}` : specifier;
    const normalized = posix.normalize(joined);
    if (
      !normalized ||
      normalized === "." ||
      normalized === ".." ||
      normalized.startsWith("../") ||
      normalized.startsWith("/")
    ) {
      return { resolved: null, blocked: true };
    }

    const base = normalized.replace(/^(?:\.\/)+/, "");
    const candidates: string[] = [base];
    for (const ext of MODULE_RESOLVE_EXTENSIONS) {
      candidates.push(`${base}${ext}`);
    }
    for (const ext of MODULE_INDEX_EXTENSIONS) {
      candidates.push(`${base}/index${ext}`);
    }

    for (const candidate of candidates) {
      if (posix.basename(candidate).toLowerCase() === "package.json") {
        return { resolved: null, blocked: true };
      }
      if (filesByPath.has(candidate)) {
        return { resolved: candidate, blocked: false };
      }
    }

    return { resolved: null, blocked: false };
  }

  function bundleScriptFromArtifacts(
    entryArtifactPath: string | null,
    inlineCode: string | null,
    fromDir: string,
  ): string | null {
    const virtualEntryPath =
      entryArtifactPath ??
      (fromDir ? `${fromDir}/${INLINE_VIRTUAL_BASENAME}` : INLINE_VIRTUAL_BASENAME);

    const entryContent =
      entryArtifactPath !== null
        ? filesByPath.get(entryArtifactPath)?.content
        : inlineCode;
    if (entryContent === undefined || entryContent === null) return null;

    // Step 1: BFS static validation across all reachable modules in filesByPath
    // so esbuild never sees an external, built-in, or host-filesystem reference.
    const reachableArtifacts = new Map<string, CompanyArtifact>();
    const visited = new Set<string>();
    const queue: { virtualPath: string; content: string; isInline: boolean }[] = [
      {
        virtualPath: virtualEntryPath,
        content: entryContent,
        isInline: entryArtifactPath === null,
      },
    ];

    if (entryArtifactPath !== null) {
      const entryArtifact = filesByPath.get(entryArtifactPath);
      if (!entryArtifact) return null;
      reachableArtifacts.set(entryArtifactPath, entryArtifact);
    }

    while (queue.length > 0) {
      const item = queue.shift()!;
      if (visited.has(item.virtualPath)) continue;
      visited.add(item.virtualPath);

      const ext = posix.extname(item.virtualPath).toLowerCase();
      const loader: Loader = item.isInline
        ? "js"
        : (SCRIPT_LOADERS[ext] ?? "js");

      if (loader === "json") {
        try {
          JSON.parse(item.content);
        } catch (err) {
          addWarning(
            `Failed to parse JSON module ${item.virtualPath}: ${formatErrorMessage(err)}`,
          );
          return null;
        }
        continue;
      }

      if (loader === "css") {
        if (hasUnsafeCssReference(item.content)) {
          addWarning(
            `External or unsupported CSS reference blocked in preview: ${item.virtualPath}`,
          );
          return null;
        }
        continue;
      }

      let transformedCode: string;
      try {
        transformedCode = transformSync(item.content, {
          loader,
          logLevel: "silent",
          legalComments: "none",
        }).code;
      } catch (err) {
        addWarning(
          `Failed to bundle script ${item.virtualPath}: ${formatErrorMessage(err)}`,
        );
        return null;
      }

      const variants =
        loader === "js" ? [item.content, transformedCode] : [transformedCode];
      const specifiers = new Set<string>();

      for (const variant of variants) {
        const scanned = scanJsModuleDirectives(variant);
        if (scanned.hasDynamicImport) {
          addWarning(
            `External or built-in import blocked in preview: dynamic import() in ${item.virtualPath}`,
          );
          return null;
        }
        if (scanned.hasRequire) {
          addWarning(
            `External or built-in import blocked in preview: require() in ${item.virtualPath}`,
          );
          return null;
        }
        for (const spec of scanned.staticImports) {
          specifiers.add(spec);
        }
      }

      for (const spec of specifiers) {
        const { resolved, blocked } = resolveModuleArtifactPath(
          item.virtualPath,
          spec,
        );
        if (blocked) {
          addWarning(
            `External or built-in import blocked in preview: ${spec}`,
          );
          return null;
        }
        if (!resolved) {
          addWarning(`Unresolved local import in preview: ${spec}`);
          return null;
        }
        const depArtifact = filesByPath.get(resolved);
        if (!depArtifact) {
          addWarning(`Unresolved local import in preview: ${spec}`);
          return null;
        }
        reachableArtifacts.set(resolved, depArtifact);
        if (!visited.has(resolved)) {
          queue.push({
            virtualPath: resolved,
            content: depArtifact.content,
            isInline: false,
          });
        }
      }
    }

    // Step 2: Materialize only the verified artifact graph into an isolated
    // temporary directory and bundle synchronously with esbuild.buildSync.
    const tempDir = mkdtempSync(join(tmpdir(), "au-preview-"));
    try {
      chmodSync(tempDir, 0o700);
      const realRoot = realpathSync(tempDir);

      // Stop esbuild from walking above realRoot for a host package.json.
      writeFileSync(join(realRoot, "package.json"), "{}\n", {
        encoding: "utf8",
        mode: 0o600,
      });

      const materializedToArtifact = new Map<string, string>();
      for (const [artifactPath, artifact] of reachableArtifacts.entries()) {
        const cleanRel = sanitizeArtifactPath(artifactPath);
        if (
          !cleanRel ||
          posix.basename(cleanRel).toLowerCase() === "package.json"
        ) {
          addWarning(`Unsafe artifact path blocked in preview: ${artifactPath}`);
          return null;
        }
        const absPath = resolve(realRoot, cleanRel);
        if (!absPath.startsWith(realRoot + sep)) {
          addWarning(`Path escape blocked in preview: ${artifactPath}`);
          return null;
        }
        mkdirSync(dirname(absPath), { recursive: true, mode: 0o700 });
        writeFileSync(absPath, artifact.content, {
          encoding: "utf8",
          mode: 0o600,
        });
        materializedToArtifact.set(absPath, artifactPath);
      }

      let inlineAbsPath: string | null = null;
      let entryAbsPath: string;
      if (entryArtifactPath === null) {
        const relInline = fromDir
          ? `${fromDir}/${INLINE_VIRTUAL_BASENAME}`
          : INLINE_VIRTUAL_BASENAME;
        inlineAbsPath = resolve(realRoot, relInline);
        if (!inlineAbsPath.startsWith(realRoot + sep)) {
          addWarning("Unsafe inline script path blocked in preview");
          return null;
        }
        mkdirSync(dirname(inlineAbsPath), { recursive: true, mode: 0o700 });
        writeFileSync(inlineAbsPath, entryContent, {
          encoding: "utf8",
          mode: 0o600,
        });
        entryAbsPath = inlineAbsPath;
      } else {
        entryAbsPath = resolve(realRoot, entryArtifactPath);
        if (!materializedToArtifact.has(entryAbsPath)) return null;
      }

      const buildResult = buildSync({
        entryPoints: [entryAbsPath],
        bundle: true,
        format: "iife",
        platform: "browser",
        target: "es2022",
        write: false,
        metafile: true,
        logLevel: "silent",
        outfile: join(realRoot, "__au_bundle__.js"),
        absWorkingDir: realRoot,
        nodePaths: [],
        tsconfigRaw: "{}",
        packages: "external",
        resolveExtensions: MODULE_RESOLVE_EXTENSIONS,
      });

      // Step 3: Post-build verification against esbuild's metafile.
      const metaInputs = Object.keys(buildResult.metafile?.inputs ?? {});
      const bundledArtifacts = new Set<string>();
      for (const inputRel of metaInputs) {
        const inputAbs = resolve(realRoot, inputRel);
        if (!inputAbs.startsWith(realRoot + sep)) {
          addWarning(
            `External or built-in import blocked in preview: ${inputRel}`,
          );
          return null;
        }
        if (inputAbs === inlineAbsPath) continue;
        const mappedArtifact = materializedToArtifact.get(inputAbs);
        if (!mappedArtifact) {
          addWarning(
            `External or built-in import blocked in preview: ${inputRel}`,
          );
          return null;
        }
        bundledArtifacts.add(mappedArtifact);
      }

      for (const outputMeta of Object.values(
        buildResult.metafile?.outputs ?? {},
      )) {
        for (const imp of outputMeta.imports ?? []) {
          if (imp.external) {
            addWarning(
              `External or built-in import blocked in preview: ${imp.path}`,
            );
            return null;
          }
        }
      }

      const jsOutput = buildResult.outputFiles?.find((f) =>
        f.path.endsWith(".js"),
      );
      if (!jsOutput) {
        addWarning(`Failed to bundle script ${virtualEntryPath}: empty output`);
        return null;
      }

      for (const artifactPath of bundledArtifacts) {
        includedSet.add(artifactPath);
      }

      return jsOutput.text;
    } catch (err) {
      addWarning(
        `Failed to bundle script ${virtualEntryPath}: ${formatErrorMessage(err)}`,
      );
      return null;
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  const doc = parseHtml(entry.content);

  // Extract <title> text (trimmed, max 120 chars; fallback to appRoot || cleanEntry)
  const titleEl = findElementByTag(doc, "title");
  const rawTitle = titleEl
    ? getTextContent(titleEl).replace(/\s+/g, " ").trim()
    : "";
  const title = (rawTitle || appRoot || cleanEntry).slice(0, MAX_TITLE_LENGTH);

  const deferredHeadScripts: HtmlElement[] = [];

  function rewriteChildren(parent: HtmlParentNode, inHead: boolean): void {
    const children = [...parent.childNodes];
    for (const child of children) {
      if (!isHtmlElement(child)) continue;

      const tag = child.tagName.toLowerCase();

      if (tag === "base") {
        defaultTreeAdapter.detachNode(child);
        addWarning("Stripped <base> tag in sandbox preview");
        continue;
      }

      if (tag === "meta") {
        const httpEquiv = getAttr(child, "http-equiv")?.trim().toLowerCase();
        if (httpEquiv === "refresh") {
          defaultTreeAdapter.detachNode(child);
          addWarning('Stripped <meta http-equiv="refresh"> in sandbox preview');
          continue;
        }
        continue;
      }

      if (tag === "link") {
        const href = getAttr(child, "href")?.trim() ?? "";
        const relTokens =
          getAttr(child, "rel")
            ?.trim()
            .toLowerCase()
            .split(/\s+/)
            .filter(Boolean) ?? [];

        if (href && isExternalUrl(href)) {
          defaultTreeAdapter.detachNode(child);
          addWarning(`Blocked external resource in sandbox preview: ${href}`);
          continue;
        }

        if (relTokens.includes("stylesheet") && href) {
          const resolvedCss = resolveRelativeArtifactPath(cleanEntry!, href);
          if (resolvedCss) {
            const cssArtifact = filesByPath.get(resolvedCss);
            if (cssArtifact) {
              includedSet.add(resolvedCss);
              const styleEl = createHtmlElement(
                "style",
                [],
                escapeInlineStyle(cssArtifact.content),
              );
              replaceChild(parent, child, styleEl);
              continue;
            }
          }
          if (!isIgnoredHref(href)) {
            defaultTreeAdapter.detachNode(child);
            addWarning(`Missing local stylesheet in preview: ${href}`);
            continue;
          }
        }

        if (
          (relTokens.includes("modulepreload") ||
            relTokens.includes("preload")) &&
          href &&
          !isIgnoredHref(href)
        ) {
          defaultTreeAdapter.detachNode(child);
          continue;
        }

        continue;
      }

      if (tag === "script") {
        const src = getAttr(child, "src")?.trim() ?? "";
        const rawType = getAttr(child, "type")?.trim().toLowerCase() ?? "";
        const isModule = rawType === "module";
        const isDefer = hasAttr(child, "defer");

        if (src) {
          if (isExternalUrl(src)) {
            defaultTreeAdapter.detachNode(child);
            addWarning(`Blocked external resource in sandbox preview: ${src}`);
            continue;
          }
          if (isIgnoredHref(src)) {
            defaultTreeAdapter.detachNode(child);
            addWarning(
              `Blocked unsupported script source in sandbox preview: ${src}`,
            );
            continue;
          }
          const resolvedScript = resolveRelativeArtifactPath(cleanEntry!, src);
          if (!resolvedScript) {
            defaultTreeAdapter.detachNode(child);
            addWarning(`Missing local script in preview: ${src}`);
            continue;
          }
          const bundled = bundleScriptFromArtifacts(
            resolvedScript,
            null,
            appRoot,
          );
          if (bundled === null) {
            defaultTreeAdapter.detachNode(child);
            continue;
          }
          const inlinedScript = createHtmlElement(
            "script",
            [],
            escapeInlineScript(bundled),
          );
          if (inHead && (isModule || isDefer)) {
            defaultTreeAdapter.detachNode(child);
            deferredHeadScripts.push(inlinedScript);
          } else {
            replaceChild(parent, child, inlinedScript);
          }
          continue;
        }

        // Inline <script> without src
        const body = getTextContent(child);
        if (isModule) {
          const scanned = scanJsModuleDirectives(body);
          if (
            scanned.staticImports.length > 0 ||
            scanned.hasDynamicImport ||
            scanned.hasRequire
          ) {
            const bundled = bundleScriptFromArtifacts(null, body, appRoot);
            if (bundled === null) {
              defaultTreeAdapter.detachNode(child);
              continue;
            }
            const inlinedScript = createHtmlElement(
              "script",
              [],
              escapeInlineScript(bundled),
            );
            if (inHead) {
              defaultTreeAdapter.detachNode(child);
              deferredHeadScripts.push(inlinedScript);
            } else {
              replaceChild(parent, child, inlinedScript);
            }
          } else {
            const safeModuleScript = createHtmlElement(
              "script",
              [{ name: "type", value: "module" }],
              escapeInlineScript(body),
            );
            replaceChild(parent, child, safeModuleScript);
          }
          continue;
        }

        if (JS_MIME_TYPES.has(rawType)) {
          const escapedBody = escapeInlineScript(body);
          if (escapedBody !== body) {
            const safeClassic = createHtmlElement(
              "script",
              child.attrs.map((a) => ({ name: a.name, value: a.value })),
              escapedBody,
            );
            replaceChild(parent, child, safeClassic);
          }
        }
        continue;
      }

      if (tag === "img") {
        const src = getAttr(child, "src")?.trim() ?? "";
        if (src && !isIgnoredHref(src)) {
          const resolvedImg = resolveRelativeArtifactPath(cleanEntry!, src);
          if (resolvedImg) {
            const imgArtifact = filesByPath.get(resolvedImg);
            const imgExt = posix.extname(resolvedImg).toLowerCase();
            const mime = IMAGE_MIME_BY_EXT[imgExt];
            if (imgArtifact && mime) {
              includedSet.add(resolvedImg);
              let dataUri: string;
              if (imgExt === ".svg") {
                dataUri =
                  "data:image/svg+xml;charset=utf-8," +
                  encodeURIComponent(imgArtifact.content);
              } else if (imgArtifact.content.trim().startsWith("data:image/")) {
                dataUri = imgArtifact.content.trim();
              } else {
                dataUri = `data:${mime};base64,${Buffer.from(imgArtifact.content, "utf8").toString("base64")}`;
              }
              setAttr(child, "src", dataUri);
            }
          }
        }
        continue;
      }

      const childInHead = inHead || tag === "head";
      if (isHtmlTemplate(child)) {
        rewriteChildren(child.content, false);
      } else if (hasChildNodes(child)) {
        rewriteChildren(child, childInHead);
      }
    }
  }

  rewriteChildren(doc, false);

  const cspMetaEl = createHtmlElement("meta", [
    { name: "http-equiv", value: "Content-Security-Policy" },
    { name: "content", value: PREVIEW_CSP },
  ]);
  const storageShimEl = createHtmlElement(
    "script",
    [],
    escapeInlineScript(STORAGE_SHIM_JS),
  );

  const headEl = findElementByTag(doc, "head");
  const bodyEl = findElementByTag(doc, "body");

  if (deferredHeadScripts.length > 0) {
    const targetParent = bodyEl ?? headEl;
    if (targetParent) {
      for (const scriptEl of deferredHeadScripts) {
        defaultTreeAdapter.appendChild(targetParent, scriptEl);
      }
    }
  }

  let html: string;
  if (headEl) {
    prependChildren(headEl, [cspMetaEl, storageShimEl]);
    html = serializeHtml(doc);
  } else {
    const injectedPrefix =
      `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">` +
      `<script>${escapeInlineScript(STORAGE_SHIM_JS)}</script>`;
    html = injectedPrefix + serializeHtml(doc);
  }

  return {
    path: cleanEntry,
    appRoot,
    title,
    html,
    filesIncluded: [...includedSet],
    warnings,
  };
}
