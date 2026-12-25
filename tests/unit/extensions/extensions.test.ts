import test from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Runner } from "../../../server/runtime/runner";
import { ToolReads } from "../../../server/extensions/toolReads";
import { Lab } from "../../../server/lab.ts";
import { Staff } from "../../../server/team/staff.ts";
import {
  summary,
  catalog,
  Registry,
  readSkill,
  manifest,
} from "../../../server/extensions/extensions.ts";
const employee = "studio-researcher";
test("only declarative checklist extensions install, with exact company and staff grants", () => {
  const lab = new Lab(":memory:");
  const team = new Staff(lab.db);
  const registry = new Registry(lab.db, team);
  const spec = readSkill(
    "---\nname: local-review\ndescription: Verify evidence\n---\nCheck facts.",
  );
  assert.throws(() => manifest({ ...spec, command: "x" }));
  assert.throws(() => manifest({ ...spec, permission: "crm.summary" }));
  assert.throws(() => manifest({ ...catalog[1], title: "alternate" }));
  assert.throws(() =>
    registry.apply("cloud", { kind: "install", spec, employee }),
  );
  registry.apply("studio", { kind: "install", spec, employee });
  assert.equal(
    registry.check("studio", spec.id, employee).skill,
    "Check facts.",
  );
  team.apply("studio", { kind: "retire", employee });
  assert.throws(() => registry.check("studio", spec.id, employee));
});
test("CRM only returns aggregate counts with a valid grant before and after read", async () => {
  const lab = new Lab(":memory:");
  const registry = new Registry(lab.db, new Staff(lab.db));
  let calls = 0;
  const fixture = async () => {
    calls++;
    return {
      business: "Acme",
      leads: [
        { nextActionAt: "2020-01-01", email: "fixture@example.invalid" },
        { nextActionAt: null },
      ],
    };
  };
  await assert.rejects(summary(registry, "studio", employee, "Acme", fixture));
  assert.equal(calls, 0);
  const entry = registry.apply("studio", {
    kind: "install",
    spec: catalog[1],
    employee,
  }).installed[0];
  assert.deepEqual(
    await summary(registry, "studio", employee, "Acme", fixture),
    { records: 2, due: 1, missing: 1 },
  );
  await assert.rejects(summary(registry, "studio", employee, "Other", fixture));
  await assert.rejects(
    summary(registry, "studio", employee, "Acme", async () => {
      registry.apply("studio", {
        kind: "remove",
        id: entry.spec.id,
        hash: entry.hash,
      });
      return fixture();
    }),
  );
});
test("stdio MCP session honors live revocation without exposing CRM or send tools", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cos-data-"));
  mkdirSync(join(dir, ".data"));
  const lab = new Lab(join(dir, ".data", "office.sqlite"));
  const registry = new Registry(lab.db, new Staff(lab.db));
  const install = registry.apply("studio", {
    kind: "install",
    spec: catalog[0],
    employee,
  }).installed[0];
  const client = new Client({ name: "contract", version: "1.0.0" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          "--import",
          import.meta.resolve("tsx"),
          resolve("server/extensions/mcp.ts"),
          "studio",
          employee,
        ],
        cwd: dir,
        env: { PATH: process.env.PATH! },
      }),
    );
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ["read_checklist"],
    );
    const call = () =>
      client.callTool({
        name: "read_checklist",
        arguments: { id: catalog[0].id },
      });
    assert.deepEqual((await call()).content, [
      { type: "text", text: catalog[0].skill },
    ]);
    const holds = new Runner(lab).holds;
    const scope = holds.employee("studio", employee).scope;
    holds.change(scope, true, 0);
    assert.equal((await call()).isError, true);
    holds.change(scope, false, holds.current(scope).revision);
    assert.deepEqual((await call()).content, [
      { type: "text", text: catalog[0].skill },
    ]);
    const log = new ToolReads(lab.db, registry).recent("studio");
    assert.deepEqual(
      log.map((r) => r.state),
      ["Completed", "Stopped", "Completed"],
    );
    assert.equal(new Set(log.map((r) => r.operation)).size, 3);
    registry.apply("studio", {
      kind: "remove",
      id: install.spec.id,
      hash: install.hash,
    });
    assert.equal((await call()).isError, true);
  } finally {
    await client.close();
    lab.db.close();
    rmSync(dir, { recursive: true });
  }
});

test("configured MCP bridge rejects ungranted reads and property overrides before transport", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cos-bridge-"));
  mkdirSync(join(dir, ".data"));
  const lab = new Lab(join(dir, ".data", "office.sqlite"), false);
  const client = new Client({ name: "bridge", version: "1.0.0" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          "--import",
          import.meta.resolve("tsx"),
          resolve("server/extensions/mcp.ts"),
          "studio",
          employee,
        ],
        cwd: dir,
        env: {
          PATH: process.env.PATH!,
          COMPANYOS_STUDIO_ANALYTICS_ID: "traffic-report",
          COMPANYOS_STUDIO_ANALYTICS_EMPLOYEE: employee,
          COMPANYOS_STUDIO_ANALYTICS_ENDPOINT: "https://example.invalid/mcp",
          COMPANYOS_STUDIO_ANALYTICS_TOKEN: "fixture",
        },
      }),
    );
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ["read_checklist", "analytics_summary"],
    );
    assert.equal(lab.db.prepare("SELECT count(*) n FROM offices").get()?.n, 0);
    for (const args of [{}, { property: "123" }]) {
      const result = await client.callTool({
        name: "analytics_summary",
        arguments: args,
      });
      assert.equal(result.isError, true);
      assert.doesNotMatch(JSON.stringify(result), /fixture|example.invalid/);
    }
  } finally {
    await client.close();
    lab.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("closing the stdio client during an injected CRM read discards the late response", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cos-disconnect-"));
  mkdirSync(join(dir, ".data"));
  const lab = new Lab(join(dir, ".data", "office.sqlite"));
  const registry = new Registry(lab.db, new Staff(lab.db)),
    reads = new ToolReads(lab.db, registry);
  registry.apply("studio", { kind: "install", employee, spec: catalog[1] });
  const client = new Client({ name: "disconnect", version: "1.0.0" });
  try {
    const code = `process.argv.splice(1,0,"mcp-host");
 globalThis.fetch=async(_url,opts)=>new Promise((resolve)=>{
 const late=()=>resolve(Response.json({business:"Example",leads:[]}));
 const timeout=setTimeout(late,6000);
 opts.signal.addEventListener("abort",()=>{clearTimeout(timeout);late()},{once:true});
 });
 await import(${JSON.stringify(import.meta.resolve("../../../server/extensions/mcp.ts"))})`;
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          "--import",
          import.meta.resolve("tsx"),
          "--input-type=module",
          "-e",
          code,
          "studio",
          employee,
        ],
        cwd: dir,
        env: {
          PATH: process.env.PATH!,
          COMPANYOS_STUDIO_CRM_KEY: "x".repeat(43),
          COMPANYOS_STUDIO_CRM_NAME: "Example",
          COMPANYOS_CRM_ORIGIN: "https://example.invalid",
        },
      }),
    );
    const pending = client
      .callTool({ name: "pipeline_summary", arguments: {} })
      .then(
        (x) => x.isError,
        () => true,
      );
    for (let i = 0; i < 100 && !reads.recent("studio").length; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(reads.recent("studio")[0].state, "Reading");
    await client.close();
    assert(await pending);
    assert.equal(reads.recent("studio")[0].state, "Stopped");
  } finally {
    await client.close();
    lab.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extension removal history is transactional, scoped and survives saved copy deletion", () => {
  const lab = new Lab(":memory:"),
    team = new Staff(lab.db),
    r = new Registry(lab.db, team);
  const spec = readSkill(
    "---\nname: local-review\ndescription: Verify evidence\n---\nCheck facts.",
  );
  const install = () =>
    r.apply("studio", { kind: "install", spec, employee }).installed[0];
  const remove = (hash: string, archive: string | null) =>
    r.apply("studio", {
      kind: "remove",
      id: spec.id,
      hash,
      retain: true,
      archive,
    });
  const a = install();
  lab.db.exec(
    "CREATE TRIGGER interrupted BEFORE INSERT ON extension_history BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  assert.throws(() => remove(a.hash, null), /interrupted/);
  assert.equal(r.list("studio").installed[0].hash, a.hash);
  lab.db.exec("DROP TRIGGER interrupted");
  const first = remove(a.hash, null).archived[0];
  const b = install();
  assert.throws(() => remove(b.hash, null), /Saved copy changed/);
  assert.equal(r.recent("studio").length, 1);
  const last = remove(b.hash, first.receipt).archived[0];
  assert.throws(() =>
    r.apply("studio", { kind: "purge", id: spec.id, receipt: first.receipt }),
  );
  r.apply("studio", { kind: "purge", id: spec.id, receipt: last.receipt });
  const reopened = new Registry(lab.db, team);
  assert.deepEqual(reopened.recent("cloud"), []);
  const rows = reopened.recent("studio");
  assert.deepEqual(
    rows.map((x) => x.action),
    ["Saved copy deleted", "Grant removed", "Grant removed"],
  );
  assert.equal(rows[1].copy, "Saved copy replaced");
  assert.equal(rows[1].assignments, 1);
  assert.doesNotMatch(JSON.stringify(rows), /Check facts|studio-researcher/);
  assert.equal(reopened.list("studio").archived.length, 0);
});
