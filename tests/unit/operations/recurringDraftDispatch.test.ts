import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { GoogleTools } from "../../../server/extensions/googleTools.ts";
import { managerOwnsProject } from "../../../src/projects/taskScope.ts";
import type { Office } from "../../../src/contracts.ts";

const GOOGLE_CLIENT = {
  client_id: "test-client.apps.googleusercontent.com",
  client_secret: "test-secret",
};

function createFixture(office: Office = "studio", paused = true) {
  const lab = new Lab(":memory:");
  const runner = new Runner(lab);
  const conversations = new Conversations(runner);
  const desk = new OfficeService(conversations, () => paused);
  const people = conversations.people(office);
  const manager = people.find((e) => e.role === "Manager")!;
  const researcher = people.find((e) => e.role === "Researcher")!;
  return { lab, runner, conversations, desk, manager, researcher, office };
}

async function connectSender(
  google: GoogleTools,
  office: Office,
  managerId: string,
) {
  const authUrl = await google.act(office, 4321, {
    op: "google",
    service: "sender",
    action: "start",
    manager: managerId,
  });
  assert.ok(authUrl, "Expected OAuth authorization URL");
  const state = new URL(authUrl).searchParams.get("state");
  assert.ok(state, "Expected OAuth state");
  const ok = await google.callback(
    new URLSearchParams({ state, code: "auth-code" }),
  );
  assert.equal(ok, true, "Expected OAuth callback to succeed");
}

function seedOperationAndDraft(
  desk: OfficeService,
  lab: Lab,
  office: Office,
  assigneeId: string,
  draftInput: {
    company?: string;
    domain: string;
    recipient: string;
    subject: string;
    body: string;
    projectId?: string | null;
  },
) {
  const op = desk.recurringOperations.create(
    office,
    {
      title: "30-min Lead Outreach",
      assignee: assigneeId,
      intervalMinutes: 30,
      kind: "lead_outreach",
      maxOutreach: 2,
      prompt: "Find qualified agency leads and stage personalized outreach drafts.",
    },
    "owner",
  );
  const runId = randomUUID();
  const projectId = draftInput.projectId ?? randomUUID();
  const now = Date.now();
  lab.db
    .prepare(
      `INSERT INTO recurring_operation_runs (
        id, operation_id, office, project_id, started_at, finished_at,
        status, leads_staged, drafts_staged, emails_sent, summary
      ) VALUES (?, ?, ?, ?, ?, ?, 'ok', 1, 1, 0, 'Staged 1 outreach draft')`,
    )
    .run(runId, op.id, office, projectId, now - 1000, now);

  const draftId = randomUUID();
  lab.db
    .prepare(
      `INSERT INTO recurring_outreach_drafts (
        id, operation_id, office, project_id, company, domain,
        recipient, subject, body, rationale, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Strong service fit', 'draft', ?)`,
    )
    .run(
      draftId,
      op.id,
      office,
      projectId,
      draftInput.company ?? "Acme Studio",
      draftInput.domain,
      draftInput.recipient,
      draftInput.subject,
      draftInput.body,
      now,
    );

  return { opId: op.id, runId, projectId, draftId };
}

test("sendDraft throws clear error and preserves status='draft' when Gmail sender is not connected", async (t) => {
  const { lab, desk, researcher, office } = createFixture();
  t.after(() => lab.db.close());

  assert.equal(desk.view(office).gmailSender.connected, false);
  assert.equal(desk.view(office).gmailSender.configured, false);

  const { draftId } = seedOperationAndDraft(desk, lab, office, researcher.id, {
    domain: "acme.example",
    recipient: "hello@acme.example",
    subject: "Quick idea for Acme",
    body: "Hi team, we noticed a few workflow improvements we can help with.",
  });

  await assert.rejects(
    () => desk.recurringOperations.sendDraft(office, draftId),
    /Connect Gmail sender in Tools before dispatching outreach drafts\./,
  );

  const row = lab.db
    .prepare("SELECT status FROM recurring_outreach_drafts WHERE office=? AND id=?")
    .get(office, draftId) as { status: string };
  assert.equal(row.status, "draft");
});

test("sendDraft rejects suppressed domains and invalid recipient header injection", async (t) => {
  const { lab, runner, desk, manager, researcher, office } = createFixture();
  t.after(() => lab.db.close());

  let sendCalls = 0;
  const http: typeof fetch = async (url) => {
    const href = String(url);
    if (href.endsWith("/token")) {
      return Response.json({
        access_token: "sender-token",
        expires_in: 3600,
        scope: "email https://www.googleapis.com/auth/gmail.send",
      });
    }
    if (href.endsWith("/userinfo")) {
      return Response.json({
        email: "owner@studio.example",
        verified_email: true,
      });
    }
    if (href.endsWith("/messages/send")) {
      sendCalls += 1;
      return Response.json({ id: "msg-unexpected", threadId: "thr-unexpected" });
    }
    throw new Error("Unexpected fetch: " + href);
  };

  const google = new GoogleTools(
    (o, m) => o === office && m === manager.id,
    GOOGLE_CLIENT,
    http,
  );
  runner.companyTools.google = google;
  await connectSender(google, office, manager.id);

  // 1. Suppressed domain in Local CRM
  lab.db
    .prepare("INSERT OR REPLACE INTO crm_suppression(office, domain) VALUES (?, ?)")
    .run(office, "blocked.example");

  const suppressed = seedOperationAndDraft(desk, lab, office, researcher.id, {
    domain: "blocked.example",
    recipient: "founder@blocked.example",
    subject: "Hello from our team",
    body: "Checking in on your upcoming redesign.",
  });

  await assert.rejects(
    () => desk.recurringOperations.sendDraft(office, suppressed.draftId),
    /suppressed in Local CRM/i,
  );

  const suppressedRow = lab.db
    .prepare("SELECT status FROM recurring_outreach_drafts WHERE office=? AND id=?")
    .get(office, suppressed.draftId) as { status: string };
  assert.equal(suppressedRow.status, "draft");

  // 2. Recipient header injection attempt
  const injected = seedOperationAndDraft(desk, lab, office, researcher.id, {
    domain: "victim.example",
    recipient: "victim@example.com\r\nBcc: evil@example.com",
    subject: "Partnering with your studio",
    body: "Would love to collaborate on client portals.",
  });

  await assert.rejects(
    () => desk.recurringOperations.sendDraft(office, injected.draftId),
    /Invalid recipient email address/i,
  );

  const injectedRow = lab.db
    .prepare("SELECT status FROM recurring_outreach_drafts WHERE office=? AND id=?")
    .get(office, injected.draftId) as { status: string };
  assert.equal(injectedRow.status, "draft");
  assert.equal(sendCalls, 0, "Neither rejected draft may invoke Gmail send API");
});

test("sendDraft dispatches via Gmail sender, updates DB counters, blocks double-send, and exposes gmailSender view", async (t) => {
  const { lab, runner, desk, manager, researcher, office } = createFixture(
    "studio",
    false,
  );
  t.after(() => lab.db.close());

  const sentPayloads: { raw: string; auth: string | null }[] = [];
  const http: typeof fetch = async (url, init) => {
    const href = String(url);
    if (href.endsWith("/token")) {
      return Response.json({
        access_token: "sender-token-123",
        expires_in: 3600,
        scope: "email https://www.googleapis.com/auth/gmail.send",
      });
    }
    if (href.endsWith("/userinfo")) {
      return Response.json({
        email: "owner@studio.example",
        verified_email: true,
      });
    }
    if (href.endsWith("/messages/send")) {
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body)) as { raw: string };
      sentPayloads.push({ raw: body.raw, auth: headers.get("authorization") });
      return Response.json({ id: "msg-001", threadId: "thr-001" });
    }
    throw new Error("Unexpected fetch: " + href);
  };

  const google = new GoogleTools(
    (o, m) => o === office && m === manager.id,
    GOOGLE_CLIENT,
    http,
    Date.now,
    undefined,
    undefined,
    () => "Studio, Inc.",
  );
  runner.companyTools.google = google;

  // Before connecting: configured=true, connected=false
  const viewBefore = desk.view(office);
  assert.equal(viewBefore.gmailSender.configured, true);
  assert.equal(viewBefore.gmailSender.connected, false);

  await connectSender(google, office, manager.id);

  // After connecting: connected=true with account and manager
  const viewConnected = desk.view(office);
  assert.equal(viewConnected.gmailSender.connected, true);
  assert.equal(viewConnected.gmailSender.configured, true);
  assert.equal(viewConnected.gmailSender.account, "owner@studio.example");
  assert.equal(viewConnected.gmailSender.manager, manager.id);

  const { opId, runId, draftId } = seedOperationAndDraft(
    desk,
    lab,
    office,
    researcher.id,
    {
      domain: "harborline.example",
      recipient: "partnerships@harborline.example",
      subject: "Overflow engineering support for Harborline",
      body: "Hi Harborline team,\nWe help boutique studios ship portals faster.\nReply opt-out anytime.",
    },
  );

  // Dispatch directly and verify result
  const result = await desk.recurringOperations.sendDraft(office, draftId);
  assert.deepEqual(result, {
    draftId,
    messageId: "msg-001",
    threadId: "thr-001",
    from: "owner@studio.example",
    to: "partnerships@harborline.example",
  });

  // Verify MIME payload & auth header
  assert.equal(sentPayloads.length, 1);
  assert.equal(sentPayloads[0].auth, "Bearer sender-token-123");
  const decoded = Buffer.from(sentPayloads[0].raw, "base64url").toString("utf8");
  assert.match(decoded, /^From: "Studio, Inc\." <owner@studio\.example>\r\n/);
  assert.match(decoded, /\r\nTo: partnerships@harborline\.example\r\n/);
  assert.match(
    decoded,
    /\r\nSubject: Overflow engineering support for Harborline\r\n/,
  );
  assert.match(decoded, /\r\nMIME-Version: 1\.0\r\n/);
  assert.match(decoded, /\r\nContent-Type: text\/plain; charset=UTF-8\r\n\r\n/);
  assert.ok(
    decoded.endsWith(
      "Hi Harborline team,\r\nWe help boutique studios ship portals faster.\r\nReply opt-out anytime.",
    ),
    "Body line endings should be normalized to CRLF",
  );

  // Verify DB state: draft marked sent, emails_sent incremented
  const opView = desk.view(office).recurringOperations.find((x) => x.id === opId)!;
  const draftView = opView.drafts.find((d) => d.id === draftId)!;
  assert.equal(draftView.status, "sent");
  const runView = opView.recentRuns.find((r) => r.id === runId)!;
  assert.equal(runView.emailsSent, 1);

  // Reject double-send on already-sent draft (both directly and via OfficeService.act)
  await assert.rejects(
    () => desk.recurringOperations.sendDraft(office, draftId),
    /already been sent/i,
  );
  await assert.rejects(
    () =>
      desk.act(office, {
        kind: "recurringOperation",
        op: "sendDraft",
        draftId,
      }),
    /already been sent/i,
  );
  assert.equal(sentPayloads.length, 1, "Double-send must not call Gmail again");

  // Verify OfficeService.act({ kind: 'recurringOperation', op: 'sendDraft' }) succeeds for a fresh draft
  const second = seedOperationAndDraft(desk, lab, office, researcher.id, {
    domain: "cinderpeak.example",
    recipient: "hello@cinderpeak.example",
    subject: "Dashboard collaboration",
    body: "Hi Cinderpeak team, happy to share our dashboard portfolio.",
  });
  const afterAct = await desk.act(office, {
    kind: "recurringOperation",
    op: "sendDraft",
    draftId: second.draftId,
  });
  const updatedOp = afterAct.recurringOperations.find((x) => x.id === second.opId)!;
  assert.equal(
    updatedOp.drafts.find((d) => d.id === second.draftId)?.status,
    "sent",
  );
  assert.equal(sentPayloads.length, 2);
});

test("CEO-created recurring operations launch with tickets[0].assignedBy === manager.id so managerOwnsProject is true", (t) => {
  const { lab, desk, manager, researcher, office } = createFixture();
  t.after(() => lab.db.close());

  const [ceoOp] = desk.recurringOperations.upsertFromCeo(office, manager.id, [
    {
      title: "CEO Daily Prospect Pulse",
      assignee: researcher.id,
      intervalMinutes: 60,
      kind: "lead_outreach",
      maxOutreach: 2,
      prompt: "Find two net-new agency prospects and stage outreach drafts.",
    },
  ]);

  const ceoLaunch = desk.recurringOperations.runNow(office, ceoOp.id);
  assert.equal(ceoLaunch.launched, true);
  assert.ok(ceoLaunch.projectId);

  const ceoProject = desk.list(office).find((p) => p.id === ceoLaunch.projectId);
  assert.ok(ceoProject, "CEO recurring operation should create a project");
  assert.equal(ceoProject.tickets.length, 1);
  assert.equal(ceoProject.tickets[0].assignedBy, manager.id);
  assert.equal(
    managerOwnsProject(ceoProject),
    true,
    "CEO-created recurring operation should be owned by the manager",
  );

  // Owner-created recurring operations are also CEO-managed so automated runs never nag the owner on every cycle
  const ownerOp = desk.recurringOperations.create(
    office,
    {
      title: "Owner Weekly Market Scan",
      assignee: researcher.id,
      intervalMinutes: 1440,
      kind: "research",
      prompt: "Summarize notable competitor announcements from the past week.",
    },
    "owner",
  );
  const ownerLaunch = desk.recurringOperations.runNow(office, ownerOp.id);
  assert.equal(ownerLaunch.launched, true);
  assert.ok(ownerLaunch.projectId);

  const ownerProject = desk
    .list(office)
    .find((p) => p.id === ownerLaunch.projectId);
  assert.ok(ownerProject, "Owner recurring operation should create a project");
  assert.equal(ownerProject.tickets.length, 1);
  assert.equal(ownerProject.tickets[0].assignedBy, manager.id);
  assert.equal(managerOwnsProject(ownerProject), true);
});

test("sendDraft automatically promotes Research/Qualified CRM leads to Contacted without downgrading Proposal ready or Closed", async (t) => {
  const { lab, runner, desk, manager, researcher, office } = createFixture(
    "studio",
    false,
  );
  t.after(() => lab.db.close());

  const http: typeof fetch = async (url) => {
    const href = String(url);
    if (href.endsWith("/token")) {
      return Response.json({
        access_token: "sender-token-crm",
        expires_in: 3600,
        scope: "email https://www.googleapis.com/auth/gmail.send",
      });
    }
    if (href.endsWith("/userinfo")) {
      return Response.json({
        email: "owner@studio.example",
        verified_email: true,
      });
    }
    if (href.endsWith("/messages/send")) {
      return Response.json({ id: "msg-crm-1", threadId: "thr-crm-1" });
    }
    throw new Error("Unexpected fetch: " + href);
  };

  const google = new GoogleTools(
    (o, m) => o === office && m === manager.id,
    GOOGLE_CLIENT,
    http,
    Date.now,
    undefined,
    undefined,
    () => "Studio, Inc.",
  );
  runner.companyTools.google = google;
  await connectSender(google, office, manager.id);

  // Create Local CRM with 2 leads: one Qualified and one already Proposal ready
  runner.companyTools.grantLocalCrm(office, manager.id, true);
  runner.companyTools.apply(
    office,
    manager.id,
    runner.companyTools.view(office, false).version,
    "qualifiedlead.example proposalready.example",
    {
      createCrm: true,
      leads: [
        {
          domain: "qualifiedlead.example",
          company: "Qualified Lead Co",
          stage: "Qualified",
          next: "Send initial outreach",
        },
        {
          domain: "proposalready.example",
          company: "Proposal Ready Co",
          stage: "Proposal ready",
          next: "Deliver final SOW",
        },
      ],
    },
  );

  const d1 = seedOperationAndDraft(desk, lab, office, researcher.id, {
    domain: "qualifiedlead.example",
    recipient: "hello@qualifiedlead.example",
    subject: "Intro from Studio",
    body: "Hi team, sharing an engineering modernization idea.",
  });
  await desk.recurringOperations.sendDraft(office, d1.draftId);

  const after1 = runner.companyTools.view(office, false).leads;
  const promoted = after1.find((l) => l.domain === "qualifiedlead.example");
  assert.equal(promoted?.stage, "Contacted");
  assert.match(promoted?.next ?? "", /Follow up in 3 days/i);

  // Sending a draft for an already Proposal ready lead must NOT downgrade it to Contacted
  const d2 = seedOperationAndDraft(desk, lab, office, researcher.id, {
    domain: "proposalready.example",
    recipient: "hello@proposalready.example",
    subject: "Following up on proposal",
    body: "Hi team, checking in on the proposal.",
  });
  await desk.recurringOperations.sendDraft(office, d2.draftId);

  const after2 = runner.companyTools.view(office, false).leads;
  const preserved = after2.find((l) => l.domain === "proposalready.example");
  assert.equal(preserved?.stage, "Proposal ready");
  assert.equal(preserved?.next, "Deliver final SOW");
});

test("senderAlias configures per-company From address for sendDraft, clears cleanly, and rejects invalid aliases", async (t) => {
  const { lab, runner, desk, manager, researcher, office } = createFixture(
    "studio",
    false,
  );
  t.after(() => lab.db.close());

  const sentRaw: string[] = [];
  const http: typeof fetch = async (url, init) => {
    const href = String(url);
    if (href.endsWith("/token")) {
      return Response.json({
        access_token: "sender-token-alias",
        expires_in: 3600,
        scope: "email https://www.googleapis.com/auth/gmail.send",
      });
    }
    if (href.endsWith("/userinfo")) {
      return Response.json({
        email: "primary@acme.example",
        verified_email: true,
      });
    }
    if (href.endsWith("/messages/send")) {
      const body = JSON.parse(String(init?.body)) as { raw: string };
      sentRaw.push(Buffer.from(body.raw, "base64url").toString("utf8"));
      return Response.json({ id: "msg-alias", threadId: "thr-alias" });
    }
    throw new Error("Unexpected fetch: " + href);
  };

  const google = new GoogleTools(
    (o, m) => o === office && m === manager.id,
    GOOGLE_CLIENT,
    http,
    Date.now,
    undefined,
    undefined,
    () => "Acme Studio",
  );
  runner.companyTools.google = google;
  await connectSender(google, office, manager.id);

  // Reject header-injection or malformed alias
  assert.throws(() =>
    runner.companyTools.act(office, {
      op: "senderAlias",
      version: runner.companyTools.view(office, false).version,
      alias: "hello@acme.example\r\nBcc: evil@example.com",
    }),
  );

  // Set valid alias
  const updated = runner.companyTools.act(office, {
    op: "senderAlias",
    version: runner.companyTools.view(office, false).version,
    alias: "hello@acme.example",
  });
  assert.equal(updated.senderAlias, "hello@acme.example");

  const d1 = seedOperationAndDraft(desk, lab, office, researcher.id, {
    domain: "clientone.example",
    recipient: "founder@clientone.example",
    subject: "Hello from alias",
    body: "Testing verified Gmail send-as alias.",
  });
  const res1 = await desk.recurringOperations.sendDraft(office, d1.draftId);
  assert.equal(res1.from, "hello@acme.example");
  assert.match(sentRaw[0], /^From: Acme Studio <hello@acme\.example>\r\n/);

  // Clear alias -> falls back to primary connected Gmail account
  const cleared = runner.companyTools.act(office, {
    op: "senderAlias",
    version: runner.companyTools.view(office, false).version,
    alias: "",
  });
  assert.equal(cleared.senderAlias, undefined);

  const d2 = seedOperationAndDraft(desk, lab, office, researcher.id, {
    domain: "clienttwo.example",
    recipient: "founder@clienttwo.example",
    subject: "Hello from primary",
    body: "Back to primary sender.",
  });
  const res2 = await desk.recurringOperations.sendDraft(office, d2.draftId);
  assert.equal(res2.from, "primary@acme.example");
  assert.match(
    sentRaw[1],
    /^From: Acme Studio <primary@acme\.example>\r\n/,
  );
});
