import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  CrmOutbox,
  classifyInboundMessage,
  classifyThreadOutcome,
} from "../../../server/extensions/crmOutbox.ts";

test("classifyInboundMessage distinguishes genuine human replies from DSN and mailer-daemon bounces", () => {
  assert.equal(
    classifyInboundMessage([
      { name: "From", value: "Jane Founder <jane@acme.example>" },
      { name: "Subject", value: "Re: Intro to Acme" },
    ]),
    "reply",
  );

  assert.equal(
    classifyInboundMessage([
      { name: "From", value: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>" },
      { name: "Subject", value: "Delivery Status Notification (Failure)" },
    ]),
    "bounce",
  );

  assert.equal(
    classifyInboundMessage([
      { name: "From", value: "postmaster@contoso.onmicrosoft.com" },
      { name: "Subject", value: "Undeliverable: Quick question" },
    ]),
    "bounce",
  );

  assert.equal(
    classifyInboundMessage([
      { name: "From", value: "jane@acme.example" },
      { name: "Auto-Submitted", value: "auto-replied" },
      { name: "Subject", value: "Out of office" },
    ]),
    "bounce",
  );

  assert.equal(
    classifyInboundMessage([
      { name: "From", value: "notify@mx.example" },
      { name: "X-Failed-Recipients", value: "missing@acme.example" },
    ]),
    "bounce",
  );

  assert.equal(
    classifyInboundMessage([
      { name: "From", value: "mx@example.net" },
      {
        name: "Content-Type",
        value: 'multipart/report; report-type=delivery-status; boundary="abc"',
      },
    ]),
    "bounce",
  );
});

test("classifyThreadOutcome returns Bounce detected for DSN-only threads and Reply detected when a human replied", () => {
  const sent = {
    labelIds: ["SENT"],
    payload: { headers: [{ name: "Message-ID", value: "<1@sender.example>" }] },
  };
  const bounce = {
    labelIds: ["INBOX"],
    payload: {
      headers: [
        { name: "From", value: "mailer-daemon@googlemail.com" },
        { name: "X-Failed-Recipients", value: "missing@acme.example" },
      ],
    },
  };
  const human = {
    labelIds: ["INBOX"],
    payload: {
      headers: [
        { name: "From", value: "owner@acme.example" },
        { name: "Subject", value: "Re: Intro" },
      ],
    },
  };

  assert.equal(classifyThreadOutcome([sent]), "Sent");
  assert.equal(classifyThreadOutcome([sent, bounce]), "Bounce detected");
  assert.equal(classifyThreadOutcome([sent, bounce, human]), "Reply detected");
});

test("CrmOutbox check marks DSN bounces as Bounce detected and blocks follow-ups", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());

  const now = 1_800_000_000_000;
  const view = {
    version: "v1",
    createdBy: "mgr",
    manager: "mgr",
    leads: [{ domain: "acme.example", stage: "Qualified", next: "Follow up" }],
    research: {
      enabled: true,
      pages: ["https://acme.example/contact"],
      results: [
        {
          domain: "acme.example",
          url: "https://acme.example/contact",
          status: "read",
          mx: true,
          emails: ["info@acme.example"],
          checked: now - 1000,
        },
      ],
    },
  } as unknown as Parameters<CrmOutbox["view"]>[1];

  let threadMessages: Array<{
    id: string;
    labelIds: string[];
    payload: { headers: Array<{ name: string; value: string }> };
  }> = [];

  const mailbox = {
    sender: "ceo@studio.example",
    grant: "grant-1",
    async search() {
      return [];
    },
    async thread() {
      return threadMessages;
    },
    async deliver() {
      return { id: "gmail-msg-1", threadId: "gmail-thr-1" };
    },
  };

  const box = new CrmOutbox(
    db,
    () => view,
    () => mailbox as unknown as ReturnType<NonNullable<ConstructorParameters<typeof CrmOutbox>[2]>>,
    () => now,
  );

  assert.equal(
    box.queue("studio", "mgr", {
      domain: "acme.example",
      subject: "Quick idea for Acme",
      body: "Hello Acme team, sharing a quick engineering modernization idea.",
      followUp: false,
    }),
    true,
  );
  const initial = box.view("studio", view)[0];
  assert.ok(initial.approval);

  await box.act(
    "studio",
    { op: "outbox", id: initial.id, action: "send", approval: initial.approval, eligible: true },
    () => {},
  );
  assert.equal(box.view("studio", view)[0].state, "Sent");

  // Simulate Gmail delivering a mailer-daemon DSN bounce in the same thread
  threadMessages = [
    {
      id: "gmail-msg-1",
      labelIds: ["SENT"],
      payload: {
        headers: [{ name: "Message-ID", value: `<${initial.id}@studio.example>` }],
      },
    },
    {
      id: "gmail-dsn-1",
      labelIds: ["INBOX"],
      payload: {
        headers: [
          { name: "From", value: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>" },
          { name: "Subject", value: "Delivery Status Notification (Failure)" },
          { name: "X-Failed-Recipients", value: "info@acme.example" },
        ],
      },
    },
  ];

  await box.act("studio", { op: "outbox", id: initial.id, action: "check" }, () => {});
  assert.equal(box.view("studio", view)[0].state, "Bounce detected");

  // Follow-up must be refused after bounce
  assert.equal(
    box.queue("studio", "mgr", {
      domain: "acme.example",
      subject: "Following up",
      body: "Checking back in on our earlier message.",
      followUp: true,
    }),
    false,
  );
});
