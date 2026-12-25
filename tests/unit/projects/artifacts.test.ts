import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CompanyArtifacts,
  extractArtifactFiles,
  inferArtifactKind,
  sanitizeArtifactPath,
} from "../../../server/projects/artifacts.ts";
import { hashText } from "../../../server/projects/projects.ts";

test("sanitizeArtifactPath accepts clean relative paths and rejects traversal, absolute, control and invalid chars", () => {
  assert.equal(sanitizeArtifactPath("src/App.tsx"), "src/App.tsx");
  assert.equal(
    sanitizeArtifactPath("./src/components/Button.tsx"),
    "src/components/Button.tsx",
  );
  assert.equal(
    sanitizeArtifactPath("src\\utils\\format.test.ts"),
    "src/utils/format.test.ts",
  );
  assert.equal(
    sanitizeArtifactPath("deliverables/engineering/api-spec-12345678.md"),
    "deliverables/engineering/api-spec-12345678.md",
  );
  assert.equal(sanitizeArtifactPath("a".repeat(120)), "a".repeat(120));

  // Reject path traversal
  assert.equal(sanitizeArtifactPath("../secret.txt"), undefined);
  assert.equal(sanitizeArtifactPath("src/../secret.txt"), undefined);
  assert.equal(sanitizeArtifactPath("./../secret.txt"), undefined);
  assert.equal(sanitizeArtifactPath(".."), undefined);

  // Reject absolute paths
  assert.equal(sanitizeArtifactPath("/etc/passwd"), undefined);
  assert.equal(sanitizeArtifactPath("\\etc\\passwd"), undefined);
  assert.equal(sanitizeArtifactPath(".//etc/passwd"), undefined);

  // Reject null bytes and control characters
  assert.equal(sanitizeArtifactPath("src/app\0.ts"), undefined);
  assert.equal(sanitizeArtifactPath("\0"), undefined);
  assert.equal(sanitizeArtifactPath("src/app\n.ts"), undefined);
  assert.equal(sanitizeArtifactPath("src/app\t.ts"), undefined);

  // Reject invalid characters, empty segments, trailing slash, length > 120, no alphanumeric
  assert.equal(sanitizeArtifactPath(""), undefined);
  assert.equal(sanitizeArtifactPath("   "), undefined);
  assert.equal(sanitizeArtifactPath("src/dir/"), undefined);
  assert.equal(sanitizeArtifactPath("src//App.tsx"), undefined);
  assert.equal(sanitizeArtifactPath("src/./App.tsx"), undefined);
  assert.equal(sanitizeArtifactPath("src/my file.ts"), undefined);
  assert.equal(sanitizeArtifactPath("src/app$1.ts"), undefined);
  assert.equal(sanitizeArtifactPath("C:\\Windows\\system.ini"), undefined);
  assert.equal(sanitizeArtifactPath("..."), undefined);
  assert.equal(sanitizeArtifactPath("---"), undefined);
  assert.equal(sanitizeArtifactPath("a".repeat(121)), undefined);
});

test("inferArtifactKind classifies test, code, design, data and spec files", () => {
  assert.equal(inferArtifactKind("src/app.test.ts"), "test");
  assert.equal(inferArtifactKind("src/app.spec.tsx"), "test");
  assert.equal(inferArtifactKind("src/__tests__/helper.js"), "test");
  assert.equal(inferArtifactKind("tests/unit/api.ts"), "test");
  assert.equal(inferArtifactKind("server/tests/api.ts"), "test");

  assert.equal(inferArtifactKind("src/App.tsx"), "code");
  assert.equal(inferArtifactKind("server/api.ts"), "code");
  assert.equal(inferArtifactKind("scripts/migrate.sql"), "code");
  assert.equal(inferArtifactKind("tools/check.py"), "code");

  assert.equal(inferArtifactKind("index.html"), "design");
  assert.equal(inferArtifactKind("styles/app.css"), "design");
  assert.equal(inferArtifactKind("assets/logo.svg"), "design");

  assert.equal(inferArtifactKind("config/settings.json"), "data");
  assert.equal(inferArtifactKind("deploy/service.yaml"), "data");
  assert.equal(inferArtifactKind("metrics/report.csv"), "data");

  assert.equal(inferArtifactKind("docs/architecture.md"), "spec");
});

test("extractArtifactFiles parses all fence formats, deduplicates latest, skips invalid/empty, and enforces caps", () => {
  const markdown = [
    "# Deliverable",
    "",
    "Plain fenced block without path should be ignored:",
    "```ts",
    "const ignored = true;",
    "```",
    "",
    "```file:src/App.tsx",
    "export const version = 1;",
    "```",
    "",
    "```html:index.html",
    "<main>Hello</main>",
    "```",
    "",
    '```tsx file="./src/App.tsx"',
    "export const version = 2;",
    "```",
    "",
    '```ts path="server/api.ts"',
    "export function ping() { return 'pong'; }",
    "```",
    "",
    "```tsx:src/empty.tsx",
    "   ",
    "```",
    "",
    "```ts:../escape.ts",
    "bad();",
    "```",
    "",
    '```ts file="/etc/passwd"',
    "root:x:0:0",
    "```",
  ].join("\n");

  const extracted = extractArtifactFiles(markdown);
  assert.equal(extracted.length, 3);

  const byPath = new Map(extracted.map((f) => [f.path, f]));
  assert.equal(byPath.get("src/App.tsx")?.kind, "code");
  assert.equal(byPath.get("src/App.tsx")?.content, "export const version = 2;");
  assert.equal(byPath.get("index.html")?.kind, "design");
  assert.equal(byPath.get("index.html")?.content, "<main>Hello</main>");
  assert.equal(byPath.get("server/api.ts")?.kind, "code");
  assert.equal(
    byPath.get("server/api.ts")?.content,
    "export function ping() { return 'pong'; }",
  );

  // Enforce 16-file cap and 24,000-char content cap
  const manyBlocks: string[] = [];
  for (let i = 1; i <= 20; i++) {
    manyBlocks.push(`\`\`\`ts:src/file-${i}.ts`);
    manyBlocks.push(i === 1 ? "x".repeat(30_000) : `export const n = ${i};`);
    manyBlocks.push("```");
  }
  const capped = extractArtifactFiles(manyBlocks.join("\n"));
  assert.equal(capped.length, 16);
  assert.equal(capped[0].path, "src/file-1.ts");
  assert.equal(capped[0].content.length, 24_000);
  assert.equal(capped[15].path, "src/file-16.ts");
});

test("CompanyArtifacts records deliverables, indexes without content, prioritizes & caps forProjects, and enforces office isolation", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const store = new CompanyArtifacts(db);

  assert.equal(store.mirrorRoot("studio"), undefined);

  const longOutput = [
    "# Release notes",
    "A".repeat(400),
    "",
    "```ts:src/widget.ts",
    "export const widget = () => 'ok';",
    "```",
    "",
    "```ts:tests/widget.test.ts",
    "import { widget } from '../src/widget.ts';",
    "if (widget() !== 'ok') throw new Error('fail');",
    "```",
    "",
    "```css:styles/widget.css",
    ".widget { color: green; }",
    "```",
  ].join("\n");

  const projectId = "12345678-aaaa-bbbb-cccc-111111111111";
  const saved = store.recordDeliverable("studio", {
    projectId,
    goalId: "goal-1",
    department: "Product Engineering",
    author: "Maya Chen",
    task: "Build interactive widget with unit coverage and styling",
    summary: "Implemented widget, CSS, and unit test",
    output: longOutput,
    revision: 2,
  });

  assert.equal(saved.length, 4);
  const deliverableMeta = saved.find((a) => a.kind === "deliverable")!;
  assert.ok(deliverableMeta);
  assert.equal(
    deliverableMeta.path,
    "deliverables/product-engineering/build-interactive-widget-with-unit-coverage-and-styling-12345678.md",
  );
  assert.ok(deliverableMeta.path.length <= 120);
  assert.equal(deliverableMeta.digest, hashText(longOutput));
  assert.equal(deliverableMeta.size, longOutput.length);

  // index excludes content and computes size
  const listed = store.index("studio", 10);
  assert.equal(listed.length, 4);
  for (const item of listed) {
    assert.equal("content" in item, false);
    assert.ok(item.size > 0);
  }
  assert.equal(store.index("studio", 2).length, 2);

  // read retrieves full content and normalizes relative paths
  const widget = store.read("studio", "./src/widget.ts");
  assert.ok(widget);
  assert.equal(widget.content, "export const widget = () => 'ok';");
  assert.equal(store.read("studio", "../escape.ts"), undefined);
  assert.equal(store.read("studio", "src/missing.ts"), undefined);

  // Office isolation: cloud cannot see studio artifacts
  assert.equal(store.index("cloud", 10).length, 0);
  assert.equal(store.read("cloud", "src/widget.ts"), undefined);
  assert.equal(store.forProjects("cloud", [projectId]).length, 0);

  // Same path in another office is isolated
  const cloudSaved = store.saveOne("cloud", {
    path: "src/widget.ts",
    kind: "code",
    department: "Engineering",
    author: "Noah Reed",
    projectId: "cloud-proj-1",
    goalId: "cloud-goal-1",
    revision: 1,
    summary: "Cloud widget",
    content: "export const cloud = true;",
  });
  assert.ok(cloudSaved);
  assert.equal(
    store.read("cloud", "src/widget.ts")?.content,
    "export const cloud = true;",
  );
  assert.equal(
    store.read("studio", "src/widget.ts")?.content,
    "export const widget = () => 'ok';",
  );

  // forProjects prioritizes code/test/design before deliverable and respects tight maxTotalChars budget
  const tight = store.forProjects("studio", [projectId], 160);
  assert.equal(tight.length, 3);
  assert.equal(tight[0].kind, "code");
  assert.equal(tight[1].kind, "test");
  assert.equal(tight[2].kind, "design");
  assert.ok(tight.reduce((sum, item) => sum + item.content.length, 0) <= 160);

  // With larger budget, deliverable comes after code/test/design and is truncated cleanly to stay within budget
  const partialDeliverable = store.forProjects("studio", [projectId], 350);
  assert.equal(partialDeliverable.length, 4);
  assert.equal(partialDeliverable[0].kind, "code");
  assert.equal(partialDeliverable[1].kind, "test");
  assert.equal(partialDeliverable[2].kind, "design");
  assert.equal(partialDeliverable[3].kind, "deliverable");
  assert.match(partialDeliverable[3].content, /\[truncated\]$/);
  const partialChars = partialDeliverable.reduce(
    (sum, item) => sum + item.content.length,
    0,
  );
  assert.ok(partialChars <= 350, `expected ${partialChars} <= 350`);

  // Very long task and department names still produce a valid <= 120 char deliverable path
  const longSaved = store.recordDeliverable("studio", {
    projectId: "fedcba98-0000-0000-0000-000000000000",
    goalId: "goal-long",
    department: "Enterprise Platform Architecture and Reliability Operations",
    author: "Maya Chen",
    task: "Design and document comprehensive end to end rollout checklist ".repeat(
      4,
    ),
    summary: "Long path test",
    output: "# Checklist\nDone.",
    revision: 1,
  });
  assert.equal(longSaved.length, 1);
  assert.ok(longSaved[0].path.length <= 120);
  assert.match(longSaved[0].path, /^deliverables\/[a-z0-9-]+\/[a-z0-9-]+-fedcba98\.md$/);
});

test("CompanyArtifacts rejects credentials via screenNote without throwing and mirrors clean files safely to disk", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "company-artifacts-")));
  const dbPath = join(dir, "office.db");
  const db = new DatabaseSync(dbPath);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const store = new CompanyArtifacts(db);
  const expectedRoot = join(dir, "artifacts", "studio");
  assert.equal(store.mirrorRoot("studio"), expectedRoot);
  assert.equal(store.mirrorRoot("../evil"), undefined);

  // Credential in content is skipped cleanly without throwing
  const leakedContent = store.saveOne("studio", {
    path: "config/secrets.ts",
    kind: "code",
    department: "Engineering",
    author: "Maya Chen",
    projectId: "proj-sec-1",
    summary: "Config file",
    content: "export const key = 'sk-1234567890abcdefghij';",
  });
  assert.equal(leakedContent, undefined);
  assert.equal(store.read("studio", "config/secrets.ts"), undefined);
  assert.equal(existsSync(join(expectedRoot, "config", "secrets.ts")), false);

  // Credential in summary is also skipped cleanly without throwing
  const leakedSummary = store.saveOne("studio", {
    path: "src/clean.ts",
    kind: "code",
    department: "Engineering",
    author: "Maya Chen",
    projectId: "proj-sec-1",
    summary: "api_key=supersecretvalue123",
    content: "export const ok = true;",
  });
  assert.equal(leakedSummary, undefined);
  assert.equal(store.read("studio", "src/clean.ts"), undefined);
  assert.equal(existsSync(join(expectedRoot, "src", "clean.ts")), false);

  // Clean deliverable + extracted code file are persisted to SQLite and mirrored on disk
  const cleanOutput = [
    "# API Summary",
    "",
    "```ts:server/health.ts",
    "export const health = () => ({ ok: true });",
    "```",
  ].join("\n");

  const saved = store.recordDeliverable("studio", {
    projectId: "abcdef12-0000-0000-0000-000000000000",
    goalId: "goal-health",
    department: "Platform",
    author: "Maya Chen",
    task: "Add health endpoint",
    summary: "Added health check helper",
    output: cleanOutput,
    revision: 1,
  });

  assert.equal(saved.length, 2);
  const mirroredCode = join(expectedRoot, "server", "health.ts");
  assert.equal(existsSync(mirroredCode), true);
  assert.equal(
    readFileSync(mirroredCode, "utf8"),
    "export const health = () => ({ ok: true });",
  );
  if (process.platform !== "win32") {
    assert.equal(statSync(mirroredCode).mode & 0o777, 0o600);
  }

  const mirroredDeliverable = join(
    expectedRoot,
    "deliverables",
    "platform",
    "add-health-endpoint-abcdef12.md",
  );
  assert.equal(existsSync(mirroredDeliverable), true);
  assert.equal(readFileSync(mirroredDeliverable, "utf8"), cleanOutput);
});

test("CompanyArtifacts.forGoalFiles returns non-deliverable files across goals newest-first, excludes project, enforces budgets & office isolation", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const store = new CompanyArtifacts(db);

  assert.deepEqual(store.forGoalFiles("studio", []), []);
  assert.deepEqual(store.forGoalFiles("studio", ["", "   "]), []);

  // Goal A, proj-1 (oldest, createdAt 1000): deliverable + code + test
  store.saveOne("studio", {
    path: "deliverables/engineering/goal-a-summary-proj1.md",
    kind: "deliverable",
    department: "Engineering",
    author: "Maya Chen",
    projectId: "proj-1",
    goalId: "goal-a",
    summary: "Goal A deliverable",
    content: "# Deliverable summary that must be excluded",
    createdAt: 1000,
  });
  store.saveOne("studio", {
    path: "src/estimator.js",
    kind: "code",
    department: "Engineering",
    author: "Maya Chen",
    projectId: "proj-1",
    goalId: "goal-a",
    summary: "Estimator logic",
    content: "export const estimate = (n) => n * 1000;",
    createdAt: 1000,
  });
  store.saveOne("studio", {
    path: "test/estimator.test.js",
    kind: "test",
    department: "Engineering",
    author: "Maya Chen",
    projectId: "proj-1",
    goalId: "goal-a",
    summary: "Estimator tests",
    content: "export const testCase = () => estimate(12);",
    createdAt: 1000,
  });

  // Goal B, proj-2 (createdAt 2000): deliverable + design + data
  store.saveOne("studio", {
    path: "deliverables/design/goal-b-summary-proj2.md",
    kind: "deliverable",
    department: "Design",
    author: "Ava Brooks",
    projectId: "proj-2",
    goalId: "goal-b",
    summary: "Goal B deliverable",
    content: "# Another deliverable that must be excluded",
    createdAt: 2000,
  });
  store.saveOne("studio", {
    path: "styles/portal.css",
    kind: "design",
    department: "Design",
    author: "Ava Brooks",
    projectId: "proj-2",
    goalId: "goal-b",
    summary: "Portal styles",
    content: ".portal { display: grid; gap: 1rem; }",
    createdAt: 2000,
  });
  store.saveOne("studio", {
    path: "config/pricing.json",
    kind: "data",
    department: "Design",
    author: "Ava Brooks",
    projectId: "proj-2",
    goalId: "goal-b",
    summary: "Pricing tiers",
    content: '{"moderate":12000,"large":24000}',
    createdAt: 2000,
  });

  // Goal B, proj-3 (createdAt 3000): spec file on project we will exclude
  store.saveOne("studio", {
    path: "docs/architecture.md",
    kind: "spec",
    department: "Engineering",
    author: "Maya Chen",
    projectId: "proj-3",
    goalId: "goal-b",
    summary: "Architecture spec",
    content: "# Architecture\nModular portal architecture.",
    createdAt: 3000,
  });

  // Unrelated goal-c in studio (createdAt 4000)
  store.saveOne("studio", {
    path: "src/unrelated.js",
    kind: "code",
    department: "Engineering",
    author: "Maya Chen",
    projectId: "proj-4",
    goalId: "goal-c",
    summary: "Unrelated goal",
    content: "export const unrelated = true;",
    createdAt: 4000,
  });

  // Same goal-a in a different office ("cloud") must remain isolated
  store.saveOne("cloud", {
    path: "src/cloud-only.js",
    kind: "code",
    department: "Engineering",
    author: "Noah Reed",
    projectId: "cloud-proj-1",
    goalId: "goal-a",
    summary: "Cloud file",
    content: "export const cloudOnly = true;",
    createdAt: 5000,
  });

  // Multi-goal query: excludes deliverables, excludes goal-c & cloud, newest first (createdAt DESC, rowid DESC)
  const acrossGoals = store.forGoalFiles("studio", [
    "goal-a",
    "goal-b",
    "goal-a",
    "",
  ]);
  assert.deepEqual(
    acrossGoals.map((a) => a.path),
    [
      "docs/architecture.md",
      "config/pricing.json",
      "styles/portal.css",
      "test/estimator.test.js",
      "src/estimator.js",
    ],
  );
  assert.equal(
    acrossGoals.some((a) => a.kind === "deliverable"),
    false,
  );
  assert.deepEqual(
    acrossGoals.map((a) => a.kind),
    ["spec", "data", "design", "test", "code"],
  );

  // Exclude excludeProjectId
  const withoutProj3 = store.forGoalFiles("studio", ["goal-a", "goal-b"], "proj-3");
  assert.deepEqual(
    withoutProj3.map((a) => a.path),
    [
      "config/pricing.json",
      "styles/portal.css",
      "test/estimator.test.js",
      "src/estimator.js",
    ],
  );

  // maxTotalChars === 0 returns metadata-only records with empty content and accurate size
  const metaOnly = store.forGoalFiles("studio", ["goal-a", "goal-b"], "proj-3", 0);
  assert.equal(metaOnly.length, 4);
  for (const item of metaOnly) {
    assert.equal(item.content, "");
    assert.ok(item.size > 0);
  }
  assert.equal(metaOnly[0].path, "config/pricing.json");
  assert.equal(metaOnly[0].size, '{"moderate":12000,"large":24000}'.length);

  // Positive maxTotalChars truncates cleanly within budget
  const bigContent = "export const payload = '" + "x".repeat(360) + "';";
  store.saveOne("studio", {
    path: "src/large-module.js",
    kind: "code",
    department: "Engineering",
    author: "Maya Chen",
    projectId: "proj-big",
    goalId: "goal-a",
    summary: "Large module",
    content: bigContent,
    createdAt: 3500,
  });
  const budgeted = store.forGoalFiles("studio", ["goal-a", "goal-b"], "proj-3", 120);
  assert.equal(budgeted.length, 1);
  assert.equal(budgeted[0].path, "src/large-module.js");
  assert.equal(budgeted[0].size, bigContent.length);
  assert.ok(budgeted[0].content.length <= 120);
  assert.match(budgeted[0].content, /\[truncated\]$/);

  // Office isolation
  const cloudFiles = store.forGoalFiles("cloud", ["goal-a", "goal-b"]);
  assert.deepEqual(
    cloudFiles.map((a) => a.path),
    ["src/cloud-only.js"],
  );
  assert.deepEqual(store.forGoalFiles("cloud", ["goal-b"]), []);

  // Caps goalIds at 10 and returned rows at 16
  const manyGoalIds: string[] = [];
  for (let i = 1; i <= 12; i++) {
    const gid = `cap-goal-${i}`;
    manyGoalIds.push(gid);
    for (let j = 1; j <= 2; j++) {
      store.saveOne("studio", {
        path: `src/cap-${i}-${j}.js`,
        kind: "code",
        department: "Engineering",
        author: "Maya Chen",
        projectId: `cap-proj-${i}`,
        goalId: gid,
        summary: `Cap file ${i}-${j}`,
        content: `export const v = ${i * 10 + j};`,
        createdAt: 6000 + i * 10 + j,
      });
    }
  }
  const capped = store.forGoalFiles("studio", manyGoalIds, undefined, 24_000);
  assert.equal(capped.length, 16);
  assert.equal(
    capped.some((a) => a.goalId === "cap-goal-11" || a.goalId === "cap-goal-12"),
    false,
  );
});
