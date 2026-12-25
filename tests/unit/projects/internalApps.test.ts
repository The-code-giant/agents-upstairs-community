import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { Supervisor } from "../../../server/team/supervisor.ts";
import type { Project } from "../../../server/projects/projects.ts";
import {
  formatInternalAppTitle,
  internalAppsForContext,
  listInternalApps,
} from "../../../server/projects/internalApps.ts";

function createTestOffice() {
  const lab = new Lab(":memory:");
  const runner = new Runner(lab);
  const conversations = new Conversations(runner);
  const supervisor = new Supervisor(conversations);
  const people = conversations.people("studio");
  const manager = people.find((e) => e.role === "Manager")!;
  const specialist = people.find((e) => e.role === "Researcher")!;
  return { lab, runner, conversations, supervisor, manager, specialist };
}

function makeProject(
  managerId: string,
  specialistId: string,
  overrides: Partial<Project> = {},
): Project {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    goal: "Extend internal client portal and coordinate CRM follow-ups",
    manager: managerId,
    due: "",
    limit: 6,
    used: 1,
    revision: 1,
    state: "Assigned",
    actor: specialistId,
    step: randomUUID(),
    recall: true,
    ongoing: {
      managerRuns: true,
      department: "Software Delivery",
      goalId: "goal-internal-apps",
      slot: 1,
    },
    tickets: [
      {
        id: randomUUID(),
        employee: specialistId,
        task: "Inspect existing internal apps and add filtering to the Client Portal",
        criteria: "Preserve existing passing checks and reuse the built app.",
      },
    ],
    log: [],
    ...overrides,
  };
}

test("formatInternalAppTitle formats folder/file names and preserves uppercase acronyms", () => {
  assert.equal(formatInternalAppTitle("roi-demo/index.html"), "ROI Demo");
  assert.equal(
    formatInternalAppTitle("client-portal/index.html"),
    "Client Portal",
  );
  assert.equal(
    formatInternalAppTitle("seo-geo-tracker/index.html"),
    "SEO GEO Tracker",
  );
  assert.equal(formatInternalAppTitle("index.html"), "Web App");
  assert.equal(
    formatInternalAppTitle("crm-dashboard/app.html"),
    "CRM Dashboard",
  );
  assert.equal(
    formatInternalAppTitle("saas-b2b_api/index.html"),
    "SaaS B2B API",
  );
  assert.equal(formatInternalAppTitle("ai-ux-kpi/index.htm"), "AI UX KPI");
  assert.equal(formatInternalAppTitle("qa-html-css-js-ts/index.html"), "QA HTML CSS JS TS");
  assert.equal(formatInternalAppTitle("calculator.html"), "Calculator");
  assert.equal(formatInternalAppTitle(""), "Web App");
});

test("listInternalApps discovers folder-grouped HTML apps, verification statuses, Local CRM, and enforces office isolation", (t) => {
  const { lab, runner, supervisor, manager } = createTestOffice();
  t.after(() => lab.db.close());

  // Empty office never throws and returns an empty list
  assert.deepEqual(
    listInternalApps(
      "studio",
      supervisor.artifacts,
      supervisor.verifications,
      runner.companyTools,
    ),
    [],
  );

  // 1. Verified folder app with index.html + secondary HTML + CSS + JS (and a deliverable that must not inflate fileCount)
  const portalProjectId = "proj-portal-1";
  supervisor.artifacts.saveOne("studio", {
    path: "deliverables/software-delivery/client-portal-projport.md",
    kind: "deliverable",
    department: "Software Delivery",
    author: "Daniel Park",
    projectId: portalProjectId,
    goalId: "goal-1",
    summary: "Deliverable doc",
    content: "# Client Portal Deliverable",
    createdAt: 1000,
  });
  supervisor.artifacts.saveOne("studio", {
    path: "client-portal/index.html",
    kind: "design",
    department: "Software Delivery",
    author: "Daniel Park",
    projectId: portalProjectId,
    goalId: "goal-1",
    summary: "Interactive onboarding portal for agency clients",
    content:
      '<!doctype html><html lang="en"><head><title>Client Portal</title><link rel="stylesheet" href="./styles.css"></head><body><main><h1>Client Portal</h1></main><script src="./app.js"></script></body></html>',
    createdAt: 1000,
  });
  supervisor.artifacts.saveOne("studio", {
    path: "client-portal/preview.html",
    kind: "design",
    department: "Software Delivery",
    author: "Daniel Park",
    projectId: portalProjectId,
    goalId: "goal-1",
    summary: "Secondary preview page that should collapse under index.html",
    content:
      '<!doctype html><html lang="en"><head><title>Preview</title></head><body><main>Preview</main></body></html>',
    createdAt: 1050,
  });
  supervisor.artifacts.saveOne("studio", {
    path: "client-portal/styles.css",
    kind: "design",
    department: "Software Delivery",
    author: "Daniel Park",
    projectId: portalProjectId,
    goalId: "goal-1",
    summary: "Portal styles",
    content: "main { padding: 16px; }",
    createdAt: 1100,
  });
  supervisor.artifacts.saveOne("studio", {
    path: "client-portal/app.js",
    kind: "code",
    department: "Software Delivery",
    author: "Daniel Park",
    projectId: portalProjectId,
    goalId: "goal-1",
    summary: "Portal logic",
    content: "export const initPortal = () => true;",
    createdAt: 1200,
  });

  const portalReport = supervisor.verifications.verifyAndSave(
    "studio",
    portalProjectId,
    supervisor.artifacts.forProjects(
      "studio",
      [portalProjectId],
      Number.MAX_SAFE_INTEGER,
    ),
  );
  assert.equal(portalReport.ok, true);
  assert.ok(portalReport.passed > 0);

  // 2. Newer app with failing HTML verification ("issues")
  const roiProjectId = "proj-roi-2";
  supervisor.artifacts.saveOne("studio", {
    path: "roi-demo/index.html",
    kind: "design",
    department: "Growth",
    author: "Maya Lin",
    projectId: roiProjectId,
    goalId: "goal-2",
    summary: "ROI calculator prototype",
    content: "<div>Missing html lang, title, and main landmark</div>",
    createdAt: 2500,
  });
  supervisor.artifacts.saveOne("studio", {
    path: "roi-demo/calc.js",
    kind: "code",
    department: "Growth",
    author: "Maya Lin",
    projectId: roiProjectId,
    goalId: "goal-2",
    summary: "ROI calculation helpers",
    content: "export const roi = (gain, cost) => (gain - cost) / cost;",
    createdAt: 2600,
  });
  const roiReport = supervisor.verifications.verifyAndSave(
    "studio",
    roiProjectId,
    supervisor.artifacts.forProjects(
      "studio",
      [roiProjectId],
      Number.MAX_SAFE_INTEGER,
    ),
  );
  assert.equal(roiReport.ok, false);
  assert.ok(roiReport.failed > 0);

  // 3. Unverified non-index HTML app in its own folder
  const qaProjectId = "proj-qa-3";
  supervisor.artifacts.saveOne("studio", {
    path: "qa-board/app.html",
    kind: "design",
    department: "Quality",
    author: "Samira Patel",
    projectId: qaProjectId,
    goalId: "goal-3",
    summary: "",
    content:
      '<!doctype html><html lang="en"><head><title>QA</title></head><body><main>QA</main></body></html>',
    createdAt: 1800,
  });

  // 4. Separate office ("cloud") artifact must remain strictly isolated
  supervisor.artifacts.saveOne("cloud", {
    path: "cloud-console/index.html",
    kind: "design",
    department: "Platform",
    author: "Noah Reed",
    projectId: "proj-cloud-1",
    goalId: "goal-cloud",
    summary: "Cloud-only console",
    content:
      '<!doctype html><html lang="en"><head><title>Cloud</title></head><body><main>Cloud</main></body></html>',
    createdAt: 9000,
  });

  // Before Local CRM creation: only the 3 studio web apps, ordered by updatedAt DESC
  const beforeCrm = listInternalApps(
    "studio",
    supervisor.artifacts,
    supervisor.verifications,
    runner.companyTools,
  );
  assert.deepEqual(
    beforeCrm.map((a) => ({
      id: a.id,
      kind: a.kind,
      title: a.title,
      entry: a.entry,
      status: a.status,
      fileCount: a.fileCount,
      updatedAt: a.updatedAt,
    })),
    [
      {
        id: "app:roi-demo/index.html",
        kind: "web-app",
        title: "ROI Demo",
        entry: "roi-demo/index.html",
        status: "issues",
        fileCount: 2,
        updatedAt: 2600,
      },
      {
        id: "app:qa-board/app.html",
        kind: "web-app",
        title: "QA Board",
        entry: "qa-board/app.html",
        status: "unverified",
        fileCount: 1,
        updatedAt: 1800,
      },
      {
        id: "app:client-portal/index.html",
        kind: "web-app",
        title: "Client Portal",
        entry: "client-portal/index.html",
        status: "verified",
        fileCount: 4,
        updatedAt: 1200,
      },
    ],
  );
  assert.equal(beforeCrm.some((a) => a.entry.includes("preview.html")), false);
  assert.equal(beforeCrm.some((a) => a.entry.includes("cloud-console")), false);
  assert.ok(beforeCrm[1].summary.length > 0 && beforeCrm[1].summary.length <= 160);

  // Create Local CRM with 0 leads first
  assert.equal(runner.companyTools.grantLocalCrm("studio", manager.id, true), true);
  const accessEmpty = runner.companyTools.available("studio", manager.id)!;
  runner.companyTools.apply("studio", manager.id, accessEmpty.version, "", {
    createCrm: true,
  });

  const withEmptyCrm = listInternalApps(
    "studio",
    supervisor.artifacts,
    supervisor.verifications,
    runner.companyTools,
  );
  const emptyCrm = withEmptyCrm.at(-1)!;
  assert.equal(withEmptyCrm.length, 4);
  assert.equal(emptyCrm.id, "crm:local");
  assert.equal(emptyCrm.kind, "crm");
  assert.equal(emptyCrm.title, "Local CRM");
  assert.equal(emptyCrm.entry, "local-crm");
  assert.equal(emptyCrm.department, "Operations");
  assert.equal(emptyCrm.author, "Company");
  assert.equal(emptyCrm.status, "active");
  assert.equal(emptyCrm.fileCount, 0);
  assert.equal(
    emptyCrm.summary,
    "Local SQLite CRM ready for staging leads and tracking follow-ups.",
  );

  // Stage leads in Local CRM and verify live lead count and stage summary
  const accessLeads = runner.companyTools.available("studio", manager.id)!;
  runner.companyTools.apply(
    "studio",
    manager.id,
    accessLeads.version,
    "Evaluate acme.io and brightpath.co for pilot outreach",
    {
      leads: [
        {
          domain: "acme.io",
          company: "Acme Corp",
          stage: "Qualified",
          next: "Prepare technical scoping note",
        },
        {
          domain: "brightpath.co",
          company: "BrightPath",
          stage: "Proposal ready",
          next: "Send ROI demo walkthrough",
        },
      ],
    },
  );

  const withLeadsCrm = listInternalApps(
    "studio",
    supervisor.artifacts,
    supervisor.verifications,
    runner.companyTools,
  );
  const populatedCrm = withLeadsCrm.find((a) => a.kind === "crm")!;
  assert.equal(populatedCrm.fileCount, 2);
  assert.equal(
    populatedCrm.summary,
    "2 staged leads (1 Qualified, 1 Proposal ready)",
  );

  // Verify office isolation on "cloud"
  const cloudApps = listInternalApps(
    "cloud",
    supervisor.artifacts,
    supervisor.verifications,
    runner.companyTools,
  );
  assert.deepEqual(
    cloudApps.map((a) => a.id),
    ["app:cloud-console/index.html"],
  );

  // Verify internalAppsForContext strips author/updatedAt and preserves exact fields
  const ctxApps = internalAppsForContext(withLeadsCrm);
  assert.equal(ctxApps.length, 4);
  assert.deepEqual(Object.keys(ctxApps[0]).sort(), [
    "department",
    "entry",
    "fileCount",
    "id",
    "kind",
    "status",
    "summary",
    "title",
  ]);
});

test("Supervisor.context includes internalApps on non-private assignments and omits it on private projects", (t) => {
  const { lab, runner, supervisor, manager, specialist } = createTestOffice();
  t.after(() => lab.db.close());

  supervisor.artifacts.saveOne("studio", {
    path: "client-portal/index.html",
    kind: "design",
    department: "Software Delivery",
    author: specialist.name,
    projectId: "proj-portal-ctx",
    goalId: "goal-ctx",
    summary: "Team-built client portal",
    content:
      '<!doctype html><html lang="en"><head><title>Client Portal</title></head><body><main>Portal</main></body></html>',
    createdAt: 5000,
  });

  runner.companyTools.grantLocalCrm("studio", manager.id, true);
  const access = runner.companyTools.available("studio", manager.id)!;
  runner.companyTools.apply(
    "studio",
    manager.id,
    access.version,
    "Stage northstar.io in Local CRM",
    {
      createCrm: true,
      leads: [
        {
          domain: "northstar.io",
          company: "Northstar",
          stage: "Research",
          next: "Verify fit",
        },
      ],
    },
  );

  // Non-private managed project receives internalApps
  const managedProject = makeProject(manager.id, specialist.id);
  const managedCtx = supervisor.context("studio", managedProject, []);
  assert.ok(Array.isArray(managedCtx.internalApps));
  assert.deepEqual(
    managedCtx.internalApps?.map((a) => ({
      id: a.id,
      kind: a.kind,
      title: a.title,
      fileCount: a.fileCount,
    })),
    [
      {
        id: "app:client-portal/index.html",
        kind: "web-app",
        title: "Client Portal",
        fileCount: 1,
      },
      {
        id: "crm:local",
        kind: "crm",
        title: "Local CRM",
        fileCount: 1,
      },
    ],
  );

  // Private document project omits internalApps
  const sha = "a".repeat(64);
  const docProject = makeProject(manager.id, specialist.id, {
    document: {
      name: "private-report.md",
      employee: specialist.id,
      first: 1,
      last: 12,
      fileHash: sha,
      excerptHash: sha,
      nonce: randomUUID(),
      at: Date.now(),
      state: "Approved",
    },
  });
  assert.equal(supervisor.context("studio", docProject, []).internalApps, undefined);

  // Private attachment project omits internalApps
  const attachmentProject = makeProject(manager.id, specialist.id, {
    attachment: "Confidential owner attachment excerpt",
  });
  assert.equal(
    supervisor.context("studio", attachmentProject, []).internalApps,
    undefined,
  );

  // Public research project omits internalApps
  const publicResearchProject = makeProject(manager.id, specialist.id, {
    publicResearch: true,
  });
  assert.equal(
    supervisor.context("studio", publicResearchProject, []).internalApps,
    undefined,
  );
});
