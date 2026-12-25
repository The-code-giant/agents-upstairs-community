import { ReferenceIndex } from "../server/knowledge/referenceIndex.ts";
import { OfficeService } from "../server/operations/officeService.ts";
import { Conversations } from "../server/conversation/conversations.ts";
import { Vault } from "../server/workspace/vault.ts";
import { chart, organize } from "../server/team/organization.ts";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { Memory, notes } from "../server/knowledge/memory.ts";
import { Lab } from "../server/lab.ts";
import { Runner } from "../server/runtime/runner.ts";
const docker = (...args: string[]) =>
  execFileSync("docker", args, {
    encoding: "utf-8",
    env: { ...process.env, POSTGRES_PASSWORD: password },
  }).trim();
const password = randomBytes(26).toString("hex");
const id = docker(
  "run",
  "--pull=never",
  "--rm",
  "-d",
  "-p",
  "127.0.0.1::5432",
  "-e",
  "POSTGRES_PASSWORD",
  "--tmpfs",
  "/var/lib/postgresql/data",
  "pgvector/pgvector:pg16",
);
let admin: Pool | undefined, user: Pool | undefined;
try {
  const port = Number(docker("port", id, "5432/tcp").split(":").at(-1));
  if (!port) throw Error("Missing port");
  const cfg = {
    user: "postgres",
    database: "postgres",
    password,
    port,
    host: "127.0.0.1",
    connectionTimeoutMillis: 2000,
    max: 1,
  };
  admin = new Pool(cfg);
  for (let i = 0; i < 50; i++) {
    try {
      await admin.query("SELECT 1");
      break;
    } catch {
      await delay(250);
    }
  }
  const sql = readFileSync("server/knowledge/memory.sql", "utf-8");
  await admin.query(sql);
  await admin.query(sql);
  await admin.query(
    "CREATE ROLE test_reader LOGIN PASSWORD '" +
      password +
      "' IN ROLE companyos_memory",
  );
  user = new Pool({ ...cfg, user: "test_reader" });
  for (const query of [
    "SET ROLE postgres",
    "DELETE FROM companyos.notes",
    "UPDATE companyos.notes SET content='changed'",
  ])
    await assert.rejects(user.query(query), { code: "42501" });
  const mem = new Memory(user);
  await assert.rejects(
    new Memory(admin).recall("studio", "contact"),
    /restricted/,
  );
  const lab = new Lab(":memory:");
  const runner = new Runner(lab);
  runner.local("studio", "studio-researcher");
  assert.equal(notes(lab, "studio").length, 1);
  runner.review("studio", runner.list("studio").jobs[0].event, true);
  const items = notes(lab, "studio");
  assert.equal(items.length, 2);
  assert.equal(await mem.sync("studio", items), 2);
  assert.equal(await mem.sync("studio", items), 0);
  await assert.rejects(
    mem.sync("studio", [{ ...items[0], content: "corruption" }]),
    /Conflicting/,
  );
  assert.equal((await mem.recall("studio", "budget")).length, 1);
  assert.equal((await mem.recall("cloud", "budget")).length, 0);
  assert.equal(
    (await user.query("SELECT * FROM companyos.notes")).rows.length,
    0,
  );
  await assert.rejects(
    user.query(
      "INSERT INTO companyos.notes(office,source,revision,content,observed_at,kind) VALUES ('studio','x',1,'a',now(),'result')",
    ),
    /row-level/,
  );
  await mem.sync("studio", [
    { ...items[0], revision: 2, content: "Superseding decision" },
  ]);
  assert.equal((await mem.recall("studio", "contact")).length, 0);
  const v = { encoder: "fixture-v1", values: Array(384).fill(1) };
  assert.equal(await mem.index("studio", items[1], v), 1);
  assert.equal((await mem.recall("studio", "nonexistent", v)).length, 1);
  assert.equal((await mem.recall("cloud", "nonexistent", v)).length, 0);
  assert.equal(
    (await mem.recall("studio", "nonexistent", { ...v, encoder: "wrong" }))
      .length,
    0,
  );
  const office = new OfficeService(new Conversations(runner));
  const index = new ReferenceIndex(user, office.notes);
  const vault = new Vault(lab);
  const reader = { employee: "studio-researcher" };
  const manager = { employee: "studio-manager" };
  const [seat] = chart(office.c, "studio");
  organize(office.c, "studio", [{ ...seat, department: "Creative" }], true);
  office.notes.edit("studio", {
    scope: "department",
    target: "Creative",
    text: "jasmine layout",
  });
  office.notes.edit("studio", {
    scope: "owner",
    target: "owner",
    text: "private jasmine",
  });
  const [entry] = vault.handle("studio", {
    kind: "save",
    draft: { source: "handbook", text: "jasmine garden" },
  });
  assert.deepEqual(await index.reconcile("studio"), { changes: 2, removed: 0 });
  assert.deepEqual(await index.reconcile("studio"), { changes: 0, removed: 0 });
  assert.equal(
    (await user.query("SELECT * FROM companyos.reference_index")).rowCount,
    0,
  );
  await user.query("BEGIN");
  await user.query("SELECT set_config('companyos.office','cloud',true)");
  assert.equal(
    (
      await user.query(
        "DELETE FROM companyos.reference_index WHERE office='studio'",
      )
    ).rowCount,
    0,
  );
  await user.query("ROLLBACK");
  const first = await index.search("studio", reader, "jasmine");
  assert.equal(first.length, 2);
  assert.notEqual(
    first.find((n) => n.scope === "department")?.target,
    "Creative",
  );
  assert.equal((await index.search("studio", manager, "jasmine")).length, 1);
  assert.deepEqual(
    await index.search("studio", { employee: "cloud-manager" }, "jasmine"),
    [],
  );
  let calls = 0;
  const encode = async () => {
    calls++;
    return v.values;
  };
  assert.equal(await index.embed("studio", entry.id, v.encoder, encode), true);
  assert.equal(await index.embed("studio", entry.id, v.encoder, encode), false);
  assert.equal(calls, 1);
  assert.equal(
    (await index.search("studio", reader, "nothing", v))[0].source,
    "handbook",
  );
  assert.equal(await index.embed("studio", entry.id, "new", encode), true);
  assert.deepEqual(await index.search("studio", reader, "nothing", v), []);
  const inFlight = index.search("studio", reader, "jasmine");
  organize(office.c, "studio", [{ ...seat, department: "Delivery" }], true);
  vault.handle("studio", { kind: "forget", id: entry.id });
  assert.deepEqual(await inFlight, []);
  assert.deepEqual(await index.search("studio", reader, "jasmine"), []);
  assert.deepEqual(await index.reconcile("studio"), { changes: 0, removed: 2 });
  const [timed] = vault.handle("studio", {
    kind: "save",
    draft: { source: "Memo", text: "jasmine flowers" },
  });
  await index.reconcile("studio");
  await admin.query(
    "UPDATE companyos.reference_index SET expires=1 WHERE id=$1",
    [timed.id],
  );
  assert.deepEqual(await index.search("studio", reader, "jasmine"), []);
  console.log(
    "Reference checks passed · scoped projection, cache reuse, removal and expiry",
  );
  console.log(
    "PostgreSQL + pgvector passed · scoped reads/writes, conflicts, revisions, accepted-only ingestion, vector isolation",
  );
} finally {
  await user?.end();
  await admin?.end();
  docker("stop", "-t", "1", id);
}
