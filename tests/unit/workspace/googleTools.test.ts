import test from "node:test";
import assert from "node:assert/strict";
import { GoogleTools } from "../../../server/extensions/googleTools.ts";

const client = {
  client_id: "client.apps.googleusercontent.com",
  client_secret: "fixture",
};
const manager = "studio-manager";
const start = { op: "google", service: "gmail", action: "start", manager };
for (const service of ["gmail", "calendar"] as const)
  test(
    service + " requires a one-use owner flow and isolates live summaries",
    async () => {
      let now = 1800000000000,
        held = false;
      const http: typeof fetch = async (url, init) => {
        assert.equal(init?.redirect, "error");
        if (String(url).endsWith("/token")) {
          assert.ok((init?.body as URLSearchParams).get("code_verifier"));
          return Response.json({
            access_token: "fake-access",
            expires_in: 3600,
            scope:
              "email https://www.googleapis.com/auth/" +
              (service === "gmail" ? "gmail.labels" : "calendar.freebusy"),
          });
        }
        if (String(url).endsWith("/userinfo"))
          return Response.json({
            email: "owner@example.org",
            verified_email: true,
          });
        if (service === "gmail") {
          assert.ok(String(url).includes("/labels/INBOX?"));
          return Response.json({
            id: "INBOX",
            messagesTotal: 24,
            messagesUnread: 3,
          });
        }
        assert.ok(String(url).endsWith("/freeBusy"));
        return Response.json({
          calendars: {
            primary: {
              busy: [
                {
                  start: new Date(now).toISOString(),
                  end: new Date(now + 3600000).toISOString(),
                },
              ],
            },
          },
        });
      };
      const g = new GoogleTools(
        (o, m) => !held && o === "studio" && m === manager,
        client,
        http,
        () => now,
      );
      const a = { ...start, service };
      await assert.rejects(g.act("cloud", 4000, a));
      const url = new URL((await g.act("studio", 4000, a))!);
      assert.equal(
        url.searchParams.get("redirect_uri"),
        "http://127.0.0.1:4000/",
      );
      assert.equal(url.searchParams.get("code_challenge_method"), "S256");
      assert(!url.href.includes("fixture"));
      const cb = new URLSearchParams({
        state: url.searchParams.get("state")!,
        code: "fake",
      });
      assert.equal(await g.callback(cb), true);
      assert.equal(await g.callback(cb), false);
      assert(!JSON.stringify(g.view("studio")).includes("fake-access"));
      assert.match(
        g.evidence("studio", manager)[0].summary,
        service === "gmail" ? /^3 unread/ : /^60 busy/,
      );
      assert.deepEqual(g.evidence("cloud", manager), []);
      held = true;
      assert.deepEqual(g.evidence("studio", manager), []);
      held = false;
      now += 910000;
      assert.deepEqual(g.evidence("studio", manager), []);
      await g.act("studio", 4000, { ...a, action: "refresh" });
      assert.equal(g.evidence("studio", manager).length, 1);
      await g.act("studio", 4000, { ...a, action: "disconnect" });
      assert.deepEqual(g.evidence("studio", manager), []);
    },
  );
test("Google is unavailable without a configured client and refuses expired or canceled callbacks", async () => {
  let now = 1;
  await assert.rejects(new GoogleTools(() => true).act("studio", 4000, start));
  const g = new GoogleTools(
    () => true,
    client,
    async () => {
      throw Error("Unexpected fetch");
    },
    () => now,
  );
  const authorize = async () =>
    new URL((await g.act("studio", 4000, start))!).searchParams;
  const denied = await authorize();
  denied.set("error", "access_denied");
  assert.equal(await g.callback(denied), false);
  const late = await authorize();
  now += 310000;
  assert.equal(await g.callback(late), false);
  const canceled = await authorize();
  await g.act("studio", 4000, { ...start, action: "disconnect" });
  assert.equal(await g.callback(canceled), false);
});

test("Gmail history is scoped to the current research set and never shares addresses or message IDs", async () => {
  let version = "v1",
    change = false,
    match = true;
  const http: typeof fetch = async (url) => {
    if (String(url).endsWith("/token"))
      return Response.json({
        access_token: "fixture",
        expires_in: 3000,
        scope: "email https://www.googleapis.com/auth/gmail.readonly",
      });
    if (String(url).endsWith("/userinfo"))
      return Response.json({
        email: "owner@example.org",
        verified_email: true,
      });
    const query = new URL(String(url));
    assert.equal(query.pathname, "/gmail/v1/users/me/messages");
    assert.equal(
      query.searchParams.get("fields"),
      "messages(id),resultSizeEstimate",
    );
    assert.equal(query.searchParams.get("includeSpamTrash"), "true");
    assert.match(
      query.searchParams.get("q")!,
      /from:info@example.org to:info@example.org/,
    );
    if (change) version = "v2";
    return Response.json(
      match
        ? { messages: [{ id: "secret-id" }], resultSizeEstimate: 1 }
        : { resultSizeEstimate: 0 },
    );
  };
  const g = new GoogleTools(
    () => true,
    client,
    http,
    Date.now,
    (o, m) =>
      o === "studio" && m === manager
        ? { version, addresses: ["info@example.org"] }
        : undefined,
  );
  const a = { ...start, service: "history" };
  await assert.rejects(g.act("cloud", 4000, a));
  const url = new URL((await g.act("studio", 4000, a))!);
  assert.match(url.searchParams.get("scope")!, /gmail.readonly$/);
  const cb = new URLSearchParams({
    state: url.searchParams.get("state")!,
    code: "code",
  });
  assert.ok(await g.callback(cb));
  assert.deepEqual(g.evidence("studio", "another"), []);
  const evidence = JSON.stringify(g.evidence("studio", manager));
  assert.match(evidence, /possible prior contact, hold/);
  assert.doesNotMatch(evidence, /@|secret-id/);
  match = false;
  await g.act("studio", 4000, { ...a, action: "refresh" });
  assert.match(g.evidence("studio", manager)[0].summary, /no match/);
  change = true;
  await assert.rejects(g.act("studio", 4000, { ...a, action: "refresh" }));
  assert.deepEqual(g.evidence("studio", manager), []);
  await g.act("studio", 4000, { ...a, action: "disconnect" });
});
for (const [service, scope, path, body, expected] of [
  [
    "drive",
    "drive.metadata.readonly",
    "/drive/v3/files",
    {
      files: [
        {
          mimeType: "application/vnd.google-apps.spreadsheet",
          name: "private",
        },
      ],
    },
    /1 Sheets/,
  ],
  [
    "analytics",
    "analytics.readonly",
    "/v1beta/accountSummaries",
    { accountSummaries: [{ propertySummaries: [{ property: "private" }] }] },
    /1 Analytics/,
  ],
  [
    "searchConsole",
    "webmasters.readonly",
    "/webmasters/v3/sites",
    {
      siteEntry: [
        { permissionLevel: "siteOwner" },
        { permissionLevel: "siteUnverifiedUser" },
      ],
    },
    /1 Search Console/,
  ],
] as const)
  test(
    service + " returns aggregate data only under its own grant",
    async () => {
      const g = new GoogleTools(
        () => true,
        client,
        async (url) => {
          if (String(url).endsWith("/token"))
            return Response.json({
              access_token: "fake",
              expires_in: 3600,
              scope: "email https://www.googleapis.com/auth/" + scope,
            });
          if (String(url).endsWith("/userinfo"))
            return Response.json({
              email: "owner@example.org",
              verified_email: true,
            });
          assert.equal(new URL(String(url)).pathname, path);
          return Response.json(body);
        },
      );
      const url = new URL(
        (await g.act("studio", 4000, { ...start, service }))!,
      );
      assert.equal(
        url.searchParams.get("scope"),
        "email https://www.googleapis.com/auth/" + scope,
      );
      assert.ok(
        await g.callback(
          new URLSearchParams({
            state: url.searchParams.get("state")!,
            code: "test",
          }),
        ),
      );
      const summary = g.evidence("studio", manager)[0].summary;
      assert.match(summary, expected);
      assert.doesNotMatch(summary, /private|@/);
    },
  );

test("missing Google client can become available without restarting", () => {
  let ready = false;
  let calls = 0;
  const google = new GoogleTools(
    () => true,
    undefined,
    fetch,
    Date.now,
    undefined,
    () => {
      calls++;
      return ready ? client : undefined;
    },
  );
  assert.equal(
    google.view("studio").every((v) => !v.configured),
    true,
  );
  ready = true;
  assert.equal(
    google.view("studio").every((v) => v.configured),
    true,
  );
  const loaded = calls;
  google.view("studio");
  assert.equal(calls, loaded);
});

test("owner-authorized manager self-test is single use, threaded and stops on hold", async () => {
  const sent: { raw: string; threadId?: string }[] = [];
  let held = false;
  const g = new GoogleTools(
    () => !held,
    client,
    async (url, init) => {
      if (String(url).endsWith("/token"))
        return Response.json({
          access_token: "fake-access",
          expires_in: 3600,
          scope: "email https://www.googleapis.com/auth/gmail.send",
        });
      if (String(url).endsWith("/userinfo"))
        return Response.json({
          email: "owner@example.org",
          verified_email: true,
        });
      assert(String(url).endsWith("/messages/send"));
      sent.push(JSON.parse(String(init?.body)));
      if (sent.length === 3) held = true;
      return Response.json({ id: String(sent.length), threadId: "thread" });
    },
  );
  const link = new URL(
    (await g.act("studio", 4000, { ...start, service: "sender" }))!,
  );
  assert(
    await g.callback(
      new URLSearchParams({
        state: link.searchParams.get("state")!,
        code: "test",
      }),
    ),
  );
  const project = "deda5400-f15b-4e64-a83a-76f36c1ef5f0";
  const permit = {
    ...start,
    service: "sender",
    action: "authorizeSelfTest",
    account: "owner@example.org",
    project,
  };
  const run = () => g.testSender("studio", manager, project, () => true);
  assert.equal(await run(), undefined);
  await assert.rejects(
    g.act("studio", 4000, { ...permit, account: "other@example.org" }),
  );
  await g.act("studio", 4000, permit);
  assert(!g.canTestSender("studio", "other", project));
  assert(!g.canTestSender("studio", manager, "other"));
  assert.match((await run())!, /two distinct/);
  assert.equal(await run(), undefined);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].threadId, "thread");
  const [a, b] = sent.map((x) => Buffer.from(x.raw, "base64url").toString());
  assert(
    a.includes("To: owner@example.org") && b.includes("To: owner@example.org"),
  );
  assert(b.includes("In-Reply-To: " + a.match(/Message-ID: (\S+)/)![1]));
  await g.act("studio", 4000, permit);
  assert.match((await run())!, /Follow-up unverified/);
  assert.equal(sent.length, 3);
});
