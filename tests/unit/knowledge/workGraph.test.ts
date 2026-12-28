import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  detectGraphifyPython,
  extractCodeStructureSync,
  extractStaticCodeStructure,
  resolveLocalImport,
} from "../../../server/knowledge/graphifyAdapter.ts";
import { WorkGraph } from "../../../server/knowledge/workGraph.ts";
import { CompanyArtifacts } from "../../../server/projects/artifacts.ts";
import {
  ArtifactVerifications,
  type VerificationReport,
} from "../../../server/projects/artifactVerifier.ts";
import type { Project } from "../../../server/projects/projects.ts";

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: overrides.id ?? "11111111-1111-4111-8111-111111111111",
    goal: overrides.goal ?? "Build interactive ROI calculator demo",
    manager: "mgr-1",
    due: "",
    limit: 6,
    used: 1,
    revision: 1,
    state: "Assigned",
    actor: "eng-1",
    step: "step-1",
    tickets: overrides.tickets ?? [
      {
        id: "t-1",
        employee: "eng-1",
        task: "Implement ROI calculator module",
        criteria: "All unit checks pass",
      },
    ],
    log: [],
    recall: true,
    ongoing: overrides.ongoing ?? {
      managerRuns: true,
      department: "Engineering",
      goalId: "goal-roi-demo",
      slot: 1,
    },
    ...overrides,
  };
}

function makeReport(
  projectId: string,
  checks: VerificationReport["checks"],
  checkedAt = Date.now(),
): VerificationReport {
  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;
  return {
    id: `rep-${projectId}-${checkedAt}`,
    office: "studio",
    projectId,
    checkedAt,
    fileCount: checks.length,
    passed,
    failed,
    ok: failed === 0,
    summary: failed === 0 ? "All checks passed" : `${failed} check(s) failed`,
    checks,
  };
}

test("extractCodeStructureSync uses Graphify when available and static fallback without Python", () => {
  const pyCode = [
    "from .estimator import calculate_roi",
    "",
    "def normalize_cost(raw):",
    "    return max(1, raw)",
    "",
    "def render_report(cost, gain):",
    "    clean = normalize_cost(cost)",
    "    return calculate_roi(clean, gain)",
  ].join("\n");

  const jsCode = [
    'import { calculateRoi } from "./estimator.js";',
    'import "./styles.css";',
    "export function formatCurrency(v) { return '$' + v.toFixed(2); }",
    "export function renderApp(cost, gain) {",
    "  const roi = calculateRoi(cost, gain);",
    "  return formatCurrency(roi);",
    "}",
  ].join("\n");

  const tsCode = [
    'import { computeSavings } from "../shared/math";',
    "export class RoiWidget {",
    "  render() { return computeSavings(100); }",
    "}",
    "export const mountWidget = (el: HTMLElement) => new RoiWidget();",
  ].join("\n");

  const pythonBin = detectGraphifyPython();
  if (pythonBin) {
    const pyGraph = extractCodeStructureSync("roi-demo/app.py", pyCode);
    assert.equal(pyGraph.engine, "graphify");
    assert.ok(pyGraph.symbols.includes("normalize_cost"));
    assert.ok(pyGraph.symbols.includes("render_report"));
    assert.ok(
      pyGraph.calls.some(
        (c) => c.caller === "render_report" && c.callee === "normalize_cost",
      ),
    );
    assert.ok(pyGraph.imports.includes("./estimator"));
  }

  // JS and TS extraction via extractCodeStructureSync always succeeds (graphify or seamless static fallback).
  const jsRes = extractCodeStructureSync("roi-demo/app.js", jsCode);
  assert.ok(jsRes.engine === "graphify" || jsRes.engine === "static");
  assert.ok(jsRes.symbols.includes("formatCurrency"));
  assert.ok(jsRes.symbols.includes("renderApp"));
  assert.ok(jsRes.imports.includes("./estimator.js"));
  assert.ok(jsRes.imports.includes("./styles.css"));

  const tsRes = extractCodeStructureSync("roi-demo/widget.ts", tsCode);
  assert.ok(tsRes.engine === "graphify" || tsRes.engine === "static");
  assert.ok(tsRes.symbols.includes("RoiWidget"));
  assert.ok(tsRes.symbols.includes("mountWidget"));
  assert.ok(tsRes.imports.includes("../shared/math"));

  // Explicit static fallback without Python
  const staticPy = extractCodeStructureSync("roi-demo/app.py", pyCode, { python: "" });
  assert.equal(staticPy.engine, "static");
  assert.ok(staticPy.symbols.includes("normalize_cost"));
  assert.ok(staticPy.symbols.includes("render_report"));
  assert.ok(
    staticPy.calls.some(
      (c) => c.caller === "render_report" && c.callee === "normalize_cost",
    ),
  );
  assert.ok(staticPy.imports.includes("./estimator"));

  const staticJs = extractStaticCodeStructure("roi-demo/app.js", jsCode);
  assert.equal(staticJs.engine, "static");
  assert.ok(staticJs.symbols.includes("renderApp"));
  assert.ok(
    staticJs.calls.some(
      (c) => c.caller === "renderApp" && c.callee === "formatCurrency",
    ),
  );
  assert.ok(staticJs.imports.includes("./estimator.js"));

  // Local import resolution handles extensions, TS ESM .js -> .ts, and relative HTML refs
  const known = new Set([
    "roi-demo/index.html",
    "roi-demo/app.js",
    "roi-demo/estimator.ts",
    "shared/utils.js",
  ]);
  assert.equal(
    resolveLocalImport("roi-demo/app.js", "./estimator.js", known),
    "roi-demo/estimator.ts",
  );
  assert.equal(
    resolveLocalImport("roi-demo/app.js", "./estimator", known),
    "roi-demo/estimator.ts",
  );
  assert.equal(
    resolveLocalImport("roi-demo/app.js", "../shared/utils", known),
    "shared/utils.js",
  );
  assert.equal(
    resolveLocalImport("roi-demo/index.html", "app.js", known),
    "roi-demo/app.js",
  );
  assert.equal(
    resolveLocalImport("roi-demo/index.html", "https://cdn.example.com/app.js", known),
    undefined,
  );
});

test("WorkGraph.indexArtifacts creates artifact nodes, symbols, and resolved imports edges", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const graph = new WorkGraph(db, { python: "" });
    const project = makeProject();

    graph.indexArtifacts("studio", project, [
      {
        path: "roi-demo/index.html",
        kind: "design",
        department: "Engineering",
        summary: "Main HTML entry",
        content:
          '<!doctype html><html lang="en"><head><title>ROI</title><link rel="stylesheet" href="./styles.css"></head><body><main></main><script type="module" src="./app.js"></script></body></html>',
      },
      {
        path: "roi-demo/app.js",
        kind: "code",
        department: "Engineering",
        summary: "UI controller",
        content:
          'import { calculateRoi } from "./estimator.js";\nexport function renderApp() { return calculateRoi(100, 350); }\n',
      },
      {
        path: "roi-demo/estimator.js",
        kind: "code",
        department: "Engineering",
        summary: "ROI math helper",
        content:
          "export function calculateRoi(cost, gain) { return Math.round(((gain - cost) / cost) * 100); }\n",
      },
      {
        path: "roi-demo/styles.css",
        kind: "design",
        department: "Design",
        summary: "Demo styles",
        content: "body { font-family: sans-serif; }\n",
      },
    ]);

    const stats = graph.officeStats("studio");
    assert.equal(stats.indexedArtifacts, 4);
    assert.ok(stats.edges >= 7);

    const edges = db
      .prepare(
        "SELECT src, rel, dst FROM company_graph_edges WHERE office = 'studio' AND rel = 'imports' ORDER BY src, dst",
      )
      .all() as { src: string; rel: string; dst: string }[];

    assert.deepEqual(
      edges.map((e) => ({ ...e })),
      [
        {
          src: "artifact:roi-demo/app.js",
          rel: "imports",
          dst: "artifact:roi-demo/estimator.js",
        },
        {
          src: "artifact:roi-demo/index.html",
          rel: "imports",
          dst: "artifact:roi-demo/app.js",
        },
        {
          src: "artifact:roi-demo/index.html",
          rel: "imports",
          dst: "artifact:roi-demo/styles.css",
        },
      ],
    );

    const appNode = db
      .prepare("SELECT meta_json FROM company_graph_nodes WHERE office = 'studio' AND id = ?")
      .get("artifact:roi-demo/app.js") as { meta_json: string };
    const meta = JSON.parse(appNode.meta_json) as { symbols: string[] };
    assert.ok(meta.symbols.includes("renderApp"));
  } finally {
    db.close();
  }
});

test("WorkGraph.indexProject deduplicates dependency edges and rejects self-dependencies", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const graph = new WorkGraph(db, { python: "" });
    const task = makeProject({
      id: "task-a",
      dependsOnProjects: ["task-b", "task-b", "task-a", "", "task-c"],
    });
    graph.indexProject("studio", task);
    graph.indexProject("studio", task);

    const rows = db.prepare(
      "SELECT src, rel, dst FROM company_graph_edges WHERE office = ? ORDER BY rel, dst",
    ).all("studio");
    assert.deepEqual(rows.map((row) => ({ ...row })), [
      { src: "task:task-a", rel: "belongs_to", dst: "goal:goal-roi-demo" },
      { src: "task:task-a", rel: "depends_on", dst: "task:task-b" },
      { src: "task:task-a", rel: "depends_on", dst: "task:task-c" },
      { src: "task:task-a", rel: "owned_by", dst: "dept:engineering" },
    ]);
    assert.deepEqual(graph.officeStats("studio"), {
      engine: "static",
      nodes: 3,
      edges: 4,
      openDefects: 0,
      indexedArtifacts: 0,
    });
  } finally {
    db.close();
  }
});

test("WorkGraph.contextForProject traverses cyclic task and import links deterministically", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const graph = new WorkGraph(db, { python: "" });
    const a = makeProject({ id: "task-a", dependsOnProjects: ["task-b"] });
    const b = makeProject({ id: "task-b", dependsOnProjects: ["task-c"] });
    const c = makeProject({ id: "task-c", dependsOnProjects: ["task-a"] });
    const other = makeProject({ id: "task-other" });
    const artifact = (name: string, imports: string) => ({
      path: `cycle/${name}.js`,
      kind: "code",
      department: "Engineering",
      summary: `Sample module ${name}`,
      content: imports + `\nexport const ${name} = 1;`,
    });
    const aFile = artifact("alpha", 'import "./beta.js";');
    const bFile = artifact("beta", 'import "./gamma.js";');
    const cFile = artifact("gamma", 'import "./alpha.js";\nimport "./delta.js";\nimport "./gamma.js";');
    const dFile = artifact("delta", "");
    const eFile = artifact("epsilon", "");

    // Index separately so the earlier imports are back-resolved when their targets arrive.
    graph.indexArtifacts("studio", a, [aFile]);
    graph.indexArtifacts("studio", b, [bFile]);
    graph.indexArtifacts("studio", c, [cFile]);
    graph.indexArtifacts("studio", other, [dFile, eFile]);

    const rows = db.prepare(
      "SELECT src, dst FROM company_graph_edges WHERE office = ? AND rel = ? ORDER BY src, dst",
    );
    assert.deepEqual(rows.all("studio", "depends_on").map((row) => ({ ...row })), [
      { src: "task:task-a", dst: "task:task-b" },
      { src: "task:task-b", dst: "task:task-c" },
      { src: "task:task-c", dst: "task:task-a" },
    ]);
    assert.deepEqual(rows.all("studio", "imports").map((row) => ({ ...row })), [
      { src: "artifact:cycle/alpha.js", dst: "artifact:cycle/beta.js" },
      { src: "artifact:cycle/beta.js", dst: "artifact:cycle/gamma.js" },
      { src: "artifact:cycle/gamma.js", dst: "artifact:cycle/alpha.js" },
      { src: "artifact:cycle/gamma.js", dst: "artifact:cycle/delta.js" },
    ]);

    // A depends on B, so beta is the seed. Both directions along its import cycle
    // are included once; delta is another hop away and epsilon is unrelated.
    const goalFiles = [dFile, cFile, aFile, eFile, bFile];
    const opts = { department: "Engineering", goalFiles };
    const before = graph.officeStats("studio");
    const first = graph.contextForProject("studio", a, opts);
    assert.ok(first);
    assert.equal(first.isTechnical, true);
    assert.deepEqual(first.focusArtifactPaths, [cFile.path, aFile.path, bFile.path]);
    assert.deepEqual(first.prunedArtifactPaths, [dFile.path, eFile.path]);
    assert.equal(first.savedCharsEstimate, dFile.content.length + eFile.content.length);
    assert.deepEqual(graph.contextForProject("studio", a, opts), first);
    assert.deepEqual(graph.officeStats("studio"), before);
  } finally {
    db.close();
  }
});

test("WorkGraph.officeStats reports every counter as zero for an empty office", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const graph = new WorkGraph(db, { python: "" });
    const empty = {
      engine: "static",
      nodes: 0,
      edges: 0,
      openDefects: 0,
      indexedArtifacts: 0,
    };
    assert.deepEqual(graph.officeStats("studio"), empty);
    graph.indexProject("studio", makeProject());
    assert.ok(graph.officeStats("studio").nodes > 0);
    assert.ok(graph.officeStats("studio").edges > 0);
    assert.deepEqual(graph.officeStats("cloud"), empty);
  } finally {
    db.close();
  }
});

test("WorkGraph.indexVerification opens defects on failure and resolves them on clean pass", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const graph = new WorkGraph(db, { python: "" });
    const p1 = makeProject({ id: "22222222-2222-4222-8222-222222222222" });
    const p2 = makeProject({ id: "33333333-3333-4333-8333-333333333333" });

    graph.indexArtifacts("studio", p1, [
      {
        path: "roi-demo/app.js",
        kind: "code",
        department: "Engineering",
        summary: "Main app",
        content: "export function renderApp() { return 1; }",
      },
    ]);

    const failReport = makeReport(
      p1.id,
      [
        {
          path: "roi-demo/app.js",
          check: "syntax",
          ok: false,
          detail: "Unexpected token near line 1",
          issues: ["Unexpected token near line 1"],
        },
      ],
      1000,
    );

    graph.indexVerification("studio", p1, failReport, ["roi-demo/app.js"]);
    assert.equal(graph.officeStats("studio").openDefects, 1);

    const failedNode = db
      .prepare("SELECT status FROM company_graph_nodes WHERE office = 'studio' AND id = ?")
      .get("artifact:roi-demo/app.js") as { status: string };
    assert.equal(failedNode.status, "failed");

    const affectEdge = db
      .prepare(
        "SELECT src, dst FROM company_graph_edges WHERE office = 'studio' AND rel = 'affects'",
      )
      .get() as { src: string; dst: string } | undefined;
    assert.deepEqual(affectEdge ? { ...affectEdge } : undefined, {
      src: `defect:${p1.id}:0`,
      dst: "artifact:roi-demo/app.js",
    });

    // Subsequent clean verification on a follow-up fix task resolves the open defect.
    const passReport = makeReport(
      p2.id,
      [
        {
          path: "roi-demo/app.js",
          check: "syntax",
          ok: true,
          detail: "Valid JS syntax",
        },
      ],
      2000,
    );

    graph.indexVerification("studio", p2, passReport, ["roi-demo/app.js"]);
    assert.equal(graph.officeStats("studio").openDefects, 0);

    const verifiedNode = db
      .prepare("SELECT status FROM company_graph_nodes WHERE office = 'studio' AND id = ?")
      .get("artifact:roi-demo/app.js") as { status: string };
    assert.equal(verifiedNode.status, "verified");

    const resolvedDefect = db
      .prepare("SELECT status FROM company_graph_nodes WHERE office = 'studio' AND id = ?")
      .get(`defect:${p1.id}:0`) as { status: string };
    assert.equal(resolvedDefect.status, "resolved");
  } finally {
    db.close();
  }
});

test("WorkGraph.contextForProject prunes raw code for non-technical roles and does 1-hop expansion for technical defect fixes", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const graph = new WorkGraph(db, { python: "" });
    const buildProject = makeProject({
      id: "44444444-4444-4444-8444-444444444444",
      goal: "Build multi-file ROI demo",
      ongoing: {
        managerRuns: true,
        department: "Engineering",
        goalId: "goal-roi-suite",
        slot: 1,
      },
    });

    const goalFiles = [
      {
        path: "roi-demo/app.js",
        kind: "code",
        department: "Engineering",
        summary: "Main calculator UI",
        content:
          'import { calculateRoi } from "./estimator.js";\nexport function renderApp() { return calculateRoi(50, 200); }\n' +
          "// padding\n".repeat(40),
      },
      {
        path: "roi-demo/estimator.js",
        kind: "code",
        department: "Engineering",
        summary: "ROI computation logic",
        content:
          "export function calculateRoi(cost, gain) { return (gain - cost) / cost; }\n" +
          "// math\n".repeat(40),
      },
      {
        path: "roi-demo/analytics.js",
        kind: "code",
        department: "Engineering",
        summary: "Optional telemetry events",
        content:
          "export function trackVisit(page) { return page; }\n" +
          "// telemetry\n".repeat(60),
      },
      {
        path: "roi-demo/faq.js",
        kind: "code",
        department: "Engineering",
        summary: "FAQ accordion component",
        content:
          "export function renderFaq(items) { return items.length; }\n" +
          "// faq\n".repeat(60),
      },
    ];

    graph.indexArtifacts("studio", buildProject, goalFiles);
    graph.indexCrmLeads("studio", "goal-roi-suite", [
      {
        company: "Acme Corp",
        domain: "acme.example",
        stage: "Qualified",
        serviceFit: "Automated ROI calculator",
      },
    ]);

    // Flag defect on roi-demo/app.js
    graph.indexVerification(
      "studio",
      buildProject,
      makeReport(buildProject.id, [
        {
          path: "roi-demo/app.js",
          check: "unit-test",
          ok: false,
          detail: "renderApp failed for zero cost",
          issues: ["renderApp failed for zero cost"],
        },
      ]),
      ["roi-demo/app.js"],
    );

    // 1. Non-technical Growth task receives zero raw code and accurate savedCharsEstimate
    const growthProject = makeProject({
      id: "55555555-5555-4555-8555-555555555555",
      goal: "Draft outbound campaign messaging for qualified prospects",
      tickets: [
        {
          id: "t-growth",
          employee: "mkt-1",
          task: "Write email sequence highlighting customer savings",
          criteria: "Concise and persuasive",
        },
      ],
      ongoing: {
        managerRuns: true,
        department: "Growth",
        goalId: "goal-roi-suite",
        slot: 2,
      },
    });

    const growthCtx = graph.contextForProject("studio", growthProject, {
      department: "Growth",
      goalFiles,
    });
    assert.ok(growthCtx);
    assert.equal(growthCtx.isTechnical, false);
    assert.deepEqual(growthCtx.focusArtifactPaths, []);
    assert.deepEqual(
      growthCtx.prunedArtifactPaths,
      goalFiles.map((f) => f.path),
    );
    const totalChars = goalFiles.reduce((sum, f) => sum + f.content.length, 0);
    assert.equal(growthCtx.savedCharsEstimate, totalChars);
    assert.equal(growthCtx.artifactMap.length, 4);
    assert.equal(growthCtx.crmLeads.length, 1);
    assert.equal(growthCtx.crmLeads[0].company, "Acme Corp");

    // Client Services also stays non-technical
    const csCtx = graph.contextForProject("studio", growthProject, {
      department: "Client Services",
      goalFiles,
    });
    assert.ok(csCtx);
    assert.equal(csCtx.isTechnical, false);
    assert.equal(csCtx.focusArtifactPaths.length, 0);

    // 2. Technical Engineering fix task gets 1-hop expansion: defective app.js + imported estimator.js,
    //    pruning unrelated analytics.js & faq.js while keeping all 4 in artifactMap.
    const fixProject = makeProject({
      id: "66666666-6666-4666-8666-666666666666",
      goal: "Fix the failing defect in the ROI demo",
      tickets: [
        {
          id: "t-fix",
          employee: "eng-1",
          task: "Resolve open defect in the ROI calculator",
          criteria: "Verification passes",
        },
      ],
      ongoing: {
        managerRuns: true,
        department: "Engineering",
        goalId: "goal-roi-suite",
        slot: 3,
      },
    });

    const engCtx = graph.contextForProject("studio", fixProject, {
      department: "Engineering",
      goalFiles,
    });
    assert.ok(engCtx);
    assert.equal(engCtx.isTechnical, true);
    assert.deepEqual(engCtx.focusArtifactPaths, [
      "roi-demo/app.js",
      "roi-demo/estimator.js",
    ]);
    assert.deepEqual(engCtx.prunedArtifactPaths, [
      "roi-demo/analytics.js",
      "roi-demo/faq.js",
    ]);
    assert.equal(
      engCtx.savedCharsEstimate,
      goalFiles[2].content.length + goalFiles[3].content.length,
    );
    assert.equal(engCtx.artifactMap.length, 4);
    assert.equal(engCtx.openDefects.length, 1);
    assert.equal(engCtx.openDefects[0].path, "roi-demo/app.js");

    // 3. Tiny app (<= 3 files & <= 6000 chars) keeps all files without pruning for technical roles.
    const tinyFiles = goalFiles.slice(0, 2);
    const tinyCtx = graph.contextForProject("studio", fixProject, {
      department: "Engineering",
      goalFiles: tinyFiles,
    });
    assert.ok(tinyCtx);
    assert.deepEqual(tinyCtx.focusArtifactPaths, [
      "roi-demo/app.js",
      "roi-demo/estimator.js",
    ]);
    assert.deepEqual(tinyCtx.prunedArtifactPaths, []);
    assert.equal(tinyCtx.savedCharsEstimate, 0);
  } finally {
    db.close();
  }
});

test("WorkGraph enforces office isolation and excludes private projects", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const graph = new WorkGraph(db, { python: "" });

    const privateDocProject = makeProject({
      id: "77777777-7777-4777-8777-777777777777",
      document: {
        name: "brief.txt",
        state: "Released",
        employee: "eng-1",
        fileHash: "a".repeat(64),
        first: 1,
        last: 10,
        excerptHash: "b".repeat(64),
        releasedHash: "c".repeat(64),
        nonce: "nonce-1",
        at: 1000,
      },
    });
    const privateAttachProject = makeProject({
      id: "88888888-8888-4888-8888-888888888888",
      attachment: "confidential.pdf",
    });
    const publicResearchProject = makeProject({
      id: "99999999-9999-4999-8999-999999999999",
      publicResearch: true,
    });

    for (const priv of [privateDocProject, privateAttachProject, publicResearchProject]) {
      graph.indexProject("studio", priv);
      graph.indexArtifacts("studio", priv, [
        {
          path: "secret/file.js",
          kind: "code",
          department: "Engineering",
          summary: "Private",
          content: "export function secret() {}",
        },
      ]);
      graph.indexVerification(
        "studio",
        priv,
        makeReport(priv.id, [
          { path: "secret/file.js", check: "syntax", ok: false, detail: "err" },
        ]),
      );
      graph.indexLearning("studio", priv, "note-priv", "Secret", "Private note", [
        "secret/file.js",
      ]);
      assert.equal(
        graph.contextForProject("studio", priv, {
          department: "Engineering",
          goalFiles: [],
        }),
        undefined,
      );
    }

    assert.equal(graph.officeStats("studio").nodes, 0);
    assert.equal(graph.officeStats("studio").edges, 0);

    // Office isolation: studio data is never visible in cloud
    const studioProject = makeProject({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
    graph.indexArtifacts("studio", studioProject, [
      {
        path: "studio-app/main.js",
        kind: "code",
        department: "Engineering",
        summary: "Studio entry",
        content: "export function initStudio() {}",
      },
    ]);
    graph.indexLearning(
      "studio",
      studioProject,
      "note-studio-1",
      "Studio pattern",
      "Keep init pure",
      ["studio-app/main.js"],
    );

    assert.ok(graph.officeStats("studio").nodes > 0);
    assert.equal(graph.officeStats("cloud").nodes, 0);
    assert.equal(graph.officeStats("cloud").edges, 0);

    const cloudRels = graph.relationsForNotes("cloud", ["note-studio-1"]);
    assert.deepEqual(cloudRels["note-studio-1"], {
      tasks: [],
      artifacts: [],
      defects: [],
      relatedNotes: [],
    });
  } finally {
    db.close();
  }
});

test("WorkGraph.relationsForNotes links tasks, artifacts, defects, sibling notes, and refTag fallback", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const graph = new WorkGraph(db, { python: "" });
    const p1 = makeProject({
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      goal: "Build estimator engine",
      ongoing: {
        managerRuns: true,
        department: "Engineering",
        goalId: "goal-shared",
        slot: 1,
      },
    });
    const p2 = makeProject({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      goal: "Polish estimator UX",
      ongoing: {
        managerRuns: true,
        department: "Design",
        goalId: "goal-shared",
        slot: 2,
      },
    });

    graph.indexArtifacts("studio", p1, [
      {
        path: "roi-demo/estimator.js",
        kind: "code",
        department: "Engineering",
        summary: "Core math",
        content:
          "export function calculateRoi(a, b) { return b - a; }\nexport function formatPct(v) { return v + '%'; }\n",
      },
    ]);
    graph.indexVerification(
      "studio",
      p1,
      makeReport(p1.id, [
        {
          path: "roi-demo/estimator.js",
          check: "unit-test",
          ok: false,
          detail: "Division by zero guard missing",
          issues: ["Division by zero guard missing"],
        },
      ]),
      ["roi-demo/estimator.js"],
    );

    graph.indexLearning(
      "studio",
      p1,
      "note-1",
      "Guard zero denominator in estimator",
      "Always guard against zero cost inputs",
      ["roi-demo/estimator.js"],
    );
    graph.indexLearning(
      "studio",
      p2,
      "note-2",
      "Show percentage badge clearly",
      "Display rounded ROI badge next to savings",
      ["roi-demo/estimator.js"],
    );

    // Also test notebook [ref:<id8>] fallback when a note was not directly indexed into company_graph_nodes
    db.exec(
      "CREATE TABLE IF NOT EXISTS notebook(office TEXT, id TEXT, scope TEXT, target TEXT, note TEXT, PRIMARY KEY(office, id))",
    );
    db.prepare("INSERT INTO notebook VALUES(?,?,?,?,?)").run(
      "studio",
      "note-1",
      "department",
      "Engineering",
      "Always guard against zero cost inputs",
    );
    db.prepare("INSERT INTO notebook VALUES(?,?,?,?,?)").run(
      "studio",
      "note-2",
      "department",
      "Design",
      "Display rounded ROI badge next to savings",
    );
    db.prepare("INSERT INTO notebook VALUES(?,?,?,?,?)").run(
      "studio",
      "note-legacy-ref",
      "department",
      "Engineering",
      `[Legacy note] Follow up on estimator math [ref:${p1.id.slice(0, 8)}]`,
    );

    const rels = graph.relationsForNotes("studio", ["note-1", "note-legacy-ref"]);
    const r1 = rels["note-1"];
    assert.ok(r1);
    assert.equal(r1.tasks.length, 1);
    assert.equal(r1.tasks[0].id, p1.id);
    assert.equal(r1.artifacts.length, 1);
    assert.equal(r1.artifacts[0].path, "roi-demo/estimator.js");
    assert.equal(r1.artifacts[0].status, "failed");
    assert.ok(r1.artifacts[0].symbols.includes("calculateRoi"));
    assert.equal(r1.defects.length, 1);
    assert.equal(r1.defects[0].status, "open");
    assert.ok(r1.defects[0].message.includes("Division by zero"));
    assert.equal(r1.relatedNotes.length, 1);
    assert.equal(r1.relatedNotes[0].id, "note-2");

    const rLegacy = rels["note-legacy-ref"];
    assert.ok(rLegacy);
    assert.equal(rLegacy.tasks.length, 1);
    assert.equal(rLegacy.tasks[0].id, p1.id);
    assert.equal(rLegacy.artifacts.length, 1);
    assert.equal(rLegacy.artifacts[0].path, "roi-demo/estimator.js");
  } finally {
    db.close();
  }
});

test("WorkGraph.backfillOffice populates existing office data idempotently and skips private projects", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS projects(office TEXT, id TEXT, revision INTEGER, body TEXT, PRIMARY KEY(office, id))",
    );
    db.exec(
      "CREATE TABLE IF NOT EXISTS notebook(office TEXT, id TEXT, scope TEXT, target TEXT, note TEXT, PRIMARY KEY(office, id))",
    );
    db.exec(
      "CREATE TABLE IF NOT EXISTS company_tools(office TEXT PRIMARY KEY, body TEXT NOT NULL)",
    );

    const artifacts = new CompanyArtifacts(db);
    const verifications = new ArtifactVerifications(db);
    const graph = new WorkGraph(db, { python: "" });

    const p1 = makeProject({
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      state: "Ready",
      ongoing: {
        managerRuns: true,
        department: "Engineering",
        goalId: "goal-backfill",
        slot: 1,
      },
    });
    const priv = makeProject({
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      attachment: "nda.pdf",
      state: "Ready",
    });

    db.prepare("INSERT INTO projects VALUES(?,?,?,?)").run(
      "studio",
      p1.id,
      1,
      JSON.stringify(p1),
    );
    db.prepare("INSERT INTO projects VALUES(?,?,?,?)").run(
      "studio",
      priv.id,
      1,
      JSON.stringify(priv),
    );

    const savedArt = artifacts.saveOne("studio", {
      path: "demo/calc.js",
      kind: "code",
      department: "Engineering",
      author: "eng-1",
      projectId: p1.id,
      goalId: "goal-backfill",
      summary: "Calculator",
      content: "export function calc(x) { return x * 2; }",
    });
    assert.ok(savedArt);

    artifacts.saveOne("studio", {
      path: "private/secret.js",
      kind: "code",
      department: "Engineering",
      author: "eng-1",
      projectId: priv.id,
      summary: "Secret",
      content: "export function hidden() {}",
    });

    const loadedArt = artifacts.read("studio", "demo/calc.js");
    assert.ok(loadedArt);
    verifications.verifyAndSave("studio", p1.id, [loadedArt]);

    db.prepare("INSERT INTO notebook VALUES(?,?,?,?,?)").run(
      "studio",
      "note-bf-1",
      "department",
      "Engineering",
      `[Calc Pattern] Keep calc pure · Files: demo/calc.js [ref:${p1.id.slice(0, 8)}]`,
    );

    db.prepare("INSERT INTO company_tools VALUES(?,?)").run(
      "studio",
      JSON.stringify({
        leads: [
          {
            company: "Northwind Labs",
            domain: "northwind.example",
            stage: "Qualified",
            serviceFit: "Custom tools",
          },
        ],
      }),
    );

    const first = graph.backfillOffice("studio", artifacts, verifications);
    assert.equal(first.projects, 1);
    assert.equal(first.artifacts, 1);
    assert.equal(first.notes, 1);
    assert.equal(first.leads, 1);

    const statsAfterFirst = graph.officeStats("studio");
    assert.equal(statsAfterFirst.indexedArtifacts, 1);
    assert.equal(statsAfterFirst.openDefects, 0);

    // Private artifact must never be indexed
    const privNode = db
      .prepare("SELECT 1 FROM company_graph_nodes WHERE office = 'studio' AND id = ?")
      .get("artifact:private/secret.js");
    assert.equal(privNode, undefined);

    // Running backfillOffice again must be completely idempotent
    const second = graph.backfillOffice("studio", artifacts, verifications);
    assert.deepEqual(second, first);
    assert.deepEqual(graph.officeStats("studio"), statsAfterFirst);
  } finally {
    db.close();
  }
});

test("WorkGraph excludes owner-private, expired, and forgotten notes from backfill, relatedMemories, and relationsForNotes", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS projects(office TEXT, id TEXT, revision INTEGER, body TEXT, PRIMARY KEY(office, id));
      CREATE TABLE IF NOT EXISTS notebook(office TEXT, id TEXT, scope TEXT, target TEXT, note TEXT, PRIMARY KEY(office, id));
      CREATE TABLE IF NOT EXISTS note_scope(office TEXT, id TEXT, department TEXT, at INTEGER, expires INTEGER, source TEXT, PRIMARY KEY(office, id));
    `);

    const artifacts = new CompanyArtifacts(db);
    const verifications = new ArtifactVerifications(db);
    const graph = new WorkGraph(db, { python: "" });
    const now = Date.now();

    const p1 = makeProject({
      id: "12121212-1212-4121-8121-121212121212",
      goal: "Build hygiene test module",
      state: "Ready",
      ongoing: {
        managerRuns: true,
        department: "Engineering",
        goalId: "goal-note-hygiene",
        slot: 1,
      },
    });
    const p2 = makeProject({
      id: "34343434-3434-4343-8343-343434343434",
      goal: "Extend hygiene test module",
      ongoing: {
        managerRuns: true,
        department: "Engineering",
        goalId: "goal-note-hygiene",
        slot: 2,
      },
    });

    db.prepare("INSERT INTO projects VALUES(?,?,?,?)").run(
      "studio",
      p1.id,
      1,
      JSON.stringify(p1),
    );
    const saved = artifacts.saveOne("studio", {
      path: "hygiene/app.js",
      kind: "code",
      department: "Engineering",
      author: "eng-1",
      projectId: p1.id,
      goalId: "goal-note-hygiene",
      summary: "Hygiene module",
      content: "export function runHygiene() { return true; }",
    });
    assert.ok(saved);

    const ref = `[ref:${p1.id.slice(0, 8)}]`;
    const insertNote = db.prepare("INSERT INTO notebook VALUES(?,?,?,?,?)");
    const insertScope = db.prepare("INSERT INTO note_scope VALUES(?,?,?,?,?,?)");

    // Active shared notes
    insertNote.run(
      "studio",
      "note-active-1",
      "department",
      "Engineering",
      `[Active One] Keep hygiene checks strict · Files: hygiene/app.js ${ref}`,
    );
    insertScope.run("studio", "note-active-1", "dept-eng", now, now + 86_400_000, "Owner note");

    insertNote.run(
      "studio",
      "note-active-2",
      "department",
      "Engineering",
      `[Active Two] Keep outputs deterministic · Files: hygiene/app.js ${ref}`,
    );
    insertScope.run("studio", "note-active-2", "dept-eng", now, null, "Owner note");

    // Owner-private note (must never enter backfill or recall)
    insertNote.run(
      "studio",
      "note-owner-private",
      "owner",
      "owner",
      `[Owner Secret] Personal reminder · Files: hygiene/app.js ${ref}`,
    );
    insertScope.run("studio", "note-owner-private", null, now, null, "Owner note");

    // Expired note (must never enter backfill or recall)
    insertNote.run(
      "studio",
      "note-expired",
      "department",
      "Engineering",
      `[Expired Note] Old workaround · Files: hygiene/app.js ${ref}`,
    );
    insertScope.run("studio", "note-expired", "dept-eng", now - 120_000, now - 60_000, "Owner note");

    // Initially active note that will be forgotten later
    insertNote.run(
      "studio",
      "note-forgotten",
      "department",
      "Engineering",
      `[Forgotten Note] Temporary rule · Files: hygiene/app.js ${ref}`,
    );
    insertScope.run("studio", "note-forgotten", "dept-eng", now, null, "Owner note");

    // 1. backfillOffice must skip owner-private and expired notes
    const backfilled = graph.backfillOffice("studio", artifacts, verifications);
    assert.equal(backfilled.notes, 3);
    const ownerNode = db
      .prepare("SELECT 1 FROM company_graph_nodes WHERE office = 'studio' AND id = ?")
      .get("memory:note-owner-private");
    const expiredNode = db
      .prepare("SELECT 1 FROM company_graph_nodes WHERE office = 'studio' AND id = ?")
      .get("memory:note-expired");
    assert.equal(ownerNode, undefined);
    assert.equal(expiredNode, undefined);

    // 2. Simulate stale/pre-existing graph nodes for owner, expired, and forgotten notes
    db.prepare("DELETE FROM notebook WHERE office = 'studio' AND id = ?").run("note-forgotten");
    graph.indexLearning("studio", p1, "note-owner-private", "Owner Secret", "Private", [
      "hygiene/app.js",
    ]);
    graph.indexLearning("studio", p1, "note-expired", "Expired Note", "Expired", [
      "hygiene/app.js",
    ]);

    const goalFiles = [
      {
        path: "hygiene/app.js",
        kind: "code",
        department: "Engineering",
        summary: "Hygiene module",
        content: "export function runHygiene() { return true; }",
      },
    ];

    const ctx = graph.contextForProject("studio", p2, {
      department: "Engineering",
      goalFiles,
    });
    assert.ok(ctx);
    const ctxMemIds = ctx.relatedMemories.map((m) => m.id).sort();
    assert.deepEqual(ctxMemIds, ["note-active-1", "note-active-2"]);

    // 3. Re-seed stale graph nodes and verify relationsForNotes independently filters them too
    graph.indexLearning("studio", p1, "note-owner-private", "Owner Secret", "Private", [
      "hygiene/app.js",
    ]);
    graph.indexLearning("studio", p1, "note-expired", "Expired Note", "Expired", [
      "hygiene/app.js",
    ]);
    graph.indexLearning("studio", p1, "note-forgotten", "Forgotten Note", "Forgotten", [
      "hygiene/app.js",
    ]);

    const rels = graph.relationsForNotes("studio", ["note-active-1"]);
    assert.ok(rels["note-active-1"]);
    assert.deepEqual(
      rels["note-active-1"].relatedNotes.map((rn) => rn.id),
      ["note-active-2"],
    );
  } finally {
    db.close();
  }
});
