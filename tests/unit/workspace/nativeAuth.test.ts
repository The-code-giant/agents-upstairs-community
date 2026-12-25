import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NativeAuth } from "../../../server/extensions/nativeAuth.ts";
import { ServiceConnections } from "../../../server/extensions/serviceConnections.ts";
import { ServiceOAuth } from "../../../server/extensions/serviceOAuth.ts";
const clients = {
  github: "public123",
  slack: "100.200",
  google: "desktop.apps.googleusercontent.com",
};
const noop = async () => {};
for (const id of ["github", "slack", "gmail", "sender", "history"] as const)
  test(id + " desktop consent, restart, renewal and disconnect", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "native-auth-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let now = Date.now(),
      held = false,
      calls = 0;
    const http: typeof fetch = async (url, opts) => {
      assert.equal(opts?.redirect, "error");
      const fields = opts?.body as URLSearchParams;
      assert(!fields.has("client_secret"));
      if (String(url).endsWith("/device/code"))
        return Response.json({
          verification_uri: "https://github.com/login/device",
          device_code: "private-test-code",
          user_code: "TEST-1234",
          interval: 5,
          expires_in: 600,
        });
      calls++;
      if (id === "github" && calls === 1)
        return Response.json({ error: "authorization_pending" });
      if (fields.has("code")) assert(fields.has("code_verifier"));
      if (fields.get("grant_type") === "refresh_token") {
        assert.equal(fields.get("refresh_token"), "refresh-private");
        return Response.json({
          access_token: "renewed-private",
          refresh_token: "rotated-private",
          ...(id === "slack" ? { scope: "identify,channels:read" } : {}),
          expires_in: 3600,
        });
      }
      const data = {
        access_token: "access-private",
        refresh_token: "refresh-private",
        expires_in: 3600,
        scope:
          id === "github"
            ? ""
            : id === "gmail" || id === "sender" || id === "history"
              ? "email https://www.googleapis.com/auth/" +
                (
                  {
                    gmail: "gmail.labels",
                    sender: "gmail.send",
                    history: "gmail.readonly",
                  } as const
                )[id]
              : "channels:read",
      };
      return Response.json(
        id === "slack" ? { ok: true, authed_user: data } : data,
      );
    };
    const make = () =>
      new NativeAuth(
        dir,
        () => !held,
        () => "1",
        clients,
        http,
        () => now,
      );
    let auth = make();
    const svc = new ServiceConnections(
      () => true,
      async () => Response.json([]),
      () => now,
    );
    const oauth = new ServiceOAuth(svc, () => true, {});
    svc.managed = oauth.managed = auth;
    const link = new URL(
      await auth.start(
        "studio",
        "manager",
        id,
        4398,
        id === "history"
          ? { version: "1", addresses: ["test@example.com"] }
          : undefined,
      ),
    );
    if (id === "github") {
      assert.equal(auth.pending("studio", id)?.userCode, "TEST-1234");
      const status = () =>
        oauth.act("studio", 4398, {
          op: "oauth",
          manager: "manager",
          action: "status",
          id,
        });
      assert((await status()).pending);
      assert.equal(calls, 0);
      now += 5000;
      assert((await status()).pending);
      now += 5000;
      assert(!(await status()).pending);
      assert.equal(svc.evidence("studio", "manager").length, 1);
    } else {
      const params = new URLSearchParams({
        state: link.searchParams.get("state")!,
        code: "test",
      });
      assert(
        !(await auth.callback(
          params,
          noop,
          id === "slack" ? "gmail" : "slack",
        )),
      );
      assert(
        await auth.callback(params, noop, id === "slack" ? "slack" : "gmail"),
      );
      assert(
        !(await auth.callback(
          params,
          noop,
          id === "slack" ? "slack" : "gmail",
        )),
      );
    }
    const original = auth.grants("studio");
    assert.equal(original.length, 1);
    if (id === "history")
      assert.deepEqual(original[0].metadata, {
        version: "1",
        addresses: ["test@example.com"],
      });
    assert(!JSON.stringify(original).includes("private"));
    assert.equal(
      statSync(join(dir, "private-native-connections.json")).mode & 0o077,
      0,
    );
    auth = make();
    now += 3601000;
    assert.deepEqual(original, auth.grants("studio"));
    await assert.rejects(auth.access("studio", "other", id));
    held = true;
    await assert.rejects(auth.access("studio", "manager", id));
    held = false;
    const before = calls;
    const pair = await Promise.all([
      auth.access("studio", "manager", id),
      auth.access("studio", "manager", id),
    ]);
    assert.equal(calls, before + 1);
    assert(pair.every((x) => x.accessToken === "renewed-private"));
    await auth.disconnect("studio", "manager", id);
    assert.equal(make().grants("studio").length, 0);
  });
test("desktop cancellation, extra scope, and changed manager authority fail closed", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "native-auth-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let epoch = "1";
  const auth = new NativeAuth(
    dir,
    () => true,
    () => epoch,
    clients,
    async () =>
      Response.json({
        ok: true,
        authed_user: {
          access_token: "fake-data",
          scope: "channels:read,chat:write",
        },
      }),
  );
  for (const reason of ["cancel", "scope", "hold"]) {
    const link = new URL(await auth.start("studio", "manager", "slack", 4398));
    if (reason === "cancel")
      await auth.disconnect("studio", "manager", "slack");
    if (reason === "hold") epoch = "2";
    assert(
      !(await auth.callback(
        new URLSearchParams({
          state: link.searchParams.get("state")!,
          code: "test",
        }),
        noop,
        "slack",
      )),
    );
    assert.deepEqual(auth.grants("studio"), []);
  }
});

test("GitHub public profile fallback is labeled and scoped to GitHub only", async () => {
  const calls: string[] = [];
  const service = new ServiceConnections(
    () => true,
    async (url, opts) => {
      calls.push(String(url));
      assert.equal(opts?.redirect, "error");
      return String(url) === "https://api.github.com/user"
        ? Response.json({ public_repos: 7, login: "hidden" })
        : Response.json({}, { status: 404 });
    },
  );
  await service.act(
    "studio",
    {
      op: "service",
      manager: "m",
      id: "github",
      action: "connect",
      token: "synthetic-token",
    },
    () => {},
    { mode: "managed" },
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[1], "https://api.github.com/user");
});

test("sender replacement preserves the working grant unless verified identity matches", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sender-renew-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let email = "other@example.org",
    n = 0;
  const auth = new NativeAuth(
    dir,
    () => true,
    () => "stable",
    clients,
    async (url) =>
      String(url).endsWith("/userinfo")
        ? Response.json({ email, verified_email: true })
        : Response.json({
            access_token: "synthetic-access-" + ++n,
            refresh_token: "synthetic-refresh",
            expires_in: 3600,
            scope: "email https://www.googleapis.com/auth/gmail.send",
          }),
  );
  const consent = async (ref?: string) => {
    const link = new URL(
      await auth.start(
        "studio",
        "mgr",
        "sender",
        4398,
        undefined,
        ref ? { ref, account: "owner@example.org" } : undefined,
      ),
    );
    return auth.callback(
      new URLSearchParams({
        state: link.searchParams.get("state")!,
        code: "mock",
      }),
      noop,
      "gmail",
    );
  };
  assert(await consent());
  const { ref } = auth.grants("studio")[0];
  assert.equal(await consent(ref), false);
  assert.equal(
    (await auth.access("studio", "mgr", "sender")).accessToken,
    "synthetic-access-1",
  );
  email = "owner@example.org";
  assert(await consent(ref));
  assert.equal(
    (await auth.access("studio", "mgr", "sender")).accessToken,
    "synthetic-access-3",
  );
  assert.equal(auth.grants("studio")[0].ref, ref);
});
