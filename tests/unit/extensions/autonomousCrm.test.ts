import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import {
  NativeAuth,
  desktopClients,
} from "../../../server/extensions/nativeAuth.ts";

test("grantLocalCrm grants manager and staging, is idempotent, respects holds, and never overwrites another manager", (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const runner = new Runner(lab);
  const tools = runner.companyTools;
  const o = "studio";
  const m1 = tools.view(o).managers[0].id;

  // Add a second active manager in the office roster to verify no-overwrite behavior.
  const roster = runner.team.get(o);
  const m2 = "studio-manager-2";
  roster.employees.push({
    id: m2,
    name: "Second manager",
    role: "Manager",
    active: true,
  });
  lab.db
    .prepare("UPDATE staff_rosters SET body=? WHERE office=?")
    .run(JSON.stringify(roster), o);

  // Refuses non-manager employee.
  assert.equal(tools.grantLocalCrm(o, "studio-researcher"), false);
  assert.equal(tools.view(o).manager, null);

  // Refuses when office is held.
  runner.holds.change(o, true, runner.holds.current(o).revision);
  assert.equal(tools.grantLocalCrm(o, m1), false);
  assert.equal(tools.view(o).manager, null);
  runner.holds.change(o, false, runner.holds.current(o).revision);

  // Refuses when manager is held.
  const empScope = runner.holds.employee(o, m1).scope;
  runner.holds.change(empScope, true, runner.holds.current(empScope).revision);
  assert.equal(tools.grantLocalCrm(o, m1), false);
  assert.equal(tools.view(o).manager, null);
  runner.holds.change(empScope, false, runner.holds.current(empScope).revision);

  // Grants manager without staging first, is idempotent, then upgrades staging.
  assert.equal(tools.grantLocalCrm(o, m1, false), true);
  assert.equal(tools.view(o).manager, m1);
  assert.equal(tools.view(o).staging, false);
  assert.equal(tools.grantLocalCrm(o, m1, false), false);
  assert.equal(tools.grantLocalCrm(o, m1, true), true);
  assert.equal(tools.view(o).staging, true);

  // Idempotent once manager and staging are granted.
  assert.equal(tools.grantLocalCrm(o, m1), false);

  // Refuses to overwrite a different already-assigned manager.
  assert.equal(tools.grantLocalCrm(o, m2), false);
  assert.equal(tools.view(o).manager, m1);

  // Never enables public research, partnership policy, or outbox.
  const view = tools.view(o);
  assert.equal(view.research?.enabled, false);
  assert.equal(view.partnership, undefined);
  assert.equal(view.outbox, undefined);

  // Fresh office default enableStaging = true grants both in one call.
  const other = "cloud";
  const otherManager = tools.view(other).managers[0].id;
  assert.equal(tools.grantLocalCrm(other, otherManager), true);
  assert.equal(tools.view(other).manager, otherManager);
  assert.equal(tools.view(other).staging, true);
  assert.equal(tools.grantLocalCrm(other, otherManager), false);
});

test("apply stages rich leads grounded in evidenceText, updates stages, rejects ungrounded domains, and exposes leadsSummary", (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const runner = new Runner(lab);
  const tools = runner.companyTools;
  const o = "studio";
  const m = tools.view(o).managers[0].id;

  assert.equal(tools.grantLocalCrm(o, m, true), true);
  assert.equal(tools.available(o, m)?.leadsSummary, undefined);

  const v1 = tools.view(o).version;
  const evidenceText = [
    "Reviewed vendor directory entries:",
    "1. Northstar Labs at https://www.Northstar.io/pricing builds workflow automation.",
    "2. Beta Systems (beta.org) operates regional logistics.",
  ].join("\n");

  const firstEvents = tools.apply(
    o,
    m,
    v1,
    "Find B2B workflow prospects including goal-lead.com.",
    {
      createCrm: true,
      leads: [
        {
          domain: "www.northstar.io",
          company: "Northstar Labs",
          stage: "Research",
          serviceFit: "AI workflow automation",
          source: "Public vendor directory",
          owner: "Office manager",
          next: "Verify decision maker and service fit",
        },
        {
          domain: "beta.org",
          stage: "Research",
          next: "Confirm logistics operations scope",
        },
        {
          domain: "goal-lead.com",
          company: "Goal Lead Co",
          stage: "Research",
          next: "Review public site",
        },
        {
          domain: "hallucinated.example.com",
          company: "Hallucinated Corp",
          stage: "Qualified",
          next: "Should be rejected because ungrounded",
        },
      ],
    },
    [],
    undefined,
    evidenceText,
  );

  assert.deepEqual(firstEvents, [
    "Created the local CRM",
    "Staged Northstar Labs (northstar.io) in the local CRM",
    "Staged beta.org in the local CRM",
    "Staged Goal Lead Co (goal-lead.com) in the local CRM",
  ]);

  const afterFirst = tools.view(o);
  assert.equal(afterFirst.mode, "local");
  assert.equal(afterFirst.leads.length, 3);
  assert.deepEqual(afterFirst.leads[0], {
    domain: "northstar.io",
    company: "Northstar Labs",
    stage: "Research",
    serviceFit: "AI workflow automation",
    source: "Public vendor directory",
    owner: "Office manager",
    next: "Verify decision maker and service fit",
  });
  assert.equal(
    afterFirst.leads.some((l) => l.domain === "hallucinated.example.com"),
    false,
  );

  // Advance stage: Research -> Qualified, preserving existing rich metadata.
  const qualifiedEvents = tools.apply(o, m, afterFirst.version, "", {
    leads: [
      {
        domain: "northstar.io",
        stage: "Qualified",
        next: "Draft tailored automation proposal",
      },
      {
        domain: "ungrounded-second.net",
        stage: "Research",
        next: "Must not be added",
      },
    ],
  });
  assert.deepEqual(qualifiedEvents, [
    "Updated lead northstar.io (Qualified)",
  ]);
  assert.equal(tools.view(o).leads.length, 3);
  assert.equal(tools.view(o).leads[0].stage, "Qualified");
  assert.equal(tools.view(o).leads[0].company, "Northstar Labs");
  assert.equal(tools.view(o).leads[0].serviceFit, "AI workflow automation");
  assert.equal(tools.view(o).leads[0].source, "Public vendor directory");
  assert.equal(tools.view(o).leads[0].owner, "Office manager");

  // Advance stage: Qualified -> Proposal ready.
  const proposalEvents = tools.apply(o, m, tools.view(o).version, "", {
    leads: [
      {
        domain: "northstar.io",
        stage: "Proposal ready",
        next: "Share proposal for owner review",
      },
    ],
  });
  assert.deepEqual(proposalEvents, [
    "Updated lead northstar.io (Proposal ready)",
  ]);
  assert.equal(tools.view(o).leads[0].stage, "Proposal ready");

  // available() exposes leadsSummary cleanly for the granted manager.
  const avail = tools.available(o, m);
  assert.equal(avail?.leadCount, 3);
  assert.deepEqual(avail?.leadsSummary, [
    {
      domain: "northstar.io",
      company: "Northstar Labs",
      stage: "Proposal ready",
      serviceFit: "AI workflow automation",
      next: "Share proposal for owner review",
    },
    {
      domain: "beta.org",
      stage: "Research",
      next: "Confirm logistics operations scope",
    },
    {
      domain: "goal-lead.com",
      company: "Goal Lead Co",
      stage: "Research",
      next: "Review public site",
    },
  ]);

  // Owner save op supports Proposal ready and optional metadata.
  const saved = tools.act(o, {
    op: "save",
    version: tools.view(o).version,
    domain: "beta.org",
    company: "Beta Systems",
    stage: "Proposal ready",
    serviceFit: "Dispatch triage",
    next: "Await owner approval",
  });
  const beta = saved.leads.find((l) => l.domain === "beta.org");
  assert.equal(beta?.company, "Beta Systems");
  assert.equal(beta?.stage, "Proposal ready");
  assert.equal(beta?.serviceFit, "Dispatch triage");

  // promoteLeadStage advances Research -> Contacted -> Proposal ready monotonically and never downgrades Closed.
  const promotedContacted = tools.promoteLeadStage(
    o,
    "https://www.goal-lead.com/about",
    "Contacted",
    "Follow up in 3 days if no reply (sent via Gmail)",
    ["Research", "Qualified"],
  );
  assert.equal(promotedContacted, true);
  assert.equal(
    tools.view(o).leads.find((l) => l.domain === "goal-lead.com")?.stage,
    "Contacted",
  );

  const promotedProposal = tools.promoteLeadStage(
    o,
    "goal-lead.com",
    "Proposal ready",
    "Review proposal brief in Work and send to prospect",
    ["Research", "Qualified", "Contacted"],
    "f5df4c6b-ed15-4e10-84dc-4956a7387560",
  );
  assert.equal(promotedProposal, true);
  const promotedLead = tools.view(o).leads.find((l) => l.domain === "goal-lead.com");
  assert.equal(promotedLead?.stage, "Proposal ready");
  assert.equal(
    promotedLead?.proposalProjectId,
    "f5df4c6b-ed15-4e10-84dc-4956a7387560",
  );

  // Must not downgrade Proposal ready back to Contacted
  const downgraded = tools.promoteLeadStage(
    o,
    "goal-lead.com",
    "Contacted",
    "Should not apply",
    ["Research", "Qualified"],
  );
  assert.equal(downgraded, false);
  assert.equal(
    tools.view(o).leads.find((l) => l.domain === "goal-lead.com")?.stage,
    "Proposal ready",
  );
});

test("NativeAuth.enabled accepts any valid custom user desktop Google OAuth JSON and disables when unset", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "native-google-client-"));
  const previousEnv = process.env.COMPANYOS_GOOGLE_DESKTOP_CLIENT;
  t.after(() => {
    if (previousEnv === undefined)
      delete process.env.COMPANYOS_GOOGLE_DESKTOP_CLIENT;
    else process.env.COMPANYOS_GOOGLE_DESKTOP_CLIENT = previousEnv;
    rmSync(dir, { recursive: true, force: true });
  });

  delete process.env.COMPANYOS_GOOGLE_DESKTOP_CLIENT;
  const auth = new NativeAuth(
    dir,
    () => true,
    () => "1",
  );

  // When unset, Google native services are disabled while non-Google remain enabled.
  assert.equal(auth.enabled("gmail"), false);
  assert.equal(auth.enabled("sender"), false);
  assert.equal(auth.enabled("history"), false);
  assert.equal(auth.enabled("github"), true);
  assert.equal(auth.enabled("slack"), true);

  // Point COMPANYOS_GOOGLE_DESKTOP_CLIENT at a valid user-supplied desktop OAuth JSON
  // whose client_id differs from the built-in desktopClients.google value.
  const customClientId =
    "123456789012-customdesktopclient.apps.googleusercontent.com";
  assert.notEqual(customClientId, desktopClients.google);
  const clientFile = join(dir, "google-desktop-client.json");
  writeFileSync(
    clientFile,
    JSON.stringify({
      installed: {
        client_id: customClientId,
        client_secret: "synthetic-test-secret",
      },
    }),
    { mode: 0o600 },
  );
  chmodSync(clientFile, 0o600);
  process.env.COMPANYOS_GOOGLE_DESKTOP_CLIENT = clientFile;

  assert.equal(auth.enabled("gmail"), true);
  assert.equal(auth.enabled("sender"), true);
  assert.equal(auth.enabled("history"), true);

  // Verify start() builds the Google OAuth URL using the custom installed client_id.
  const authUrl = new URL(await auth.start("studio", "manager", "gmail", 4398));
  assert.equal(authUrl.searchParams.get("client_id"), customClientId);
  await auth.disconnect("studio", "manager", "gmail");

  // Unsetting disables Google native auth again.
  delete process.env.COMPANYOS_GOOGLE_DESKTOP_CLIENT;
  assert.equal(auth.enabled("gmail"), false);
});

test("apply and extractDomains reject code/file names, fenced code blocks, relative paths, and email local-parts while accepting grounded real domains", (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const runner = new Runner(lab);
  const tools = runner.companyTools;
  const o = "studio";
  const m = tools.view(o).managers[0].id;

  assert.equal(tools.grantLocalCrm(o, m, true), true);
  assert.deepEqual(
    tools.apply(o, m, tools.view(o).version, "", { createCrm: true }),
    ["Created the local CRM"],
  );

  const evidenceText = [
    "Implemented app.js, index.html, storage.test.js, and src/pricing.js with console.log diagnostics.",
    "Also checked path-like src/pricing.com which is a relative path, not a prospect URL.",
    "```ts",
    "// Domains inside fenced code blocks must never be extracted as CRM leads:",
    "const sample = 'fenced-only.example';",
    "const url = 'https://code-block-only.io/api';",
    "```",
    "Contact alice.smith@company.com regarding `acmesoftware.example` and https://www.northstar.io/pricing.",
  ].join("\n");

  for (const bad of [
    "app.js",
    "index.html",
    "storage.test.js",
    "src/pricing.js",
    "console.log",
  ]) {
    const events = tools.apply(
      o,
      m,
      tools.view(o).version,
      `Inspect ${bad} from the build`,
      {
        leads: [
          {
            domain: bad,
            stage: "Research",
            next: "Should be rejected as non-domain",
          },
        ],
      },
      [],
      undefined,
      evidenceText,
    );
    assert.deepEqual(events, [], `Expected ${bad} to be rejected`);
  }

  const ungroundedEvents = tools.apply(
    o,
    m,
    tools.view(o).version,
    "Stage verified prospects from the review",
    {
      leads: [
        {
          domain: "fenced-only.example",
          stage: "Research",
          next: "Must be rejected because only inside fenced code block",
        },
        {
          domain: "code-block-only.io",
          stage: "Research",
          next: "Must be rejected because only inside fenced code block",
        },
        {
          domain: "pricing.com",
          stage: "Research",
          next: "Must be rejected because preceded by path slash in src/pricing.com",
        },
        {
          domain: "alice.smith",
          stage: "Research",
          next: "Must be rejected because it is an email local-part",
        },
      ],
    },
    [],
    undefined,
    evidenceText,
  );
  assert.deepEqual(ungroundedEvents, []);
  assert.equal(tools.view(o).leads.length, 0);

  const validEvents = tools.apply(
    o,
    m,
    tools.view(o).version,
    "Stage verified prospects from the review",
    {
      leads: [
        {
          domain: "northstar.io",
          company: "Northstar Labs",
          stage: "Qualified",
          next: "Prepare discovery brief",
        },
        {
          domain: "acmesoftware.example",
          company: "Acme Software",
          stage: "Research",
          next: "Review public site",
        },
        {
          domain: "company.com",
          company: "Company Inc",
          stage: "Research",
          next: "Verify partnership fit",
        },
      ],
    },
    [],
    undefined,
    evidenceText,
  );
  assert.deepEqual(validEvents, [
    "Staged Northstar Labs (northstar.io) in the local CRM",
    "Staged Acme Software (acmesoftware.example) in the local CRM",
    "Staged Company Inc (company.com) in the local CRM",
  ]);
  assert.deepEqual(
    tools.view(o).leads.map((l) => l.domain),
    ["northstar.io", "acmesoftware.example", "company.com"],
  );
});
