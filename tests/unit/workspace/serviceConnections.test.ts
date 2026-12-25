import test from "node:test";
import assert from "node:assert/strict";
import { ServiceConnections } from "../../../server/extensions/serviceConnections.ts";
import { services } from "../../../src/extensions/serviceCatalog.ts";
const fixtures: Record<string, unknown> = {
  slack: { ok: true, channels: [{}] },
  discord: [{}],
  github: [{ pull_request: {} }, {}],
  gitlab: [{}],
  linear: {
    data: {
      viewer: { assignedIssues: { nodes: [{ state: { type: "started" } }] } },
    },
  },
  notion: { results: [{}] },
  asana: { data: [{}] },
  todoist: { results: [{ due: { date: "2020-01-01" } }] },
  hubspot: { results: [{}] },
  stripe: { data: [{}] },
  vercel: { deployments: [{ state: "ERROR" }] },
  airtable: { bases: [{}] },
  dropbox: { used: 1048576 },
  cloudflare: { success: true, result: [{ status: "active" }] },
  sentry: [{}],
};
const manager = "manager",
  noop = () => {},
  token = "rk_test_synthetic-token";
const connect = { op: "service", manager, action: "connect", token };
for (const { id } of services)
  test(id + " returns scoped aggregate evidence only", async () => {
    let now = 1800000000000,
      held = false;
    const s = new ServiceConnections(
      () => !held,
      async (url, opts) => {
        assert.equal(new URL(String(url)).protocol, "https:");
        assert.equal(opts?.redirect, "error");
        assert.equal(opts?.credentials, "omit");
        assert.equal(
          new Headers(opts?.headers).get("authorization"),
          (id === "linear" ? "" : "Bearer ") + token,
        );
        assert.ok(!String(url).includes(token));
        return Response.json(fixtures[id]);
      },
      () => now,
    );
    await s.act(
      "studio",
      { ...connect, id },
      noop,
      id === "github" || id === "slack" ? { mode: "direct" } : undefined,
    );
    const summary = s.evidence("studio", manager)[0].summary;
    assert.match(summary, /1/);
    assert.ok(!JSON.stringify(s.view("studio")).includes(token));
    assert.deepEqual(s.evidence("studio", "someone"), []);
    assert.deepEqual(s.view("cloud"), []);
    held = true;
    assert.deepEqual(s.evidence("studio", manager), []);
    held = false;
    now += 900001;
    assert.deepEqual(s.evidence("studio", manager), []);
    await s.act(
      "studio",
      { op: "service", action: "refresh", id, manager },
      noop,
    );
    assert.equal(s.evidence("studio", manager).length, 1);
    now += 3600000;
    assert.deepEqual(s.view("studio"), []);
  });
test("fail closed on redirects, malformed responses, changed access, disconnect, and unsupported input", async () => {
  let response = async () => Response.json({ ok: false });
  const s = new ServiceConnections(
    () => true,
    () => response(),
  );
  const start = { ...connect, id: "cloudflare" };
  const op = { op: "service", manager, id: "cloudflare", action: "refresh" };
  await assert.rejects(
    s.act("studio", { ...start, url: "https://example.org" }, noop),
  );
  await assert.rejects(
    s.act("studio", { ...start, id: "stripe", token: "sk_test_full" }, noop),
  );
  await assert.rejects(s.act("studio", start, noop));
  response = async () => Response.redirect("https://example.org");
  await assert.rejects(s.act("studio", start, noop));
  assert.deepEqual(s.view("studio"), []);
  response = async () => Response.json(fixtures.cloudflare);
  await s.act("studio", start, noop);
  let n = 0;
  await assert.rejects(
    s.act("studio", op, () => {
      if (n++) throw Error();
    }),
  );
  assert.deepEqual(s.evidence("studio", manager), []);
  let finish!: (v: Response) => void;
  response = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const pending = s.act("studio", op, noop);
  await s.act("studio", { ...op, action: "disconnect" }, noop);
  finish(Response.json(fixtures.cloudflare));
  await assert.rejects(pending);
  assert.deepEqual(s.view("studio"), []);
});
