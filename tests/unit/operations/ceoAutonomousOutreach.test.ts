import { test } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { RecurringOperations } from "../../../server/operations/recurringOperations.ts";
import { extractChatCeoActions } from "../../../server/conversation/conversations.ts";

function setupFixture() {
  const lab = new Lab(":memory:");
  const runner = new Runner(lab);
  const o = "studio" as const;
  const researcher = runner.team
    .get(o)
    .employees.find((e) => e.role === "Researcher")!.id;
  const manager = runner.team
    .get(o)
    .employees.find((e) => e.role === "Manager")!.id;

  const sentLog: Array<{ to: string; subject: string; body: string }> = [];
  let gmailConnected = false;

  (runner.companyTools as unknown as { google: unknown }).google = {
    view: () => [
      {
        service: "sender",
        manager,
        account: gmailConnected ? "ceo@example.com" : undefined,
        persistent: gmailConnected,
        error: gmailConnected ? undefined : "Not connected",
      },
    ],
    sendOutreachDraft: async (
      _office: string,
      _mgr: string,
      payload: { to: string; subject: string; body: string },
    ) => {
      sentLog.push(payload);
      return {
        id: "msg-" + sentLog.length,
        threadId: "thr-" + sentLog.length,
        from: "ceo@example.com",
      };
    },
  };

  const ops = new RecurringOperations(runner);
  return {
    lab,
    runner,
    o,
    researcher,
    manager,
    ops,
    sentLog,
    setGmailConnected: (v: boolean) => {
      gmailConnected = v;
    },
  };
}

test("setAutoSend requires connected Gmail and processCeoAutonomousOutreach approves valid drafts, rejects bad ones, and enforces daily cap", async () => {
  const { runner, o, researcher, ops, sentLog, setGmailConnected } =
    setupFixture();
  const created = ops.create(
    o,
    {
      title: "Prospecting",
      assignee: researcher,
      intervalMinutes: 30,
      kind: "lead_outreach",
      maxOutreach: 3,
      prompt: "Find qualified B2B software clients and draft outreach.",
    },
    "owner",
  );

  // Refuses when Gmail sender is disconnected
  assert.throws(
    () => ops.setAutoSend(o, created.id, true, 2),
    /Connect Gmail sender/,
  );

  setGmailConnected(true);
  const updated = ops.setAutoSend(o, created.id, true, 2);
  assert.equal(updated.autoSend, true);
  assert.equal(updated.dailySendCap, 2);

  // Stage 4 drafts: 1 bad noreply, 1 placeholder template, 2 valid, 1 extra valid (should stop at daily cap 2)
  const insert = runner.db.prepare(
    `INSERT INTO recurring_outreach_drafts (
      id, operation_id, office, project_id, company, domain,
      recipient, subject, body, rationale, status, created_at
    ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'Verified fit', 'draft', ?)`,
  );
  const now = Date.now();
  insert.run(
    "d-bad-noreply",
    created.id,
    o,
    "Bad Corp",
    "badcorp.io",
    "noreply@badcorp.io",
    "Web engineering help",
    "Hello Bad Corp team, we noticed your portal could benefit from custom web app engineering support. Would you be open to a brief call?",
    now + 5,
  );
  insert.run(
    "d-bad-placeholder",
    created.id,
    o,
    "Template Co",
    "templateco.io",
    "hello@templateco.io",
    "Quick question for [Company]",
    "Hello [Company] team, we help companies build web applications and automate operations. Open to a brief chat?",
    now + 4,
  );
  insert.run(
    "d-good-1",
    created.id,
    o,
    "Acme Logistics",
    "acmelogistics.io",
    "info@acmelogistics.io",
    "Engineering support for shipment visibility",
    "Hello Acme Logistics team, I saw your site focuses on multi-warehouse visibility and ERP integrations. We build custom web portals and integrations—would a brief call make sense?",
    now + 3,
  );
  insert.run(
    "d-good-2",
    created.id,
    o,
    "Northstar Foods",
    "northstarfoods.io",
    "contact@northstarfoods.io",
    "Improving wholesale ordering workflows",
    "Hello Northstar Foods team, your wholesale catalog looks like a great fit for streamlined B2B web ordering and SEO visibility. Open to a short intro conversation?",
    now + 2,
  );
  insert.run(
    "d-good-3-capped",
    created.id,
    o,
    "Summit Freight",
    "summitfreight.io",
    "sales@summitfreight.io",
    "Custom freight tracking portal",
    "Hello Summit Freight team, we build web apps and workflow automation for regional carriers and noticed your quote workflow could be streamlined. Interested in chatting?",
    now + 1,
  );

  assert.equal(ops.hasPendingAutonomousOutreach(o), true);

  const res = await ops.processCeoAutonomousOutreach(o, created.id);
  assert.equal(res.rejected, 2);
  assert.equal(res.sent, 2);
  assert.equal(res.skippedCap, 1);
  assert.deepEqual(res.errors, []);
  assert.equal(sentLog.length, 2);
  assert.deepEqual(
    sentLog.map((s) => s.to).sort(),
    ["contact@northstarfoods.io", "info@acmelogistics.io"],
  );

  // Daily cap is now reached (2/2 sent today)
  assert.equal(ops.hasPendingAutonomousOutreach(o), false);

  const view = ops.view(o)[0];
  assert.equal(view.sentToday, 2);
  const badDraft = view.drafts.find((d) => d.id === "d-bad-noreply");
  assert.equal(badDraft?.status, "dismissed");
  assert.ok(badDraft?.reviewNote?.startsWith("CEO rejected:"));
  const sentDraft = view.drafts.find((d) => d.id === "d-good-1");
  assert.equal(sentDraft?.status, "sent");
  assert.equal(sentDraft?.reviewNote, "CEO approved & sent via Gmail");
  assert.equal(sentDraft?.gmailMessageId, "msg-1");
  assert.equal(sentDraft?.fromAddress, "ceo@example.com");
  assert.equal(view.totalSentCount, 2);
  assert.equal(view.sentDrafts.length, 2);
  assert.ok(typeof view.nextSendWindowAt === "number" && view.nextSendWindowAt > Date.now());
});

test("extractChatCeoActions extracts and strips ceo-action blocks cleanly", () => {
  const raw =
    'I’ve resumed the prospecting workflow and started reviewing pending outreach drafts now.\n```ceo-action\n{"action":"resumeRecurring"}\n```\n```ceo-action\n{"action":"runCeoOutreach"}\n```\n```ceo-action\n{"action":"setDailySendCap","dailySendCap":25}\n```';
  const parsed = extractChatCeoActions(raw);
  assert.equal(
    parsed.reply,
    "I’ve resumed the prospecting workflow and started reviewing pending outreach drafts now.",
  );
  assert.deepEqual(parsed.actions, ["resumeRecurring", "runCeoOutreach"]);
  assert.equal(parsed.dailySendCap, 25);

  const outOfRange = extractChatCeoActions(
    'Hold on.\n```ceo-action\n{"action":"setDailySendCap","dailySendCap":999}\n```',
  );
  assert.equal(outOfRange.dailySendCap, undefined);
});
