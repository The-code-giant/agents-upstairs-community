import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ServiceOAuth } from "../../../server/extensions/serviceOAuth.ts";
import { ServiceConnections } from "../../../server/extensions/serviceConnections.ts";
import { services } from "../../../src/extensions/serviceCatalog.ts";
const start = { op: "oauth", manager: "m", action: "start", id: "github" };
const token = "synthetic-secret-token";
const allowed = () => true;
for (const id of ["github", "slack"] as const)
  test(id + " direct PKCE only accepts exact consent once", async () => {
    const gh = id === "github";
    let url: URL;
    const connections = new ServiceConnections(allowed, async (_, init) => {
      assert.equal(
        new Headers(init?.headers).get("Authorization"),
        "Bearer " + token,
      );
      return Response.json(gh ? [] : { ok: true, channels: [] });
    });
    await assert.rejects(
      connections.act(
        "studio",
        { op: "service", action: "connect", id, manager: "m", token },
        () => {},
      ),
    );
    const auth = new ServiceOAuth(
      connections,
      allowed,
      { github: { id: "client", secret: "private" }, slack: { id: "1.2" } },
      async (_, init) => {
        const body = init?.body as URLSearchParams;
        assert.equal(body.get("client_secret"), gh ? "private" : null);
        assert.equal(
          createHash("sha256")
            .update(body.get("code_verifier")!)
            .digest("base64url"),
          url.searchParams.get("code_challenge"),
        );
        const grant = { access_token: token, scope: gh ? "" : "channels:read" };
        return Response.json(gh ? grant : { ok: true, authed_user: grant });
      },
    );
    const input = { ...start, id };
    const result = await auth.act("studio", 4398, input);
    assert("authorizationUrl" in result);
    url = new URL(result.authorizationUrl!);
    assert(!url.href.includes("private"));
    assert.equal(
      url.searchParams.get("redirect_uri"),
      gh
        ? "http://127.0.0.1:4398/oauth/github"
        : "http://localhost:4398/oauth/slack",
    );
    await assert.rejects(auth.act("studio", 4398, input));
    await assert.rejects(
      auth.act("studio", 4398, {
        ...input,
        action: "status",
        manager: "other",
      }),
    );
    const params = new URLSearchParams({
      code: "code",
      state: url.searchParams.get("state")!,
    });
    assert.equal(await auth.callback(gh ? "slack" : "github", params), false);
    assert.equal(await auth.callback(id, params), true);
    assert.equal(await auth.callback(id, params), false);
    assert.equal(connections.evidence("studio", "m").length, 1);
    assert.deepEqual(connections.evidence("studio", "other"), []);
    assert(
      !JSON.stringify([
        auth.view("studio"),
        connections.view("studio"),
      ]).includes(token),
    );
  });
for (const fail of [
  "denied",
  "expired",
  "cancel",
  "scope",
  "hold",
  "midflight",
])
  test("Direct authorization rejects " + fail, async () => {
    let now = 1000,
      epoch = "";
    const c = new ServiceConnections(allowed, async () => Response.json([]));
    const auth = new ServiceOAuth(
      c,
      allowed,
      { github: { id: "client", secret: "secret" } },
      async () => {
        if (fail === "midflight")
          await auth.act("studio", 4398, { ...start, action: "cancel" });
        return Response.json({
          access_token: token,
          scope: fail === "scope" ? "repo" : "",
        });
      },
      () => now,
      () => epoch,
    );
    const result = await auth.act("studio", 4398, start);
    assert("authorizationUrl" in result);
    const params = new URLSearchParams({
      state: new URL(result.authorizationUrl!).searchParams.get("state")!,
      code: "ok",
    });
    if (fail === "denied") params.set("error", "denied");
    if (fail === "expired") now += 600001;
    if (fail === "hold") epoch = "changed";
    if (fail === "cancel")
      await auth.act("studio", 4398, { ...start, action: "cancel" });
    assert.equal(await auth.callback("github", params), false);
    assert.deepEqual(c.view("studio"), []);
  });
for (const fail of ["success", "link", "tag", "provider", "credential"])
  test("Hosted integration " + fail, async () => {
    let tags: unknown;
    const c = new ServiceConnections(allowed, async () => Response.json([]));
    const auth = new ServiceOAuth(
      c,
      allowed,
      { nango: "synthetic-key" },
      async (url, init) => {
        const u = new URL(String(url));
        assert.equal(u.origin, "https://api.nango.dev");
        assert.equal(init?.redirect, "error");
        if (u.pathname === "/integrations")
          return Response.json({
            data: services.map((x) => {
              const provider = ["cloudflare", "sentry"].includes(x.id)
                ? x.id + "-oauth"
                : x.id;
              return { unique_key: provider, provider, auth_mode: "OAUTH2" };
            }),
          });
        if (u.pathname === "/connect/sessions") {
          const data = JSON.parse(String(init?.body));
          assert.equal(data.allowed_integrations.length, 1);
          tags = data.tags;
          return Response.json({
            data: {
              connect_link:
                fail === "link"
                  ? "https://example.org/?bad"
                  : "https://connect.nango.dev/?session=fixture",
            },
          });
        }
        const row = {
          provider: fail === "provider" ? "slack" : "github",
          provider_config_key: "github",
          connection_id: "one",
          tags: fail === "tag" ? {} : tags,
        };
        if (u.pathname === "/connections")
          return Response.json({ connections: [row] });
        return Response.json({
          ...row,
          credentials: {
            type: fail === "credential" ? "API_KEY" : "OAUTH2",
            access_token: token,
          },
        });
      },
    );
    assert.equal(auth.view("studio").length, 14);
    await assert.rejects(auth.act("studio", 4398, { ...start, id: "vercel" }));
    if (fail === "link") {
      await assert.rejects(auth.act("studio", 4398, start));
      return;
    }
    for (const { id } of services)
      if (id !== "vercel" && id !== "github") {
        await auth.act("studio", 4398, { ...start, id });
        await auth.act("studio", 4398, { ...start, id, action: "cancel" });
      }
    await auth.act("studio", 4398, start);
    const status = await auth.act("studio", 4398, {
      ...start,
      action: "status",
    });
    assert.equal(status.pending, false);
    assert.equal(c.view("studio").length, fail === "success" ? 1 : 0);
  });
