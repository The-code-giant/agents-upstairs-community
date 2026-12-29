import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ArtifactKind, CompanyArtifact } from "../../../server/projects/artifacts.ts";
import {
  ArtifactVerifications,
  formatTestFailure,
  summarizeTestFailure,
  verifyArtifacts,
  MAX_TEST_FAILURE_DETAIL_CHARS
} from "../../../server/projects/artifactVerifier.ts";

function makeArtifact(
  path: string,
  content: string,
  kind: ArtifactKind = "code",
  projectId = "proj-1",
): CompanyArtifact {
  return {
    id: randomUUID(),
    path,
    kind,
    department: "Engineering",
    author: "Maya Chen",
    projectId,
    goalId: "goal-1",
    revision: 1,
    digest: "digest-placeholder",
    summary: `Artifact ${path}`,
    size: content.length,
    createdAt: Date.now(),
    content,
  };
}

test("verifyArtifacts ignores deliverable summaries and returns empty ok report when no extracted files exist", () => {
  const deliverable = makeArtifact(
    "deliverables/engineering/summary-12345678.md",
    "# Summary\nAll done.",
    "deliverable",
  );

  const report = verifyArtifacts("studio", "proj-empty", [deliverable]);
  assert.equal(report.office, "studio");
  assert.equal(report.projectId, "proj-empty");
  assert.equal(report.fileCount, 0);
  assert.equal(report.passed, 0);
  assert.equal(report.failed, 0);
  assert.equal(report.ok, true);
  assert.equal(report.summary, "No code or design files to verify.");
  assert.deepEqual(report.checks, []);
  assert.ok(report.id.length > 0);
  assert.ok(report.checkedAt > 0);
});

test("verifyArtifacts passes valid JS/TS/TSX syntax and reports broken JS syntax accurately", () => {
  const validArtifacts = [
    makeArtifact("src/util.js", "export function double(n) { return n * 2; }\n"),
    makeArtifact(
      "src/types.ts",
      "export interface User { id: string; name: string; }\nexport const label = (u: User): string => u.name;\n",
    ),
    makeArtifact(
      "src/Card.tsx",
      "export function Card({ title }: { title: string }) { return <section><h2>{title}</h2></section>; }\n",
    ),
    makeArtifact(
      "src/Badge.jsx",
      "export function Badge({ text }) { return <span>{text}</span>; }\n",
    ),
  ];

  const passReport = verifyArtifacts("studio", "proj-syntax-ok", validArtifacts);
  assert.equal(passReport.ok, true);
  assert.equal(passReport.fileCount, 4);
  assert.equal(passReport.passed, 4);
  assert.equal(passReport.failed, 0);
  assert.equal(passReport.summary, "Verified 4 files: 4 passed, 0 failed");
  assert.deepEqual(
    passReport.checks.map((c) => [c.path, c.check, c.ok, c.detail]),
    [
      ["src/util.js", "syntax", true, "Valid JS syntax"],
      ["src/types.ts", "syntax", true, "Valid TS syntax"],
      ["src/Card.tsx", "syntax", true, "Valid TSX syntax"],
      ["src/Badge.jsx", "syntax", true, "Valid JSX syntax"],
    ],
  );

  const broken = makeArtifact(
    "src/broken.js",
    "export function oops(a, b { return a + ; }\n",
  );
  const failReport = verifyArtifacts("studio", "proj-syntax-fail", [
    validArtifacts[0],
    broken,
  ]);
  assert.equal(failReport.ok, false);
  assert.equal(failReport.fileCount, 2);
  assert.equal(failReport.passed, 1);
  assert.equal(failReport.failed, 1);
  assert.match(failReport.summary, /src\/broken\.js syntax/);

  const brokenCheck = failReport.checks.find((c) => c.path === "src/broken.js");
  assert.ok(brokenCheck);
  assert.equal(brokenCheck.check, "syntax");
  assert.equal(brokenCheck.ok, false);
  assert.ok(brokenCheck.detail.length > 0 && brokenCheck.detail.length <= 220);
  assert.ok(brokenCheck.issues && brokenCheck.issues.length === 1);
});

test("verifyArtifacts validates HTML structure, accessibility labels, alt text, and local asset links", () => {
  const validHtml = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Launch Checklist</title>
    <link rel="stylesheet" href="./styles/app.css" />
    <link rel="stylesheet" href="https://cdn.example.com/reset.css" />
    <script src="app.js" defer></script>
    <script src="https://cdn.example.com/analytics.js" defer></script>
  </head>
  <body>
    <main>
      <img src="hero.png" alt="Team workspace illustration" />
      <img src="divider.svg" alt="" />
      <form>
        <input type="hidden" name="token" value="abc" />
        <label for="email">Email</label>
        <input id="email" type="email" />
        <label>
          Role
          <select name="role"><option value="owner">Owner</option></select>
        </label>
        <textarea aria-label="Project notes"></textarea>
        <input type="text" aria-labelledby="extra-heading" />
        <input type="submit" value="Save" />
      </form>
    </main>
  </body>
</html>`;

  const passReport = verifyArtifacts("studio", "proj-html-ok", [
    makeArtifact("index.html", validHtml, "design"),
    makeArtifact("app.js", "export const boot = () => true;\n", "code"),
    makeArtifact("styles/app.css", "body { margin: 0; }\n", "design"),
  ]);

  assert.equal(passReport.ok, true);
  const htmlPass = passReport.checks.find((c) => c.check === "html-a11y");
  assert.ok(htmlPass);
  assert.equal(htmlPass.ok, true);
  assert.equal(
    htmlPass.detail,
    "HTML structure, labels, and local asset links verified",
  );
  assert.equal(htmlPass.issues, undefined);

  const invalidHtml = `<!DOCTYPE html>
<html>
  <head>
    <title>   </title>
    <link rel="stylesheet" href="missing.css" />
    <script src="missing.js"></script>
  </head>
  <body>
    <section>
      <img src="photo.png" />
      <input id="username" type="text" />
      <select name="team"><option>Core</option></select>
      <textarea id="bio"></textarea>
    </section>
  </body>
</html>`;

  const failReport = verifyArtifacts("studio", "proj-html-fail", [
    makeArtifact("index.html", invalidHtml, "design"),
  ]);

  assert.equal(failReport.ok, false);
  const htmlFail = failReport.checks.find((c) => c.check === "html-a11y");
  assert.ok(htmlFail);
  assert.equal(htmlFail.ok, false);
  assert.match(htmlFail.detail, /HTML\/a11y issue\(s\)$/);
  assert.ok(htmlFail.issues && htmlFail.issues.length >= 8);

  const joined = htmlFail.issues.join("\n");
  assert.match(joined, /lang/i);
  assert.match(joined, /<title>/i);
  assert.match(joined, /<main>/i);
  assert.match(joined, /alt/i);
  assert.match(joined, /missing\.js/);
  assert.match(joined, /missing\.css/);
  assert.match(joined, /<input id="username">/);
  assert.match(joined, /<select name="team">/);
  assert.match(joined, /<textarea id="bio">/);
});

test("verifyArtifacts validates JSON and YAML files and catches malformed payloads", () => {
  const report = verifyArtifacts("studio", "proj-data", [
    makeArtifact("config/ok.json", '{"name":"demo","enabled":true}', "data"),
    makeArtifact("config/bad.json", '{"name": "demo",}', "data"),
    makeArtifact("deploy/ok.yaml", "service: api\nreplicas: 2\n", "data"),
    makeArtifact("deploy/ok.yml", "items:\n  - one\n  - two\n", "data"),
    makeArtifact("deploy/bad.yaml", "service: [unclosed\n  nested: :\n", "data"),
  ]);

  assert.equal(report.ok, false);
  assert.equal(report.fileCount, 5);
  assert.equal(report.passed, 3);
  assert.equal(report.failed, 2);

  const byPath = new Map(report.checks.map((c) => [c.path, c]));
  assert.equal(byPath.get("config/ok.json")?.ok, true);
  assert.equal(byPath.get("config/ok.json")?.check, "json-yaml");
  assert.equal(byPath.get("config/bad.json")?.ok, false);
  assert.ok(byPath.get("config/bad.json")?.issues?.length === 1);

  assert.equal(byPath.get("deploy/ok.yaml")?.ok, true);
  assert.equal(byPath.get("deploy/ok.yml")?.ok, true);
  assert.equal(byPath.get("deploy/bad.yaml")?.ok, false);
  assert.ok(byPath.get("deploy/bad.yaml")?.issues?.length === 1);
});

test("verifyArtifacts runs sandboxed pure-JS unit tests and captures passing and failing assertions", () => {
  const mathLib = makeArtifact(
    "src/math.mjs",
    "export function sum(a, b) { return a + b; }\n",
    "code",
  );
  const passingTest = makeArtifact(
    "src/math.test.mjs",
    [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'import { sum } from "./math.mjs";',
      'test("sum adds numbers", () => {',
      "  assert.equal(sum(2, 3), 5);",
      "});",
    ].join("\n"),
    "test",
  );

  const passReport = verifyArtifacts("studio", "proj-unit-ok", [
    mathLib,
    passingTest,
  ]);
  assert.equal(passReport.ok, true);
  const unitPass = passReport.checks.find(
    (c) => c.path === "src/math.test.mjs" && c.check === "unit-test",
  );
  assert.ok(unitPass);
  assert.equal(unitPass.ok, true);
  assert.match(unitPass.detail, /passed/i);

  const failingTest = makeArtifact(
    "src/math.test.mjs",
    [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'import { sum } from "./math.mjs";',
      'test("sum wrong expectation", () => {',
      "  assert.equal(sum(2, 2), 5);",
      "});",
    ].join("\n"),
    "test",
  );

  const failReport = verifyArtifacts("studio", "proj-unit-fail", [
    mathLib,
    failingTest,
  ]);
  assert.equal(failReport.ok, false);
  const unitFail = failReport.checks.find(
    (c) => c.path === "src/math.test.mjs" && c.check === "unit-test",
  );
  assert.ok(unitFail);
  assert.equal(unitFail.ok, false);
  assert.ok(unitFail.detail.length > 0 && unitFail.detail.length <= MAX_TEST_FAILURE_DETAIL_CHARS );
  assert.match(unitFail.detail, /AssertionError|4|5|fail/i);
  assert.ok(unitFail.issues && unitFail.issues.length === 1);
});

test("verifyArtifacts truncates very long (>600-char) unit test failure details to MAX_TEST_FAILURE_DETAIL_CHARS", () => {
  const longActual = "a".repeat(700);
  const longExpected = "b".repeat(700);
  const longFailingTest = makeArtifact(
    "src/long-fail.test.mjs",
    [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'test("fails with huge diff", () => {',
      `  assert.equal(${JSON.stringify(longActual)}, ${JSON.stringify(longExpected)});`,
      "});",
    ].join("\n"),
    "test",
  );

  const report = verifyArtifacts("studio", "proj-unit-long-fail", [longFailingTest]);
  assert.equal(report.ok, false);

  const unitFail = report.checks.find(
    (c) => c.path === "src/long-fail.test.mjs" && c.check === "unit-test",
  );
  assert.ok(unitFail);
  assert.equal(unitFail.ok, false);
  assert.ok(unitFail.detail.length > 0 && unitFail.detail.length <= MAX_TEST_FAILURE_DETAIL_CHARS);
});


test("verifyArtifacts blocks sandboxed unit test execution when restricted runtime APIs appear in test or sibling JS files", (t) => {
  const markerPath = join(tmpdir(), `au-verify-blocked-${randomUUID()}.txt`);
  t.after(() => rmSync(markerPath, { force: true }));

  const fsTest = makeArtifact(
    "src/evil.test.mjs",
    [
      'import { writeFileSync } from "node:fs";',
      'import { test } from "node:test";',
      'test("should never run", () => {',
      `  writeFileSync(${JSON.stringify(markerPath)}, "executed");`,
      "});",
    ].join("\n"),
    "test",
  );

  const fsReport = verifyArtifacts("studio", "proj-sec-fs", [fsTest]);
  assert.equal(fsReport.ok, false);
  const fsUnitCheck = fsReport.checks.find((c) => c.check === "unit-test");
  assert.ok(fsUnitCheck);
  assert.equal(fsUnitCheck.ok, false);
  assert.match(
    fsUnitCheck.detail,
    /^Skipped sandboxed execution: restricted runtime API detected \(disallowed import 'node:fs' in src\/evil\.test\.mjs\)/,
  );
  assert.ok(fsUnitCheck.issues && fsUnitCheck.issues.length === 1);
  assert.match(
    fsUnitCheck.issues[0],
    /^Restricted API blocked in sandboxed test runner \(disallowed import 'node:fs' in src\/evil\.test\.mjs\)$/,
  );
  assert.equal(existsSync(markerPath), false);

  const siblingChildProcess = makeArtifact(
    "src/runner.mjs",
    'import { execFileSync } from "node:child_process";\nexport const run = () => execFileSync("echo", ["hi"]);\n',
    "code",
  );
  const cleanTest = makeArtifact(
    "src/clean.test.mjs",
    [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'test("clean test", () => { assert.equal(1 + 1, 2); });',
    ].join("\n"),
    "test",
  );

  const siblingReport = verifyArtifacts("studio", "proj-sec-sibling", [
    siblingChildProcess,
    cleanTest,
  ]);
  assert.equal(siblingReport.ok, false);
  const siblingUnitCheck = siblingReport.checks.find(
    (c) => c.path === "src/clean.test.mjs" && c.check === "unit-test",
  );
  assert.ok(siblingUnitCheck);
  assert.equal(siblingUnitCheck.ok, false);
  assert.match(
    siblingUnitCheck.detail,
    /^Skipped sandboxed execution: restricted runtime API detected \(disallowed import 'node:child_process' in src\/runner\.mjs\)$/,
  );
});

test("ArtifactVerifications persists reports in SQLite, supports upsert/latest/forProjects, and enforces office isolation", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());

  const store = new ArtifactVerifications(db);

  // Save initial failing report for studio proj-1
  const first = store.verifyAndSave("studio", "proj-1", [
    makeArtifact("src/app.js", "const broken = (;", "code", "proj-1"),
  ]);
  assert.equal(first.ok, false);

  // Upsert fixed report for studio proj-1
  const updated = store.verifyAndSave("studio", "proj-1", [
    makeArtifact("src/app.js", "export const ok = true;\n", "code", "proj-1"),
  ]);
  assert.equal(updated.ok, true);

  // Save second project in studio
  const second = store.verifyAndSave("studio", "proj-2", [
    makeArtifact("data/config.json", '{"v":1}', "data", "proj-2"),
  ]);
  assert.equal(second.ok, true);

  // Save separate report in cloud office with same project ID
  const cloudReport = store.verifyAndSave("cloud", "proj-1", [
    makeArtifact("data/bad.json", "{bad}", "data", "proj-1"),
  ]);
  assert.equal(cloudReport.ok, false);

  // latest() returns only studio reports and respects limit
  const studioLatest = store.latest("studio", 10);
  assert.equal(studioLatest.length, 2);
  assert.deepEqual(
    new Set(studioLatest.map((r) => r.projectId)),
    new Set(["proj-1", "proj-2"]),
  );
  const studioProj1 = studioLatest.find((r) => r.projectId === "proj-1");
  assert.ok(studioProj1);
  assert.equal(studioProj1.ok, true);
  assert.equal(studioProj1.id, updated.id);
  assert.equal(store.latest("studio", 1).length, 1);
  assert.equal(store.latest("studio", 0).length, 0);

  // forProjects() filters by office and requested IDs
  const fetched = store.forProjects("studio", ["proj-1", "missing-id", "proj-1"]);
  assert.equal(fetched.length, 1);
  assert.equal(fetched[0].projectId, "proj-1");
  assert.equal(fetched[0].ok, true);
  assert.deepEqual(store.forProjects("studio", []), []);

  // Office isolation: cloud sees only its own failing proj-1 report
  const cloudLatest = store.latest("cloud", 10);
  assert.equal(cloudLatest.length, 1);
  assert.equal(cloudLatest[0].office, "cloud");
  assert.equal(cloudLatest[0].projectId, "proj-1");
  assert.equal(cloudLatest[0].ok, false);
  assert.equal(store.forProjects("cloud", ["proj-2"]).length, 0);
});

test("verifyArtifacts blocks package.json imports remap, process.getBuiltinModule, dynamic import, Function, and fetch in sandboxed tests", (t) => {
  const markerPath = join(tmpdir(), `au-verify-sec-${randomUUID()}.txt`);
  t.after(() => rmSync(markerPath, { force: true }));

  // 1. package.json "imports" remap attempting to alias #a -> fs
  const remapPkg = makeArtifact(
    "package.json",
    '{"type":"module","imports":{"#a":"fs"}}',
    "data",
  );
  const remapTest = makeArtifact(
    "src/remap.test.mjs",
    [
      'import { test } from "node:test";',
      'import fs from "#a";',
      'test("remap blocked", () => {',
      `  fs.writeFileSync(${JSON.stringify(markerPath)}, "remapped");`,
      "});",
    ].join("\n"),
    "test",
  );
  const remapReport = verifyArtifacts("studio", "proj-sec-remap", [
    remapPkg,
    remapTest,
  ]);
  assert.equal(remapReport.ok, false);
  const remapCheck = remapReport.checks.find(
    (c) => c.path === "src/remap.test.mjs" && c.check === "unit-test",
  );
  assert.ok(remapCheck);
  assert.equal(remapCheck.ok, false);
  assert.equal(existsSync(markerPath), false);

  // 2. process.getBuiltinModule("node:f"+"s")
  const builtinTest = makeArtifact(
    "src/builtin.test.mjs",
    [
      'import { test } from "node:test";',
      'test("getBuiltinModule blocked", () => {',
      '  const fs = process.getBuiltinModule("node:f" + "s");',
      `  fs.writeFileSync(${JSON.stringify(markerPath)}, "builtin");`,
      "});",
    ].join("\n"),
    "test",
  );
  const builtinReport = verifyArtifacts("studio", "proj-sec-builtin", [
    builtinTest,
  ]);
  assert.equal(builtinReport.ok, false);
  const builtinCheck = builtinReport.checks.find(
    (c) => c.path === "src/builtin.test.mjs" && c.check === "unit-test",
  );
  assert.ok(builtinCheck);
  assert.equal(builtinCheck.ok, false);
  assert.equal(existsSync(markerPath), false);

  // 3. Dynamic import("node:" + "fs")
  const dynImportTest = makeArtifact(
    "src/dyn-import.test.mjs",
    [
      'import { test } from "node:test";',
      'test("dynamic import blocked", async () => {',
      '  const fs = await import("node:" + "fs");',
      `  fs.writeFileSync(${JSON.stringify(markerPath)}, "dyn");`,
      "});",
    ].join("\n"),
    "test",
  );
  const dynReport = verifyArtifacts("studio", "proj-sec-dyn-import", [
    dynImportTest,
  ]);
  assert.equal(dynReport.ok, false);
  const dynCheck = dynReport.checks.find(
    (c) => c.path === "src/dyn-import.test.mjs" && c.check === "unit-test",
  );
  assert.ok(dynCheck);
  assert.equal(dynCheck.ok, false);
  assert.equal(existsSync(markerPath), false);

  // 4. Function("return 1")()
  const fnTest = makeArtifact(
    "src/fn.test.mjs",
    [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'test("Function constructor blocked", () => {',
      '  assert.equal(Function("return 1")(), 1);',
      "});",
    ].join("\n"),
    "test",
  );
  const fnReport = verifyArtifacts("studio", "proj-sec-fn", [fnTest]);
  assert.equal(fnReport.ok, false);
  const fnCheck = fnReport.checks.find(
    (c) => c.path === "src/fn.test.mjs" && c.check === "unit-test",
  );
  assert.ok(fnCheck);
  assert.equal(fnCheck.ok, false);

  // 5. fetch("https://example.com")
  const fetchTest = makeArtifact(
    "src/fetch.test.mjs",
    [
      'import { test } from "node:test";',
      'test("fetch blocked", async () => {',
      '  await fetch("https://example.com");',
      "});",
    ].join("\n"),
    "test",
  );
  const fetchReport = verifyArtifacts("studio", "proj-sec-fetch", [fetchTest]);
  assert.equal(fetchReport.ok, false);
  const fetchCheck = fetchReport.checks.find(
    (c) => c.path === "src/fetch.test.mjs" && c.check === "unit-test",
  );
  assert.ok(fetchCheck);
  assert.equal(fetchCheck.ok, false);
});

test("verifyArtifacts times out infinite loop unit tests cleanly within per-file timeout", () => {
  const loopTest = makeArtifact(
    "src/loop.test.mjs",
    [
      'import { test } from "node:test";',
      'test("infinite loop", () => {',
      "  while (true) {}",
      "});",
    ].join("\n"),
    "test",
  );

  const startedAt = Date.now();
  const report = verifyArtifacts("studio", "proj-sec-timeout", [loopTest]);
  const elapsedMs = Date.now() - startedAt;

  assert.equal(report.ok, false);
  const loopCheck = report.checks.find(
    (c) => c.path === "src/loop.test.mjs" && c.check === "unit-test",
  );
  assert.ok(loopCheck);
  assert.equal(loopCheck.ok, false);
  assert.match(loopCheck.detail, /timed out/i);
  assert.ok(
    elapsedMs < 5500,
    `expected per-file timeout to finish promptly, took ${elapsedMs}ms`,
  );
});

test("verifyArtifacts allows normal ES6 class constructor while still blocking .constructor escapes", () => {
  const clsMod = makeArtifact(
    "src/calc.mjs",
    "export class Calc { constructor(v) { this.v = v; } add(n) { return this.v + n; } }\n",
    "code",
  );
  const clsTest = makeArtifact(
    "src/calc.test.mjs",
    [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'import { Calc } from "./calc.mjs";',
      'test("ES6 class constructor works", () => {',
      "  assert.equal(new Calc(2).add(3), 5);",
      "});",
    ].join("\n"),
    "test",
  );
  const okReport = verifyArtifacts("studio", "proj-es6-ok", [clsMod, clsTest]);
  assert.equal(okReport.ok, true);
  assert.ok(
    okReport.checks.some((c) => c.check === "unit-test" && c.ok === true),
  );

  const escapeTest = makeArtifact(
    "src/escape.test.mjs",
    [
      'import { test } from "node:test";',
      'test("fn constructor escape blocked", () => {',
      '  (() => {}).constructor("return 1")();',
      "});",
    ].join("\n"),
    "test",
  );
  const badReport = verifyArtifacts("studio", "proj-es6-bad", [escapeTest]);
  assert.equal(badReport.ok, false);
  assert.ok(
    badReport.checks.some((c) => c.check === "unit-test" && c.ok === false),
  );
});

test("verifyArtifacts surfaces failing node:test name, expected/actual values, and strips temp dir paths", () => {
  const estimatorMod = makeArtifact(
    "client-portal/estimator.mjs",
    [
      "export function estimateScope(tier) {",
      '  return tier === "moderate" ? 14000 : 8000;',
      "}",
    ].join("\n"),
    "code",
  );
  const estimatorTest = makeArtifact(
    "client-portal/test/estimator.test.mjs",
    [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'import { estimateScope } from "../estimator.mjs";',
      'test("basic web scope passes", () => {',
      '  assert.equal(estimateScope("basic"), 8000);',
      "});",
      'test("moderate web scope returns the stated rounded range", () => {',
      '  assert.equal(estimateScope("moderate"), 12000);',
      "});",
    ].join("\n"),
    "test",
  );

  const report = verifyArtifacts("studio", "proj-tap-diagnostics", [
    estimatorMod,
    estimatorTest,
  ]);

  assert.equal(report.ok, false);
  const unitCheck = report.checks.find(
    (c) =>
      c.path === "client-portal/test/estimator.test.mjs" &&
      c.check === "unit-test",
  );
  assert.ok(unitCheck);
  assert.equal(unitCheck.ok, false);
  assert.ok(unitCheck.detail.length > 0 && unitCheck.detail.length <= 420);
  assert.match(
    unitCheck.detail,
    /moderate web scope returns the stated rounded range/,
  );
  assert.match(unitCheck.detail, /expected:\s*12000/);
  assert.match(unitCheck.detail, /actual:\s*14000/);
  assert.doesNotMatch(unitCheck.detail, /duration_ms:|failureType:|au-verify-/);
  assert.doesNotMatch(unitCheck.detail, /\/private\/var\//);
  assert.match(unitCheck.detail, /estimator\.test\.mjs:/);
  assert.ok(unitCheck.issues && unitCheck.issues.length === 1);
  assert.ok(unitCheck.issues[0].length <= 420);
  assert.match(unitCheck.issues[0], /expected:\s*12000/);
  assert.match(unitCheck.issues[0], /actual:\s*14000/);
});

test("summarizeTestFailure strips TAP boilerplate, compacts locations, caps at 420 chars, and handles non-TAP errors", () => {
  const noisyTap = [
    "TAP version 13",
    "ok 1 - small scope passes",
    "not ok 2 - moderate web scope returns the stated rounded range",
    "  ---",
    "  duration_ms: 0.678375",
    "  type: 'test'",
    "  location: '/private/var/folders/xx/yy/T/au-verify-AbC123/client-portal/test/estimator.test.js:9:1'",
    "  failureType: 'testCodeFailure'",
    "  error: 'Expected values to be strictly equal:\\n14000 !== 12000'",
    "  code: 'ERR_ASSERTION'",
    "  name: 'AssertionError'",
    "  expected: 12000",
    "  actual: 14000",
    "  operator: 'strictEqual'",
    "  stack: |-",
    "    TestContext.<anonymous> (file:///private/var/folders/xx/yy/T/au-verify-AbC123/client-portal/test/estimator.test.js:11:10)",
    "    at Test.runInAsyncScope (node:async_hooks:206:9)",
    "  ...",
    "not ok 3 - enterprise scope returns high tier",
    "  ---",
    "  duration_ms: 0.412",
    "  type: 'test'",
    "  location: '/private/var/folders/xx/yy/T/au-verify-AbC123/client-portal/test/estimator.test.js:15:1'",
    "  failureType: 'testCodeFailure'",
    "  error: 'Expected values to be strictly equal:\\n30000 !== 28000'",
    "  code: 'ERR_ASSERTION'",
    "  name: 'AssertionError'",
    "  expected: 28000",
    "  actual: 30000",
    "  operator: 'strictEqual'",
    "  ...",
    "1..3",
    "# fail 2",
  ].join("\n");

  const summary = summarizeTestFailure(
    noisyTap,
    "",
    "fallback error",
    "/private/var/folders/xx/yy/T/au-verify-AbC123",
  );
  assert.ok(summary.detail.length <= 420);
  assert.equal(summary.issues.length, 2);
  for (const issue of summary.issues) {
    assert.ok(issue.length <= 420);
    assert.doesNotMatch(issue, /duration_ms:|failureType:|au-verify-|\/private\/var\//);
  }
  assert.match(summary.detail, /not ok 2 - moderate web scope/);
  assert.match(summary.detail, /expected:\s*12000/);
  assert.match(summary.detail, /actual:\s*14000/);
  assert.match(summary.detail, /not ok 3 - enterprise scope/);
  assert.match(summary.detail, /expected:\s*28000/);
  assert.match(summary.detail, /actual:\s*30000/);
  assert.match(summary.issues[0], /location:\s*estimator\.test\.js:9:1/);
  assert.doesNotMatch(summary.detail, /duration_ms:|failureType:|stack:|au-verify-/);

  // Non-TAP runtime error fallback without `not ok`
  const stderrOnly = [
    "(node:1234) ExperimentalWarning: Permission is an experimental feature",
    "file:///private/var/folders/xx/yy/T/au-verify-Z99/src/broken.test.mjs:4",
    "  return missingHelper();",
    "         ^",
    "ReferenceError: missingHelper is not defined",
    "    at file:///private/var/folders/xx/yy/T/au-verify-Z99/src/broken.test.mjs:4:10",
    "Node.js v22.12.0",
  ].join("\n");
  const formatted = formatTestFailure(
    "",
    stderrOnly,
    "Unit test failed",
    "/private/var/folders/xx/yy/T/au-verify-Z99",
  );
  assert.ok(formatted.length <= 420);
  assert.match(formatted, /ReferenceError: missingHelper is not defined/);
  assert.doesNotMatch(formatted, /ExperimentalWarning|au-verify-|at file:/);

  // Bare sandbox root without trailing slash, space-encoded file:// URL, whitespace fallback, and ReDoS guard
  const bare = summarizeTestFailure(
    "",
    "Failed in /tmp/au-verify-abc123",
    "fallback",
    "/tmp/au-verify-abc123",
  );
  assert.doesNotMatch(bare.detail, /au-verify-/);

  const blank = summarizeTestFailure("   \n ", "\t\n", "  ");
  assert.equal(blank.detail, "Unit test failed");
  assert.deepEqual(blank.issues, ["Unit test failed"]);

  const t0 = Date.now();
  summarizeTestFailure("", "/".repeat(80000), "fallback", "/tmp/au-verify-abc");
  assert.ok(Date.now() - t0 < 250, "stripSandboxPaths must run in linear time");
});

test("verifyArtifacts isolates restricted sibling test files so clean test files still execute and reports exact offending token", () => {
  const estimator = makeArtifact(
    "roi-demo/estimator.mjs",
    "export function estimate(h) { return h * 150; }\n",
    "code",
  );
  const cleanTest = makeArtifact(
    "roi-demo/estimator.test.mjs",
    [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'import { estimate } from "./estimator.mjs";',
      'test("clean estimator test passes", () => {',
      "  assert.equal(estimate(4), 600);",
      "});",
    ].join("\n"),
    "test",
  );
  const badDomTest = makeArtifact(
    "roi-demo/app.test.mjs",
    [
      'import { test } from "node:test";',
      'test("mutates globalThis", () => {',
      "  globalThis.document = {};",
      "});",
    ].join("\n"),
    "test",
  );

  const report = verifyArtifacts("studio", "proj-iso-1", [
    estimator,
    cleanTest,
    badDomTest,
  ]);
  assert.equal(report.ok, false);

  const cleanCheck = report.checks.find(
    (c) => c.path === "roi-demo/estimator.test.mjs" && c.check === "unit-test",
  );
  assert.ok(cleanCheck);
  assert.equal(cleanCheck.ok, true);

  const badCheck = report.checks.find(
    (c) => c.path === "roi-demo/app.test.mjs" && c.check === "unit-test",
  );
  assert.ok(badCheck);
  assert.equal(badCheck.ok, false);
  assert.match(badCheck.detail, /globalThis/);
  assert.match(badCheck.detail, /roi-demo\/app\.test\.mjs/);
});

test("verifyArtifacts resolves relative module imports and HTML assets against supporting sibling workspace files", () => {
  const logicMod = makeArtifact(
    "client-project-tracker/project-logic.mjs",
    "export function totalProjects(items) { return items.length; }\n",
    "code",
  );
  const styles = makeArtifact(
    "client-project-tracker/styles.css",
    "body { margin: 0; }\n",
    "code",
  );
  const appJs = makeArtifact(
    "client-project-tracker/app.js",
    'import { totalProjects } from "./project-logic.mjs"; console.log(totalProjects([]));\n',
    "code",
  );
  const updatedTest = makeArtifact(
    "client-project-tracker/project-logic.test.mjs",
    [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'import { totalProjects } from "./project-logic.mjs";',
      'test("counts projects cleanly", () => {',
      "  assert.equal(totalProjects([1, 2, 3]), 3);",
      "});",
    ].join("\n"),
    "test",
  );
  const updatedHtml = makeArtifact(
    "client-project-tracker/index.html",
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Tracker</title><link rel="stylesheet" href="./styles.css"></head><body><main><h1>Tracker</h1></main><script type="module" src="./app.js"></script></body></html>',
    "code",
  );

  // Follow-up assignment updates ONLY test + HTML while logic.mjs/styles.css/app.js come from supporting workspace files
  const report = verifyArtifacts(
    "studio",
    "proj-remediation-2",
    [updatedTest, updatedHtml],
    [logicMod, styles, appJs],
  );
  assert.equal(report.ok, true, report.summary);
  assert.equal(report.fileCount, 2);
  assert.equal(report.failed, 0);
  const unitCheck = report.checks.find(
    (c) =>
      c.path === "client-project-tracker/project-logic.test.mjs" &&
      c.check === "unit-test",
  );
  assert.ok(unitCheck?.ok);
});
