import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Staff } from "../../../server/team/staff.ts";
import { Registry } from "../../../server/extensions/extensions.ts";
import { pack } from "../../../server/extensions/publish.ts";
import { remoteAnalytics } from "../../../server/extensions/remoteAnalytics.ts";
const id = "traffic-report",
  employee = "studio-researcher",
  property = "123";
const bundle = pack(
  {
    id,
    title: "Report",
    tool: "analytics_report",
    permission: "analytics.summary",
    skill: "Review four totals",
    version: "1.0.0",
  },
  generateKeyPairSync("ed25519").privateKey,
);
function fixture() {
  const db = new Lab(":memory:").db;
  const team = new Staff(db);
  const registry = new Registry(db, team);
  const install = {
    kind: "install",
    employee,
    property,
    bundle,
    trusted: bundle.publisher,
  };
  const { hash } = registry.apply("studio", install).installed[0];
  const binding = {
    office: "studio" as const,
    employee,
    id,
    publisher: bundle.publisher,
    property,
    nonce: hash,
    endpoint: "https://example.invalid/mcp",
    token: "fixture",
  };
  let calls = 0;
  const tool = {
    name: "analytics_summary",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: { property: { type: "string" } },
      required: ["property"],
      additionalProperties: false,
    },
  };
  const ctrl = new AbortController();
  const run = (edit?: (n: number, res: Response) => Response) =>
    remoteAnalytics(
      registry,
      "studio",
      employee,
      id,
      () => binding,
      async (url, init) => {
        calls++;
        assert.equal(url, "https://example.invalid/mcp");
        assert.equal(init?.redirect, "error");
        assert.ok(init?.signal);
        assert.equal(
          new Headers(init?.headers).get("authorization"),
          "Bearer fixture",
        );
        const msg = JSON.parse(String(init?.body));
        assert.equal(
          msg.method,
          [
            "initialize",
            "notifications/initialized",
            "tools/list",
            "tools/call",
          ][calls - 1],
        );
        const result =
          calls === 1
            ? {
                protocolVersion: "2025-06-18",
                serverInfo: { name: "test", version: "1" },
                capabilities: { tools: {} },
              }
            : calls === 3
              ? { tools: [{ name: "send_email" }, tool] }
              : {
                  content: [],
                  structuredContent: {
                    property,
                    metrics: ["4", "3", "2", "1"],
                  },
                };
        if (calls === 4)
          assert.deepEqual(msg.params, {
            name: "analytics_summary",
            arguments: { property },
          });
        const res =
          calls === 2
            ? new Response("", { status: 202 })
            : Response.json({ jsonrpc: "2.0", id: msg.id, result });
        return edit ? edit(calls, res) : res;
      },
      ctrl.signal,
    );
  return {
    run,
    ctrl,
    pause: () => registry.apply("studio", { kind: "suspend", id, hash }),
    binding,
    tool,
    calls: () => calls,
    retire: () => team.apply("studio", { kind: "retire", employee }),
    replace: () => {
      registry.apply("studio", { kind: "remove", id, hash });
      registry.apply("studio", install);
    },
  };
}
test("stateless MCP calls only the approved read with a host supplied property", async () => {
  const f = fixture();
  assert.deepEqual(await f.run(), ["4", "3", "2", "1"]);
  assert.equal(f.calls(), 4);
  for (const change of [
    { endpoint: "http://example.invalid" },
    { employee: "cloud-researcher" },
    { office: "cloud" },
    { nonce: "stale" },
    { publisher: "wrong" },
    { property: "999" },
  ]) {
    const g = fixture();
    Object.assign(g.binding, change);
    await assert.rejects(g.run(), /Analytics unavailable/);
    assert.equal(g.calls(), 0);
  }
});
test("MCP suppresses revoked responses and rejects scope drift during discovery", async () => {
  for (const n of [1, 2, 3, 4]) {
    const f = fixture();
    await assert.rejects(
      f.run((i, r) => {
        if (i === n) f.replace();
        return r;
      }),
      /Analytics unavailable/,
    );
    assert.equal(f.calls(), n);
  }
  for (const mode of ["retire", "credentials", "schema", "write"]) {
    const f = fixture();
    if (mode === "schema") f.tool.inputSchema.additionalProperties = true;
    if (mode === "write") f.tool.annotations.readOnlyHint = false;
    await assert.rejects(
      f.run((i, r) => {
        if (i === 3 && mode === "retire") f.retire();
        if (i === 3 && mode === "credentials") f.binding.token = "different";
        return r;
      }),
      /Analytics unavailable/,
    );
    assert.equal(f.calls(), 3);
  }
});
test("MCP rejects redirects, sessions, SSE, mismatched results and oversized or private errors", async () => {
  for (const bad of [
    Response.redirect("https://example.invalid/elsewhere"),
    Response.json({}, { headers: { "mcp-session-id": "x" } }),
    new Response("raw", { headers: { "content-type": "text/event-stream" } }),
    Response.json({ jsonrpc: "2.0", id: 123, result: {} }),
    Response.json({
      jsonrpc: "2.0",
      id: 3,
      result: {
        content: [],
        structuredContent: { property: "456", metrics: ["1", "2", "3", "4"] },
      },
    }),
    Response.json("a".repeat(65536)),
    Response.json({ error: "private" }, { status: 403 }),
  ]) {
    const f = fixture();
    await assert.rejects(
      f.run((i, r) => (i === 4 ? bad : r)),
      {
        message:
          "Analytics unavailable. Check the connection and current grant.",
      },
    );
  }
});

test("strict negotiation, empty acknowledgements, cancellation and suspension", async () => {
  for (const mode of ["version", "body", "abort", "pause"]) {
    const f = fixture();
    await assert.rejects(
      f.run((i, r) => {
        if (i === 1 && mode === "version")
          return Response.json({
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "other",
              serverInfo: { name: "test", version: "1" },
              capabilities: { tools: {} },
            },
          });
        if (i === 2 && mode === "body")
          return new Response("unexpected", { status: 202 });
        if (i === 3 && mode === "abort") f.ctrl.abort();
        if (i === 4 && mode === "pause") f.pause();
        return r;
      }),
      /Analytics unavailable/,
    );
    assert.equal(
      f.calls(),
      ["version", "body", "abort", "pause"].indexOf(mode) + 1,
    );
  }
});
