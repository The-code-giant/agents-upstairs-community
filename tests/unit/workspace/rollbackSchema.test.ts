import { offices } from "../../../src/contracts.ts";
import { InstalledChecks } from "../../../server/extensions/installedChecks.ts";
import { serve } from "../../../server/http.ts";
import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  readdirSync,
  appendFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Registry, catalog } from "../../../server/extensions/extensions.ts";
import { upgrade, rollbackSchema, updateStatus } from "../../../server/workspace/upgrade.ts";
import { acquireHost } from "../../../server/workspace/hostLock.ts";
import { journalKey, legacyJournal } from "../../../server/workspace/recoveryQueue.ts";

async function setup(t: import("node:test").TestContext) {
  const root = mkdtempSync(join(tmpdir(), "cos-rollback-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, ".data");
  mkdirSync(dir);
  const path = join(dir, "office.sqlite");
  const lab = new Lab(path, false);
  lab.create("studio", offices.studio);
  const r = new Runner(lab);
  const app = new Registry(lab.db, r.team).apply("studio", {
    kind: "install",
    spec: catalog[0],
    employee: "studio-researcher",
  }).installed[0];
  r.holds.change("*", true, 0);
  lab.db.close();
  const original = await upgrade(path, true);
  const current = new Lab(path, false);
  const host = new Runner(current);
  const registry = new Registry(current.db, host.team);
  const checks = new InstalledChecks(current.db, registry, host);
  await checks.retest(
    "studio",
    checks.list("studio", registry.list("studio").installed)[0],
    () => {},
  );
  registry.apply("studio", {
    kind: "suspend",
    id: app.spec.id,
    hash: app.hash,
  });
  host.team.apply("studio", {
    kind: "ownerHire",
    name: "After upgrade",
    role: "Researcher",
  });
  current.db.exec("INSERT INTO prior_usage VALUES(123,77)");
  current.db.close();
  function cli(flag: string) {
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        import.meta.resolve("tsx"),
        fileURLToPath(import.meta.resolve("../../../server/updateOffice.ts")),
        flag,
      ],
      { cwd: root, timeout: 10000 },
    );
    assert.equal(child.status, 0, child.stderr.toString());
    return child.stdout.toString();
  }
  function verify(version: number) {
    const status = updateStatus(path);
    assert.equal(status.version, version);
    assert(status.paused);
    const read = new Lab(path, false);
    try {
      const runner = new Runner(read);
      assert(
        runner.team
          .get("studio")
          .employees.some((e) => e.name === "After upgrade"),
      );
      assert.throws(() =>
        new Registry(read.db, runner.team).check(
          "studio",
          app.spec.id,
          "studio-researcher",
        ),
      );
      assert.equal(
        read.db.prepare("SELECT tokens FROM prior_usage").get()?.tokens,
        77,
      );
      assert.equal(
        read.db.prepare("SELECT COUNT(*) n FROM extension_checks").get()?.n,
        version,
      );
      assert.equal(
        read.db.prepare("SELECT COUNT(*) n FROM reservations").get()?.n,
        0,
      );
    } finally {
      read.db.close();
    }
    return status;
  }
  return { dir, path, cli, verify, original };
}
test("offline v1 reversal survives abrupt exits with current access, newer hires, budget and hold", async (t) => {
  const { dir, path, cli, verify, original } = await setup(t);
  assert.match(cli("--preview-rollback"), /No changes committed/);
  assert(!readdirSync(dir).some((n) => n.startsWith("before-rollback-")));
  verify(1);
  for (const phase of ["backup", "trial", "commit", "committed"]) {
    const child = spawnSync(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), "--input-type=module", "-"],
      {
        input: `import {rollbackSchema} from ${JSON.stringify(import.meta.resolve("../../../server/workspace/upgrade.ts"))};
 await rollbackSchema(${JSON.stringify(path)},true,p=>{if(p===${JSON.stringify(phase)})process.kill(process.pid,"SIGKILL")})`,
        timeout: 10000,
      },
    );
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    verify(phase === "committed" ? 0 : 1);
  }
  const status = updateStatus(path);
  assert(status.matches.length > 0);
  assert.match(
    cli("--status"),
    /Schema rollback committed[\s\S]*before-rollback-/,
  );
  const db = new DatabaseSync(path);
  assert.equal(
    db.prepare("SELECT prior_hash FROM workspace_rollbacks").get()?.prior_hash,
    original.hash,
  );
  db.close();
  await assert.rejects(rollbackSchema(path, true), /committed v1/);
  await upgrade(path, true);
  assert.match(cli("--rollback-paused-v1"), /rollback committed/);
  const again = new DatabaseSync(path);
  assert.equal(
    again.prepare("SELECT count(*) n FROM workspace_rollbacks").get()?.n,
    2,
  );
  again.close();
});
test("rollback refuses live host, replaced snapshot, lost pause and unknown dependencies", async (t) => {
  const { path, dir, verify } = await setup(t);
  const release = acquireHost(path);
  try {
    await assert.rejects(rollbackSchema(path, true), /already has a host/);
  } finally {
    release();
  }
  await assert.rejects(
    rollbackSchema(path, true, (phase) => {
      if (phase === "commit")
        appendFileSync(
          join(
            dir,
            readdirSync(dir).find((n) => n.startsWith("before-rollback-"))!,
            "previous.sqlite",
          ),
          "changed",
        );
    }),
    /Backup changed/,
  );
  verify(1);
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE UNIQUE INDEX old_test ON extension_checks(id); CREATE TABLE secondary(proof TEXT REFERENCES extension_checks(id) ON DELETE CASCADE); INSERT INTO secondary SELECT id FROM extension_checks",
  );
  await assert.rejects(rollbackSchema(path, true), /dependency/);
  assert.equal(
    db.prepare("SELECT proof FROM secondary").get()?.proof,
    catalog[0].id,
  );
  db.exec(
    "DROP TABLE secondary; DROP INDEX old_test; CREATE VIEW unexpected AS SELECT * FROM workspace_updates",
  );
  await assert.rejects(rollbackSchema(path, true), /dependency/);
  db.exec(
    "DROP VIEW unexpected;INSERT INTO execution_holds(scope,held,changed) VALUES('*',0,234)",
  );
  await assert.rejects(rollbackSchema(path, true), /Pause all/);
  db.exec(
    "INSERT INTO execution_holds(scope,held,changed) VALUES('*',1,345);ALTER TABLE workspace_updates ADD COLUMN extra TEXT",
  );
  db.close();
  await assert.rejects(rollbackSchema(path, true), /dependency/);
  verify(1);
});
test("current service reopens a reversed workspace with access still suspended and no inference", async (t) => {
  const { path, verify } = await setup(t);
  await rollbackSchema(path, true);
  verify(0);
  const lab = new Lab(path, false);
  let calls = 0;
  const service = serve(
    lab,
    "fixture",
    "dist",
    undefined,
    undefined,
    undefined,
    async () => {
      calls++;
      throw Error("Unexpected inference");
    },
    undefined,
    true,
  );
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  try {
    const addr = service.address();
    assert(addr && typeof addr === "object");
    const result = await fetch(
      "http://127.0.0.1:" + addr.port + "/api/studio/desk",
      { headers: { authorization: "Bearer fixture" } },
    );
    assert.equal(result.status, 200);
    const desk = await result.json();
    assert(desk.schedulerPaused);
    assert(
      desk.people.some(
        (person: { name: string }) => person.name === "After upgrade",
      ),
    );
    assert.equal(calls, 0);
  } finally {
    await service.drain();
    lab.db.close();
  }
  verify(0);
});

test("overlapping journal restrictions survive upgrade and rollback with private CLI status counts", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cos-journal-holds-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, ".data");
  mkdirSync(dir);
  const path = join(dir, "office.sqlite");

  const statusCli = () => {
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        import.meta.resolve("tsx"),
        fileURLToPath(import.meta.resolve("../../../server/updateOffice.ts")),
        "--status",
      ],
      { cwd: root, timeout: 10000 },
    );
    assert.equal(child.status, 0, child.stderr.toString());
    return child.stdout.toString();
  };

  type DeferredRow = {
    scope: string;
    office: string;
    kind: string;
    item: string;
  };
  const sortDeferred = (rows: DeferredRow[]) =>
    [...rows].sort((a, b) => {
      const ka = `${a.scope}\0${a.office}\0${a.kind}\0${a.item}`;
      const kb = `${b.scope}\0${b.office}\0${b.kind}\0${b.item}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  const readDeferred = (): DeferredRow[] => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return sortDeferred(
        db
          .prepare("SELECT scope, office, kind, item FROM recovery_deferred")
          .all()
          .map((row) => ({
            scope: String(row.scope),
            office: String(row.office),
            kind: String(row.kind),
            item: String(row.item),
          })),
      );
    } finally {
      db.close();
    }
  };

  const lab = new Lab(path, false);
  lab.create("studio", offices.studio);
  new Runner(lab).holds.change("*", true, 0);
  lab.db
    .prepare(
      "INSERT INTO recovery_deferred(scope,office,kind,item) VALUES(?,?,?,?)",
    )
    .run("*", "studio", "project", "non-journal-project-item");
  lab.db.close();

  const zeroStatus = updateStatus(path);
  assert.equal(zeroStatus.version, 0);
  assert.equal(zeroStatus.paused, true);
  assert.equal("journalHolds" in zeroStatus, false);
  const zeroOut = statusCli();
  assert.doesNotMatch(zeroOut, /journal/i);
  assert.equal(zeroOut.includes("non-journal-project-item"), false);

  const pluginId = "private-journal-plugin";
  const projectId = "secret-project-4242";
  const generation = "gen-secret-9999";
  const secretCompany = "acme-private-co";
  const sharedKey = journalKey("studio", pluginId, generation, projectId, 2);
  const studioLegacy = legacyJournal("studio");
  const companyOnlyKey = journalKey(
    secretCompany,
    pluginId,
    generation,
    "secret-project-7777",
    3,
  );
  const journalRows: DeferredRow[] = [
    { scope: "*", office: "studio", kind: "journal", item: sharedKey },
    { scope: "*", office: "studio", kind: "journal", item: studioLegacy },
    { scope: "studio", office: "studio", kind: "journal", item: sharedKey },
    { scope: "studio", office: "studio", kind: "journal", item: studioLegacy },
    {
      scope: secretCompany,
      office: secretCompany,
      kind: "journal",
      item: companyOnlyKey,
    },
  ];
  const expectedRows = sortDeferred([
    ...journalRows,
    {
      scope: "*",
      office: "studio",
      kind: "project",
      item: "non-journal-project-item",
    },
  ]);

  const seed = new DatabaseSync(path);
  try {
    const insert = seed.prepare(
      "INSERT INTO recovery_deferred(scope,office,kind,item) VALUES(?,?,?,?)",
    );
    for (const row of journalRows)
      insert.run(row.scope, row.office, row.kind, row.item);
  } finally {
    seed.close();
  }

  const assertPrivateStatusOutput = (
    output: string,
    expected: { global: number; company: number },
  ) => {
    assert.match(
      output,
      new RegExp(
        `Deferred journal restrictions: ${expected.global} global, ${expected.company} company\\.[\\s\\S]*separately[\\s\\S]*Run controls[\\s\\S]*paused`,
        "i",
      ),
    );
    for (const privateValue of [
      "studio",
      secretCompany,
      pluginId,
      projectId,
      generation,
      sharedKey,
      studioLegacy,
      companyOnlyKey,
      "non-journal-project-item",
    ]) {
      assert.equal(
        output.includes(privateValue),
        false,
        `CLI status output leaked ${privateValue}`,
      );
    }
  };

  for (const [version, migrate] of [[0, upgrade], [1, rollbackSchema]] as const) {
    const current = updateStatus(path);
    assert.equal(current.version, version);
    assert.equal(current.paused, true);
    assert.equal(current.blocked, undefined);
    assert.deepEqual(current.journalHolds, { global: 2, company: 3 });
    assertPrivateStatusOutput(statusCli(), { global: 2, company: 3 });

    const db = new DatabaseSync(path);
    try {
      db.prepare(
        `INSERT INTO worker_claims(office,job,lease,handle,binding,started,seen)
         VALUES('studio',?,'lease',?,'binding',1,1)`,
      ).run("job-" + version, "handle-" + version);
    } finally {
      db.close();
    }
    await assert.rejects(migrate(path, true), /worker|running/i);
    const blocked = statusCli();
    assert.match(blocked, /Maintenance blocked\./);
    assertPrivateStatusOutput(blocked, { global: 2, company: 3 });

    const settle = new DatabaseSync(path);
    try {
      settle.exec("UPDATE worker_claims SET ended=2, outcome='completed' WHERE ended IS NULL");
    } finally {
      settle.close();
    }
    assert.equal((await migrate(path, true)).applied, true);
    assert.deepEqual(readDeferred(), expectedRows);
  }
  const reversed = statusCli();
  assert.match(reversed, /Schema rollback committed/);
  assertPrivateStatusOutput(reversed, { global: 2, company: 3 });

  // Clearing global scope leaves company-only counts; clearing all journal rows omits journalHolds.
  const clearGlobal = new DatabaseSync(path);
  try {
    clearGlobal.exec(
      "DELETE FROM recovery_deferred WHERE scope='*' AND kind='journal'",
    );
  } finally {
    clearGlobal.close();
  }
  const companyOnlyStatus = updateStatus(path);
  assert.deepEqual(companyOnlyStatus.journalHolds, { global: 0, company: 3 });
  assertPrivateStatusOutput(statusCli(), { global: 0, company: 3 });

  const clearAllJournal = new DatabaseSync(path);
  try {
    clearAllJournal.exec(
      "DELETE FROM recovery_deferred WHERE kind='journal'",
    );
  } finally {
    clearAllJournal.close();
  }
  const clearedStatus = updateStatus(path);
  assert.equal("journalHolds" in clearedStatus, false);
  assert.doesNotMatch(statusCli(), /journal/i);
  assert.deepEqual(readDeferred(), [
    {
      scope: "*",
      office: "studio",
      kind: "project",
      item: "non-journal-project-item",
    },
  ]);
});

test("updateStatus, CLI status, upgrade and rollback tolerate an absent recovery_deferred table", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cos-no-deferred-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, ".data");
  mkdirSync(dir);
  const path = join(dir, "office.sqlite");

  const lab = new Lab(path, false);
  lab.create("studio", offices.studio);
  new Runner(lab).holds.change("*", true, 0);
  lab.db.exec("DROP TABLE recovery_deferred");
  lab.db.close();

  const statusCli = () => {
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        import.meta.resolve("tsx"),
        fileURLToPath(import.meta.resolve("../../../server/updateOffice.ts")),
        "--status",
      ],
      { cwd: root, timeout: 10000 },
    );
    assert.equal(child.status, 0, child.stderr.toString());
    return child.stdout.toString();
  };

  const v0 = updateStatus(path);
  assert.equal(v0.version, 0);
  assert.equal(v0.paused, true);
  assert.equal("journalHolds" in v0, false);
  assert.doesNotMatch(statusCli(), /journal/i);

  assert.equal((await upgrade(path, true)).applied, true);
  const v1 = updateStatus(path);
  assert.equal(v1.version, 1);
  assert.equal("journalHolds" in v1, false);
  assert.doesNotMatch(statusCli(), /journal/i);

  assert.equal((await rollbackSchema(path, true)).applied, true);
  const reversed = updateStatus(path);
  assert.equal(reversed.version, 0);
  assert.equal("journalHolds" in reversed, false);
  assert.doesNotMatch(statusCli(), /journal/i);
});

test("an incomplete recovery ledger stops status and maintenance", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cos-invalid-deferred-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "office.sqlite");
  const lab = new Lab(path, false);
  new Runner(lab).holds.change("*", true, 0);
  lab.db.exec("ALTER TABLE recovery_deferred RENAME COLUMN item TO missing");
  lab.db.close();
  assert.throws(() => updateStatus(path), /Cannot verify journal/);
  await assert.rejects(upgrade(path, true), /Cannot verify journal/);
});
