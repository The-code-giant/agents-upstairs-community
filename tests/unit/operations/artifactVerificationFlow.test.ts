import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { CompanyArtifacts } from "../../../server/projects/artifacts.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import type { Invoke } from "../../../server/runtime/cli.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { chart, organize } from "../../../server/team/organization.ts";
import type { Office } from "../../../src/contracts.ts";

const o: Office = "studio";

function disableLimits(runner: Runner, office: Office = o) {
  const cap = runner.capacity(office);
  if (cap.enforced) runner.setEnforcement(office, false, cap.version, true);
}

test("2-phase Agile flow runs ArtifactVerifications on Delivery finish and supplies real upstreamVerifications to Quality", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());

  let desk!: OfficeService;
  let qualityCallsWhilePhase1Incomplete = 0;
  let qualityCalls = 0;
  let qualitySawUpstreamVerifications = false;
  let qualitySawHtmlFailure = false;
  let qualitySawPassingUnitTest = false;
  let qualitySawVerificationGuidance = false;

  const invoke: Invoke = async (_engine, prompt) => {
    await new Promise((resolve) => setTimeout(resolve, 10));

    const isQualityDept =
      prompt.includes("department and lead Quality · Elias") ||
      prompt.includes("Audit client portal artifacts and host verification checks");

    const allCards = desk.list(o);
    const primaryCard = allCards.find((p) => !p.ongoing?.department);
    const qualityCard = allCards.find((p) =>
      p.ongoing?.department?.startsWith("Quality ·"),
    );

    if (qualityCard && primaryCard && isQualityDept) {
      const phase1Ready = ["Ready", "Complete"].includes(primaryCard.state);
      qualityCalls++;
      if (!phase1Ready) {
        qualityCallsWhilePhase1Incomplete++;
      }
      if (prompt.includes("upstreamVerifications")) {
        qualitySawUpstreamVerifications = true;
      }
      if (
        prompt.includes("portal/index.html") &&
        prompt.includes("html-a11y") &&
        prompt.includes("Missing <main> landmark element")
      ) {
        qualitySawHtmlFailure = true;
      }
      if (
        prompt.includes("portal/app.test.mjs") &&
        prompt.includes("unit-test")
      ) {
        qualitySawPassingUnitTest = true;
      }
      if (
        prompt.includes(
          "Use upstreamVerifications as real deterministic syntax, HTML accessibility, asset-link, and sandboxed unit-test results executed by the host on upstreamArtifacts.",
        )
      ) {
        qualitySawVerificationGuidance = true;
      }
    }

    // Planning
    if (
      prompt.includes("Use assign to select one exact employee name") &&
      !prompt.includes("Check current.output") &&
      !prompt.includes("Do the current task")
    ) {
      if (isQualityDept) {
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "assign",
            employee: "Elias",
            task: "Audit client portal artifacts and host verification checks",
            criteria:
              "Cite exact failing paths from upstreamVerifications and verify passing tests.",
            reason: "Elias leads Quality Assurance.",
          }),
        };
      }
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "assign",
          employee: "Daniel",
          task: "Build interactive client portal files and unit tests",
          criteria:
            "Emit portal/index.html, portal/app.js, and portal/app.test.mjs as fenced file artifacts.",
          reason: "Daniel leads Software Delivery.",
        }),
      };
    }

    // Review
    if (prompt.includes("Check current.output")) {
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "finish",
          reason: isQualityDept
            ? "QA logged verified HTML accessibility defects on portal/index.html and confirmed passing unit tests."
            : "Software Delivery portal prototype artifacts delivered for QA verification.",
        }),
      };
    }

    // Draft (Assigned)
    if (isQualityDept) {
      return {
        status: "ok",
        tokens: 5,
        text: [
          "## QA Verification Report",
          "- Confirmed `portal/app.js` and `portal/app.test.mjs` passed host syntax and sandboxed `node --test` verification.",
          "- Verified defect on `portal/index.html`: missing `<main>` landmark and missing `alt` attribute on `<img>`.",
          "- Open gap: cross-browser visual regression pending after HTML fixes.",
        ].join("\n"),
      };
    }

    // Phase 1 Delivery (Daniel): valid JS + passing sandboxed unit test + deliberate HTML a11y issue
    return {
      status: "ok",
      tokens: 8,
      text: [
        "## Client Portal Implementation",
        "```file:portal/index.html",
        "<!doctype html>",
        '<html lang="en">',
        "  <head>",
        '    <meta charset="utf-8" />',
        "    <title>Client Portal</title>",
        "  </head>",
        "  <body>",
        "    <h1>Client Portal</h1>",
        '    <img src="https://example.com/logo.png" />',
        '    <script type="module" src="./app.js"></script>',
        "  </body>",
        "</html>",
        "```",
        "",
        "```file:portal/app.js",
        "export function formatPortalStatus(name, ready) {",
        '  return `${name}: ${ready ? "ready" : "pending"}`;',
        "}",
        "```",
        "",
        "```file:portal/app.test.mjs",
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { formatPortalStatus } from "./app.js";',
        "",
        'test("formatPortalStatus formats ready and pending states", () => {',
        '  assert.equal(formatPortalStatus("Billing", true), "Billing: ready");',
        '  assert.equal(formatPortalStatus("Billing", false), "Billing: pending");',
        "});",
        "```",
        "",
        "Open gap: accessibility audit pending QA verification.",
      ].join("\n"),
    };
  };

  const runner = new Runner(lab, invoke, 20, 480000);
  disableLimits(runner);
  desk = new OfficeService(new Conversations(runner));

  const [baseSeat] = chart(desk.c, o);
  organize(
    desk.c,
    o,
    [
      {
        ...baseSeat,
        department: "Software Delivery",
        specialty: "Software Delivery",
      },
      {
        ...baseSeat,
        name: "Daniel",
        department: "Software Delivery",
        specialty: "Software Delivery",
      },
      {
        ...baseSeat,
        name: "Elias",
        department: "Quality",
        specialty: "Quality Assurance",
      },
    ],
    true,
  );

  desk.ongoingGoals.act(desk, o, {
    op: "start",
    id: randomUUID(),
    goal: "Deliver client portal files and run phased QA verification",
    assignmentCount: 1,
    managerContinuation: true,
    managerRuns: true,
    coverDepartments: true,
    confirm: true,
  });

  await desk.resume(o);

  const cards = desk.list(o);
  assert.equal(cards.length, 2);
  assert.ok(
    cards.every((p) => p.state === "Ready"),
    JSON.stringify(cards.map((p) => [p.ongoing?.department, p.state, p.reason])),
  );

  const primary = cards.find((p) => !p.ongoing?.department)!;
  const quality = cards.find((p) =>
    p.ongoing?.department?.startsWith("Quality"),
  )!;
  assert.deepEqual(quality.dependsOnProjects, [primary.id]);

  // Verify persisted real VerificationReport for Phase 1 Delivery
  const reports = desk.verifications.forProjects(o, [primary.id]);
  assert.equal(reports.length, 1);
  const report = reports[0];
  assert.equal(report.projectId, primary.id);
  assert.equal(report.fileCount, 3);
  assert.equal(report.ok, false);
  assert.equal(report.passed, 3);
  assert.equal(report.failed, 1);

  const appSyntax = report.checks.find(
    (c) => c.path === "portal/app.js" && c.check === "syntax",
  );
  const testSyntax = report.checks.find(
    (c) => c.path === "portal/app.test.mjs" && c.check === "syntax",
  );
  const unitTest = report.checks.find(
    (c) => c.path === "portal/app.test.mjs" && c.check === "unit-test",
  );
  const htmlA11y = report.checks.find(
    (c) => c.path === "portal/index.html" && c.check === "html-a11y",
  );

  assert.equal(appSyntax?.ok, true, "portal/app.js syntax check should pass");
  assert.equal(
    testSyntax?.ok,
    true,
    "portal/app.test.mjs syntax check should pass",
  );
  assert.equal(
    unitTest?.ok,
    true,
    `sandboxed node --test should pass (got ${JSON.stringify(unitTest)})`,
  );
  assert.equal(
    htmlA11y?.ok,
    false,
    "portal/index.html should fail html-a11y for missing <main> and img alt",
  );
  assert.ok(
    htmlA11y?.issues?.some((issue) => issue.includes("<main>")),
    `expected <main> landmark issue in ${JSON.stringify(htmlA11y?.issues)}`,
  );
  assert.ok(
    htmlA11y?.issues?.some((issue) => issue.includes("alt")),
    `expected img alt issue in ${JSON.stringify(htmlA11y?.issues)}`,
  );

  // Verify desk.view(o) exposes artifacts and artifactVerifications
  const view = desk.view(o);
  const artifactPaths = view.artifacts.map((a) => a.path);
  assert.ok(artifactPaths.includes("portal/index.html"));
  assert.ok(artifactPaths.includes("portal/app.js"));
  assert.ok(artifactPaths.includes("portal/app.test.mjs"));

  const viewReport = view.artifactVerifications.find(
    (r) => r.projectId === primary.id,
  );
  assert.ok(
    viewReport,
    "desk.view(o) should expose persisted artifactVerifications",
  );
  assert.equal(viewReport.ok, false);
  assert.equal(viewReport.passed, 3);
  assert.equal(viewReport.failed, 1);

  // Verify Phase 2 Quality woke up ONLY after Phase 1 finished and received upstreamVerifications
  assert.equal(
    qualityCallsWhilePhase1Incomplete,
    0,
    "Quality must make zero inference calls while Phase 1 Delivery is incomplete",
  );
  assert.ok(
    qualityCalls >= 3,
    "Quality must wake up and complete after Phase 1 Delivery finishes",
  );
  assert.ok(
    qualitySawUpstreamVerifications,
    "Quality prompt must include upstreamVerifications from host verification",
  );
  assert.ok(
    qualitySawHtmlFailure,
    "Quality prompt must receive exact failing portal/index.html html-a11y result",
  );
  assert.ok(
    qualitySawPassingUnitTest,
    "Quality prompt must receive sandboxed unit-test verification result for portal/app.test.mjs",
  );
  assert.ok(
    qualitySawVerificationGuidance,
    "Quality prompt must include deterministic upstreamVerifications instruction",
  );
});

test("Projects.start defensively filters self-dependencies from dependsOnProjects", (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const invoke: Invoke = async () => ({ status: "ok", tokens: 1, text: "{}" });
  const runner = new Runner(lab, invoke, 20, 480000);
  const desk = new OfficeService(new Conversations(runner));

  const upstreamId = randomUUID();
  const selfId = randomUUID();
  const onlySelfId = randomUUID();

  desk.start(
    o,
    {
      id: selfId,
      goal: "Verify client portal artifacts",
      due: "",
      limit: 5,
      employee: "",
      recall: false,
    },
    undefined,
    undefined,
    [selfId, upstreamId, selfId],
  );

  desk.start(
    o,
    {
      id: onlySelfId,
      goal: "Standalone verification check",
      due: "",
      limit: 5,
      employee: "",
      recall: false,
    },
    undefined,
    undefined,
    [onlySelfId],
  );

  const cards = desk.list(o);
  const withUpstream = cards.find((p) => p.id === selfId)!;
  const standalone = cards.find((p) => p.id === onlySelfId)!;

  assert.deepEqual(withUpstream.dependsOnProjects, [upstreamId]);
  assert.equal(standalone.dependsOnProjects, undefined);
});

test("HTTP readArtifact enforces strict validation, office isolation, traversal safety, and max path length", async () => {
  const lab = new Lab(":memory:");
  const host = serve(lab, "fixture");
  try {
    const artifacts = new CompanyArtifacts(lab.db);
    artifacts.saveOne("studio", {
      path: "portal/app.js",
      kind: "code",
      department: "Software Delivery",
      author: "Daniel",
      projectId: "proj-http-1",
      content: "export const ready = true;\n",
      summary: "Portal boot helper",
    });

    host.listen(0, "127.0.0.1");
    await once(host, "listening");
    const address = host.address();
    assert(address && typeof address !== "string");
    const origin = "http://127.0.0.1:" + address.port;

    const postRead = (office: string, body: unknown) =>
      fetch(`${origin}/api/${office}/desk`, {
        method: "POST",
        headers: {
          authorization: "Bearer fixture",
          origin,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });

    // 1. Valid path returns artifact content in its owning office
    const okRes = await postRead("studio", {
      kind: "readArtifact",
      path: "portal/app.js",
    });
    assert.equal(okRes.status, 200);
    const okData = (await okRes.json()) as {
      artifact: { path: string; content: string } | null;
    };
    assert.ok(okData.artifact);
    assert.equal(okData.artifact.path, "portal/app.js");
    assert.equal(okData.artifact.content, "export const ready = true;\n");

    // 2. Office isolation: another office cannot read studio's artifact
    const otherOfficeRes = await postRead("cloud", {
      kind: "readArtifact",
      path: "portal/app.js",
    });
    assert.equal(otherOfficeRes.status, 200);
    const otherOfficeData = (await otherOfficeRes.json()) as {
      artifact: unknown;
    };
    assert.equal(otherOfficeData.artifact, null);

    // 3. Path traversal attempt returns null artifact safely
    const traversalRes = await postRead("studio", {
      kind: "readArtifact",
      path: "../etc/passwd",
    });
    assert.equal(traversalRes.status, 200);
    const traversalData = (await traversalRes.json()) as {
      artifact: unknown;
    };
    assert.equal(traversalData.artifact, null);

    // 4. Oversized path (>120 chars) rejected by strict Zod schema with 400
    const oversizedRes = await postRead("studio", {
      kind: "readArtifact",
      path: "a".repeat(121),
    });
    assert.equal(oversizedRes.status, 400);

    // 5. Empty path or unexpected extra fields rejected by strict Zod schema with 400
    const emptyRes = await postRead("studio", {
      kind: "readArtifact",
      path: "",
    });
    assert.equal(emptyRes.status, 400);

    const extraFieldRes = await postRead("studio", {
      kind: "readArtifact",
      path: "portal/app.js",
      extra: true,
    });
    assert.equal(extraFieldRes.status, 400);
  } finally {
    await host.drain();
    lab.db.close();
  }
});
