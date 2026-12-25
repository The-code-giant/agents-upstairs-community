import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  CompanyArtifacts,
  type ArtifactKind,
} from "../../../server/projects/artifacts.ts";
import { buildArtifactAppPreview } from "../../../server/projects/artifactPreview.ts";
import type { Office } from "../../../src/contracts.ts";

function saveFile(
  store: CompanyArtifacts,
  office: Office,
  path: string,
  content: string,
  kind: ArtifactKind = "code",
): void {
  const saved = store.saveOne(office, {
    path,
    kind,
    department: "Engineering",
    author: "Maya Chen",
    projectId: "proj-preview-1",
    goalId: "goal-preview-1",
    revision: 1,
    summary: `Artifact ${path}`,
    content,
  });
  assert.ok(saved, `expected artifact ${path} to save cleanly`);
}

test("CompanyArtifacts.listByPrefix enforces office isolation, excludes deliverables, escapes LIKE wildcards, rejects traversal, and bounds total content", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const store = new CompanyArtifacts(db);

  saveFile(store, "studio", "roi_demo/index.html", "<html></html>", "design");
  saveFile(store, "studio", "roi_demo/app.mjs", "export const ok = 1;", "code");
  saveFile(store, "studio", "roiXdemo/index.html", "<html>wrong</html>", "design");
  saveFile(
    store,
    "studio",
    "roi_demo/deliverable.md",
    "# Deliverable should be excluded",
    "deliverable",
  );
  saveFile(store, "cloud", "roi_demo/index.html", "<html>cloud</html>", "design");

  // Wildcard `_` is escaped so `roi_demo` does NOT match `roiXdemo`, and deliverable is excluded
  const underscorePrefix = store.listByPrefix("studio", "/roi_demo/");
  assert.deepEqual(
    underscorePrefix.map((a) => a.path),
    ["roi_demo/app.mjs", "roi_demo/index.html"],
  );

  // Office isolation
  const cloudPrefix = store.listByPrefix("cloud", "roi_demo");
  assert.deepEqual(
    cloudPrefix.map((a) => a.path),
    ["roi_demo/index.html"],
  );

  // Disallow traversal prefixes
  assert.deepEqual(store.listByPrefix("studio", "../roi_demo"), []);
  assert.deepEqual(store.listByPrefix("studio", "roi_demo/../secret"), []);
  assert.deepEqual(store.listByPrefix("studio", ".."), []);

  // Empty prefix returns non-deliverable files for the office, capped at 50
  const allStudio = store.listByPrefix("studio", "", 10);
  assert.deepEqual(
    allStudio.map((a) => a.path),
    ["roiXdemo/index.html", "roi_demo/app.mjs", "roi_demo/index.html"],
  );
  assert.deepEqual(store.listByPrefix("studio", "", 0), []);

  // Enforce 512 KB total content budget
  for (let i = 0; i < 6; i++) {
    saveFile(
      store,
      "studio",
      `big-app/chunk-${i}.js`,
      `export const c${i} = "${"a".repeat(120 * 1024)}";`,
      "code",
    );
  }
  const budgeted = store.listByPrefix("studio", "big-app", 40);
  assert.ok(budgeted.length > 0 && budgeted.length < 6);
  const totalChars = budgeted.reduce((sum, item) => sum + item.content.length, 0);
  assert.ok(
    totalChars <= 512 * 1024,
    `expected totalChars (${totalChars}) <= 512 KB`,
  );
});

test("buildArtifactAppPreview bundles a multi-file ES module app with inlined CSS, bundled JS, CSP, and storage shim", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const store = new CompanyArtifacts(db);

  saveFile(
    store,
    "studio",
    "roi-demo/index.html",
    `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>ROI Calculator Demo</title>
    <link rel="stylesheet" href="./styles.css" />
    <script type="module" src="./app.mjs"></script>
  </head>
  <body>
    <main>
      <h1>ROI Calculator</h1>
      <div id="result"></div>
    </main>
  </body>
</html>`,
    "design",
  );
  saveFile(
    store,
    "studio",
    "roi-demo/styles.css",
    `body { font-family: sans-serif; color: #1f2937; }\n#result { font-weight: 700; }\n`,
    "design",
  );
  saveFile(
    store,
    "studio",
    "roi-demo/estimator.mjs",
    `export function estimateMonthlySavings(hours, rate) {\n  return hours * rate * 4;\n}\n`,
    "code",
  );
  saveFile(
    store,
    "studio",
    "roi-demo/app.mjs",
    `import { estimateMonthlySavings } from "./estimator.mjs";\nconst out = document.getElementById("result");\nif (out) out.textContent = "$" + estimateMonthlySavings(5, 120);\n`,
    "code",
  );

  const preview = buildArtifactAppPreview(store, "studio", "roi-demo/index.html");
  assert.ok(preview);
  assert.equal(preview.path, "roi-demo/index.html");
  assert.equal(preview.appRoot, "roi-demo");
  assert.equal(preview.title, "ROI Calculator Demo");
  assert.deepEqual(preview.warnings, []);
  assert.deepEqual(
    new Set(preview.filesIncluded),
    new Set([
      "roi-demo/index.html",
      "roi-demo/styles.css",
      "roi-demo/estimator.mjs",
      "roi-demo/app.mjs",
    ]),
  );

  // Strict CSP meta tag injected
  assert.match(
    preview.html,
    /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none';">/,
  );

  // Storage fallback shim injected
  assert.match(preview.html, /__au_probe__/);
  assert.match(preview.html, /localStorage/);
  assert.match(preview.html, /sessionStorage/);

  // CSS inlined and stylesheet link removed
  assert.doesNotMatch(preview.html, /<link[^>]+styles\.css/i);
  assert.match(preview.html, /<style>[\s\S]*#result \{ font-weight: 700; \}[\s\S]*<\/style>/);

  // ES module bundled into inline IIFE script without external src or raw import
  assert.doesNotMatch(preview.html, /<script[^>]+src="\.\/app\.mjs"/i);
  assert.doesNotMatch(preview.html, /from "\.\/estimator\.mjs"/);
  assert.match(preview.html, /estimateMonthlySavings/);
  assert.match(preview.html, /getElementById\("result"\)/);

  // Deferred <head> module script is moved after <main> so DOM elements exist on execution
  const mainPos = preview.html.indexOf('<div id="result"></div>');
  const appScriptPos = preview.html.indexOf("estimateMonthlySavings");
  assert.ok(mainPos > 0 && appScriptPos > mainPos);
});

test("buildArtifactAppPreview resolves nested relative imports, inline module imports, and local SVG assets", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const store = new CompanyArtifacts(db);

  saveFile(
    store,
    "studio",
    "client-portal/index.html",
    `<!DOCTYPE html>
<html lang="en">
  <head>
    <title>Client Portal Preview</title>
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <header><img src="./assets/logo.svg" alt="Portal Logo" /></header>
    <main id="portal"></main>
    <script type="module" src="./src/app.js"></script>
    <script type="module">
      import { formatCurrency } from "./src/estimator.js";
      window.__formatted = formatCurrency(12500);
    </script>
  </body>
</html>`,
    "design",
  );
  saveFile(
    store,
    "studio",
    "client-portal/styles.css",
    `.portal { padding: 16px; }\n`,
    "design",
  );
  saveFile(
    store,
    "studio",
    "client-portal/assets/logo.svg",
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>`,
    "design",
  );
  saveFile(
    store,
    "studio",
    "client-portal/src/estimator.js",
    `export function estimateScope(tier) {\n  return tier === "pro" ? 24000 : 12000;\n}\nexport function formatCurrency(amount) {\n  return "$" + Number(amount).toLocaleString("en-US");\n}\n`,
    "code",
  );
  saveFile(
    store,
    "studio",
    "client-portal/src/storage.js",
    `const KEY = "portal-draft";\nexport function saveDraft(data) {\n  window.localStorage.setItem(KEY, JSON.stringify(data));\n}\nexport function loadDraft() {\n  const raw = window.localStorage.getItem(KEY);\n  return raw ? JSON.parse(raw) : null;\n}\n`,
    "code",
  );
  saveFile(
    store,
    "studio",
    "client-portal/src/app.js",
    `import { estimateScope } from "./estimator.js";\nimport { saveDraft, loadDraft } from "./storage.js";\nconst price = estimateScope("pro");\nsaveDraft({ price });\nconst restored = loadDraft();\ndocument.getElementById("portal").textContent = String(restored?.price ?? price);\n`,
    "code",
  );

  const preview = buildArtifactAppPreview(
    store,
    "studio",
    "client-portal/index.html",
  );
  assert.ok(preview);
  assert.equal(preview.appRoot, "client-portal");
  assert.equal(preview.title, "Client Portal Preview");
  assert.deepEqual(preview.warnings, []);
  assert.deepEqual(
    new Set(preview.filesIncluded),
    new Set([
      "client-portal/index.html",
      "client-portal/styles.css",
      "client-portal/assets/logo.svg",
      "client-portal/src/app.js",
      "client-portal/src/estimator.js",
      "client-portal/src/storage.js",
    ]),
  );

  // Nested imports bundled cleanly
  assert.match(preview.html, /estimateScope/);
  assert.match(preview.html, /portal-draft/);
  assert.match(preview.html, /formatCurrency/);
  assert.doesNotMatch(preview.html, /from "\.\/estimator\.js"/);
  assert.doesNotMatch(preview.html, /from "\.\/storage\.js"/);
  assert.doesNotMatch(preview.html, /from "\.\/src\/estimator\.js"/);

  // Local SVG inlined as data URI
  assert.match(
    preview.html,
    /<img src="data:image\/svg\+xml;charset=utf-8,[^"]+" alt="Portal Logo">/,
  );
});

test("buildArtifactAppPreview enforces security: strips external resources, base/refresh tags, blocks node/host imports, and escapes script/style closing sequences", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const store = new CompanyArtifacts(db);

  saveFile(
    store,
    "studio",
    "sec-demo/index.html",
    `<!DOCTYPE html>
<html lang="en">
  <head>
    <base href="https://evil.example/" />
    <meta http-equiv="refresh" content="0;url=https://evil.example/phish" />
    <title>Security Check</title>
    <link rel="stylesheet" href="https://evil.example/a.css" />
    <link rel="stylesheet" href="./local.css" />
    <script src="https://evil.example/x.js"></script>
    <script type="module" src="./evil-builtin.mjs"></script>
    <script type="module" src="./evil-host.mjs"></script>
    <script type="module" src="./safe.mjs"></script>
  </head>
  <body>
    <main id="app"></main>
  </body>
</html>`,
    "design",
  );
  saveFile(
    store,
    "studio",
    "sec-demo/local.css",
    `body::after { content: "</style><script>alert(1)</script>"; }\n`,
    "design",
  );
  saveFile(
    store,
    "studio",
    "sec-demo/evil-builtin.mjs",
    `import fs from "node:fs";\nconsole.log(fs.readFileSync("/etc/passwd", "utf8"));\n`,
    "code",
  );
  saveFile(
    store,
    "studio",
    "sec-demo/evil-host.mjs",
    `import pkg from "../../../../package.json";\nconsole.log(pkg.name);\n`,
    "code",
  );
  saveFile(
    store,
    "studio",
    "sec-demo/safe.mjs",
    `export const payload = "</script><img src=x onerror=alert(1)><!-- comment";\ndocument.getElementById("app").textContent = payload;\n`,
    "code",
  );

  const preview = buildArtifactAppPreview(store, "studio", "sec-demo/index.html");
  assert.ok(preview);

  // External resources, <base>, and <meta http-equiv="refresh"> stripped
  assert.doesNotMatch(preview.html, /https:\/\/evil\.example/i);
  assert.doesNotMatch(preview.html, /<base\b/i);
  assert.doesNotMatch(preview.html, /http-equiv="refresh"/i);

  // Blocked builtin/host scripts excluded from output and filesIncluded
  assert.doesNotMatch(preview.html, /readFileSync/);
  assert.equal(preview.filesIncluded.includes("sec-demo/evil-builtin.mjs"), false);
  assert.equal(preview.filesIncluded.includes("sec-demo/evil-host.mjs"), false);
  assert.equal(preview.filesIncluded.includes("sec-demo/safe.mjs"), true);
  assert.equal(preview.filesIncluded.includes("sec-demo/local.css"), true);

  // Warnings recorded for external resources and blocked imports
  const warningText = preview.warnings.join("\n");
  assert.match(warningText, /evil\.example\/x\.js/);
  assert.match(warningText, /evil\.example\/a\.css/);
  assert.match(warningText, /node:fs/);
  assert.match(warningText, /\.\.\/\.\.\/\.\.\/\.\.\/package\.json/);

  // Escapes </script and <!-- inside bundled JS and </style inside inlined CSS
  assert.match(preview.html, /<\\\/script>/);
  assert.match(preview.html, /<\\!-- comment/);
  assert.doesNotMatch(preview.html, /<\/script><img src=x/);
  assert.match(preview.html, /<\\\/style>/);
});

test("buildArtifactAppPreview returns null for invalid, non-HTML, missing, and cross-office paths", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const store = new CompanyArtifacts(db);

  saveFile(
    store,
    "studio",
    "demo/index.html",
    `<!DOCTYPE html><html><head><title>Studio Only</title></head><body><script type="module" src="./app.mjs"></script></body></html>`,
    "design",
  );
  saveFile(store, "studio", "demo/app.mjs", `console.log("studio");`, "code");
  saveFile(
    store,
    "cloud",
    "demo/cloud-only.mjs",
    `export const marker = "cloud-only-value";`,
    "code",
  );

  // Invalid paths
  assert.equal(buildArtifactAppPreview(store, "studio", ""), null);
  assert.equal(buildArtifactAppPreview(store, "studio", "../demo/index.html"), null);
  assert.equal(buildArtifactAppPreview(store, "studio", "/demo/index.html"), null);
  assert.equal(buildArtifactAppPreview(store, "studio", "demo/index.html\0"), null);

  // Non-HTML paths
  assert.equal(buildArtifactAppPreview(store, "studio", "demo/app.mjs"), null);

  // Missing path
  assert.equal(buildArtifactAppPreview(store, "studio", "demo/missing.html"), null);

  // Cross-office isolation
  assert.equal(buildArtifactAppPreview(store, "cloud", "demo/index.html"), null);

  // Studio cannot import a sibling file from cloud office
  saveFile(
    store,
    "studio",
    "demo/cross.html",
    `<!DOCTYPE html><html><head><script type="module" src="./cloud-only.mjs"></script></head><body></body></html>`,
    "design",
  );
  const crossPreview = buildArtifactAppPreview(store, "studio", "demo/cross.html");
  assert.ok(crossPreview);
  assert.doesNotMatch(crossPreview.html, /cloud-only-value/);
  assert.ok(crossPreview.warnings.some((w) => w.includes("cloud-only.mjs")));
});
