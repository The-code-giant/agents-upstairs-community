import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import test from "node:test";
import { CrmOutbox } from "../../../server/extensions/crmOutbox.ts";
import type { CompanyToolsView } from "../../../server/extensions/companyTools.ts";
import { GoogleTools } from "../../../server/extensions/googleTools.ts";
const o = "studio",
  manager = "mgr",
  to = "info@example.org",
  subject = "Question",
  body = "Can we discuss search?",
  domain = "example.org",
  noop = () => {};
const draft = { subject, body, domain };
function setup(t: import("node:test").TestContext, to = "info@example.org") {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let now = 1800000000000;
  const url = "https://example.org/contact";
  const v: CompanyToolsView = {
    version: "a",
    leads: [{ domain, stage: "Qualified", next: "verify" }],
    mode: "local",
    business: "Studio",
    managers: [{ id: manager, name: "Sam" }],
    requests: [],
    manager,
    createdBy: manager,
    staging: false,
    research: {
      enabled: true,
      pages: [url],
      results: [
        { url, domain, mx: true, checked: now, emails: [to], status: "read" },
      ],
    },
  };
  const sent: string[] = [];
  const msg = { id: "m1", threadId: "t1" };
  const thread = [
    {
      id: "m1",
      labelIds: ["SENT"],
      payload: {
        headers: [{ name: "Message-ID", value: "<first@example.com>" }],
      },
    },
  ];
  const mail = {
    sender: "owner@example.com",
    grant: "grant",
    search: async (_id?: string) => (sent.length ? [msg] : []),
    thread: async () => thread,
    deliver: async (raw: string, _thread?: string) => {
      sent.push(Buffer.from(raw, "base64url").toString());
      return { ...msg, id: "m" + sent.length };
    },
  };
  const load = () =>
    new CrmOutbox(
      db,
      () => v,
      () => mail,
      () => now,
    );
  const box = load();
  assert.ok(box.queue(o, manager, draft));
  const approval = (i = 0) => {
    const item = box.view(o, v)[i];
    return {
      op: "outbox",
      id: item.id,
      action: "send",
      eligible: true,
      approval: item.approval,
    };
  };
  const later = () => {
    now += 73 * 3600000;
    v.research!.results[0].checked = now;
  };
  return { box, v, approval, mail, sent, load, later, thread };
}
test("only exact eligible messages can be sent and duplicate attempts are suppressed", async (t) => {
  const { box, v, approval, mail, sent } = setup(t);
  assert.ok(!box.queue(o, manager, draft));
  assert.ok(
    !box.queue(o, manager, {
      ...draft,
      subject: "x\r\nBcc: someone@example.org",
      followUp: true,
    }),
  );
  const original = approval();
  await assert.rejects(box.act("cloud", original, noop));
  await assert.rejects(box.act(o, { ...original, eligible: false }, noop));
  v.version = "b";
  await assert.rejects(box.act(o, original, noop));
  const old = approval();
  mail.grant = "changed";
  await assert.rejects(box.act(o, old, noop));
  v.leads[0].stage = "Research";
  assert.equal(approval().approval, undefined);
  v.leads[0].stage = "Qualified";
  v.research!.results[0].mx = null;
  assert.equal(approval().approval, undefined);
  v.research!.results[0].mx = true;
  const a = approval();
  const settled = await Promise.allSettled([
    box.act(o, a, noop),
    box.act(o, a, noop),
  ]);
  assert.equal(settled.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /To: info@example.org\r\nSubject: Question/);
  await assert.rejects(box.act(o, a, noop));
  assert.equal(box.view(o, v)[0].messageId, "m1");
});
test("a local hold during Gmail lookup invalidates the send", async (t) => {
  const { box, mail, approval, sent } = setup(t);
  const a = approval();
  mail.search = async () => {
    await box.act(o, { op: "outbox", id: a.id, action: "hold" }, noop);
    return [];
  };
  await assert.rejects(box.act(o, a, noop));
  assert.equal(sent.length, 0);
  assert.equal(approval().approval, undefined);
});
test("unknown outcomes survive restart and reconcile by matching Message-ID without resending", async (t) => {
  const { box, v, load, mail, approval, thread } = setup(t);
  const a = approval();
  mail.deliver = async () => {
    throw Error("timeout");
  };
  await assert.rejects(box.act(o, a, noop));
  const recovered = load();
  assert.equal(recovered.view(o, v)[0].state, "Unknown");
  await assert.rejects(recovered.act(o, a, noop));
  const check = { op: "outbox", action: "check", id: a.id };
  mail.search = async (id) => {
    assert.equal(id, a.id + "@example.com");
    return [{ id: "m1", threadId: "t1" }];
  };
  await assert.rejects(recovered.act(o, check, noop));
  thread[0].payload.headers[0].value = "<" + a.id + "@example.com>";
  await recovered.act(o, check, noop);
  assert.equal(recovered.view(o, v)[0].state, "Sent");
});
for (const reply of [false, true])
  test(
    "a fresh follow-up needs its own approval and stops on replies " + reply,
    async (t) => {
      const { box, approval, later, thread, sent, v } = setup(t);
      assert.ok(
        box.queue(o, manager, {
          ...draft,
          body: "Following up on my question",
          followUp: true,
        }),
      );
      assert.equal(approval(1).approval, undefined);
      await box.act(o, approval(), noop);
      assert.equal(approval(1).approval, undefined);
      later();
      const a = approval(1);
      assert.ok(a.approval);
      if (reply)
        thread.push({
          id: "m2",
          labelIds: ["INBOX"],
          payload: { headers: [] },
        });
      await box.act(o, a, noop);
      if (reply) {
        assert.equal(sent.length, 1);
        assert.equal(box.view(o, v)[0].state, "Reply detected");
      } else {
        assert.equal(sent.length, 2);
        assert.match(sent[1], /In-Reply-To: <first@example.com>/);
      }
      assert.equal(approval(1).approval, undefined);
    },
  );
test("a verified Gmail sender must match history and only the separate send scope can dispatch", async () => {
  let identity = "sender@example.org";
  let sends = 0;
  const google = new GoogleTools(
    () => true,
    {
      client_id: "client.apps.googleusercontent.com",
      client_secret: "fixture",
    },
    async (url, init) => {
      const path = String(url);
      if (path.endsWith("/token"))
        return Response.json({
          scope:
            "email https://www.googleapis.com/auth/gmail." +
            ((init!.body as URLSearchParams).get("code") === "sender"
              ? "send"
              : "readonly"),
          access_token: "token",
          expires_in: 3600,
        });
      if (path.endsWith("/userinfo"))
        return Response.json({ email: identity, verified_email: true });
      if (path.includes("/messages?"))
        return Response.json({ resultSizeEstimate: 0 });
      assert.equal(
        path,
        "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
      );
      assert.equal(init?.redirect, "error");
      sends++;
      return Response.json({ id: "one", threadId: "two" });
    },
    Date.now,
    () => ({ version: "v", addresses: [to] }),
  );
  const link = async (service: string) => {
    const params = new URL(
      (await google.act(o, 4317, {
        op: "google",
        service,
        action: "start",
        manager,
      }))!,
    ).searchParams;
    assert.ok(
      await google.callback(
        new URLSearchParams({ state: params.get("state")!, code: service }),
      ),
    );
  };
  await link("history");
  identity = "other@example.org";
  await link("sender");
  assert.equal(google.crmMailbox(o, manager, to), undefined);
  await google.act(o, 4317, {
    op: "google",
    service: "sender",
    action: "disconnect",
    manager,
  });
  identity = "sender@example.org";
  await link("sender");
  const mail = google.crmMailbox(o, manager, to)!;
  assert.equal(google.crmMailbox(o, manager, "other@example.org"), undefined);
  assert.equal((await mail.deliver("fixture")).threadId, "two");
  await google.act(o, 4317, {
    op: "google",
    service: "sender",
    action: "disconnect",
    manager,
  });
  await assert.rejects(mail.deliver("again"));
  assert.equal(sends, 1);
});

test("standing policy requires verified partnership invitation and replaces draft text", async (t) => {
  const { box, v, sent, load } = setup(t);
  const policy = {
    subject: "Partnership inquiry",
    body: "We would like to discuss a technology partnership.",
    followUpBody: "Following up on our technology partnership inquiry.",
  };
  box.setPolicy(o, manager, "owner@example.com", policy);
  assert.equal((await box.runPolicy(o, manager, noop)).sent, 0);
  const observation = v.research!.results[0];
  observation.emails = ["partners@example.org"];
  observation.partnershipInquiry = true;
  assert.ok(
    box.queue(o, manager, { ...draft, domain: "example.org" }) === false,
  );
  box.revokePolicy(o);
  assert.equal(load().policy(o), undefined);
  assert.equal(sent.length, 0);
});

for (const scenario of [
  "follow",
  "reply",
  "revoke",
  "unknown",
  "stale",
  "prior",
  "no invitation",
]) {
  test("partnership rule " + scenario, async (t) => {
    const { box, v, mail, sent, load, later, thread } = setup(
      t,
      "partners@example.org",
    );
    const row = v.research!.results[0];
    row.partnershipInquiry = scenario !== "no invitation";
    if (scenario === "stale") row.checked -= 86400001;
    box.setPolicy(o, manager, mail.sender, {
      subject,
      body,
      followUpBody: "Following up on our integration inquiry.",
    });
    if (scenario === "revoke")
      mail.search = async () => {
        box.revokePolicy(o);
        return [];
      };
    if (scenario === "unknown")
      mail.deliver = async () => {
        sent.push("attempt");
        throw Error();
      };
    if (scenario === "prior")
      mail.search = async () => [{ id: "other", threadId: "prior" }];
    await box.runPolicy(o, manager, noop);
    if (!["follow", "reply", "unknown"].includes(scenario)) {
      assert.equal(sent.length, 0);
      return;
    }
    assert.equal(sent.length, 1);
    await load().runPolicy(o, manager, noop);
    assert.equal(sent.length, 1);
    later();
    if (scenario === "reply")
      thread.push({ ...thread[0], id: "reply", labelIds: ["INBOX"] });
    await load().runPolicy(o, manager, noop);
    await load().runPolicy(o, manager, noop);
    assert.equal(sent.length, scenario === "follow" ? 2 : 1);
    if (scenario === "reply")
      assert.equal(box.view(o, v)[0].state, "Reply detected");
  });
}
