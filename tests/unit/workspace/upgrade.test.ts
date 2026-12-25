import { Runner } from "../../../server/runtime/runner.ts";
import { fileURLToPath } from "node:url";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { rollbackSchema, upgrade, updateStatus } from "../../../server/workspace/upgrade.ts";
import { acquireHost } from "../../../server/workspace/hostLock.ts";
import { Holds } from "../../../server/workspace/holds.ts";
import { Lab } from "../../../server/lab.ts";

test("an exclusive offline update survives interruptions, preserves holds and never consumes an old extension check", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cos-version-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "office.sqlite");
  const initial = new Lab(file);
  new Holds(initial.db);
  initial.db.exec(
    "CREATE TABLE extension_checks(id TEXT); INSERT INTO extension_checks VALUES('previous')",
  );
  initial.db.close();
  await assert.rejects(upgrade(file, true), /Pause all/);
  const db = new DatabaseSync(file);
  db.exec("INSERT INTO execution_holds(scope,held,changed) VALUES('*',1,123)");
  db.close();
  const unlock = acquireHost(file);
  try {
    await assert.rejects(upgrade(file, true), /already has a host/);
  } finally {
    unlock();
  }
  assert.equal((await upgrade(file)).applied, false);
  assert(!readdirSync(root).some((n) => n.startsWith("before-v1")));
  for (const phase of ["backup", "trial", "commit"]) {
    const child = spawnSync(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), "--input-type=module", "-"],
      {
        input:
          "import {upgrade} from " +
          JSON.stringify(import.meta.resolve("../../../server/workspace/upgrade.ts")) +
          ";await upgrade(" +
          JSON.stringify(file) +
          ",true,p=>{if(p===" +
          JSON.stringify(phase) +
          ")process.kill(process.pid,'SIGKILL')})",
        timeout: 10000,
      },
    );
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    assert.equal(updateStatus(file).version, 0);
    const old = new DatabaseSync(file);
    assert.equal(old.prepare("PRAGMA user_version").get()?.user_version, 0);
    assert.equal(
      old.prepare("SELECT held FROM execution_holds").get()?.held,
      1,
    );
    assert.equal(
      old.prepare("SELECT id FROM extension_checks").get()?.id,
      "previous",
    );
    assert(
      !old
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name='workspace_updates'",
        )
        .get(),
    );
    old.close();
  }
  const dirs = new Set(readdirSync(root));
  await assert.rejects(
    upgrade(file, true, (phase) => {
      if (phase === "commit") {
        const folder = readdirSync(root).find(
          (n) => n.startsWith("before-v1-") && !dirs.has(n),
        )!;
        appendFileSync(join(root, folder, "previous.sqlite"), "invalid");
      }
    }),
    /Backup changed/,
  );
  const report = await upgrade(file, true);
  assert(report.prior);
  const saved = new DatabaseSync(report.prior, { readOnly: true });
  assert.equal(saved.prepare("PRAGMA user_version").get()?.user_version, 0);
  assert.equal(
    saved.prepare("SELECT id FROM extension_checks").get()?.id,
    "previous",
  );
  const live = new Lab(file, false);
  assert.deepEqual(
    live.db.prepare("SELECT * FROM offices").all(),
    saved.prepare("SELECT * FROM offices").all(),
  );
  assert.equal(
    live.db.prepare("SELECT prior_hash FROM workspace_updates").get()
      ?.prior_hash,
    report.hash,
  );
  assert(!live.db.prepare("SELECT * FROM extension_checks").get());
  assert(new Holds(live.db).state("studio").held);
  saved.close();
  live.db.close();
  await assert.rejects(upgrade(file, true), /Already updated/);
});
test("decline foreign and future schemas without adding office tables", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cos-future-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "office.sqlite");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE foreign_data(x)");
  await assert.rejects(upgrade(path, true), /Unrecognized/);
  db.exec("PRAGMA user_version=8");
  assert.throws(() => new Lab(path, false), /newer/);
  await assert.rejects(upgrade(path, true), /Unsupported/);
  assert(
    !db.prepare("SELECT name FROM sqlite_schema WHERE name='offices'").get(),
  );
  db.close();
});

test("offline status finds the committed backup even if the updater died before printing its path", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cos-status-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".data"));
  const file = join(root, ".data", "office.sqlite");
  const inspect = () => {
    const before = readFileSync(file);
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        import.meta.resolve("tsx"),
        fileURLToPath(import.meta.resolve("../../../server/updateOffice.ts")),
        "--status",
      ],
      { cwd: root, timeout: 10000 },
    );
    assert.equal(result.status, 0, result.stderr.toString());
    assert.deepEqual(readFileSync(file), before);
    return result.stdout.toString();
  };
  const original = new Lab(file);
  new Runner(original).holds.change("*", true, 0);
  original.db.close();

  assert.deepEqual(updateStatus(file), {
    version: 0,
    paused: true,
    matches: [],
  });
  const release = acquireHost(file);
  try {
    assert.throws(() => updateStatus(file), /already has a host/);
  } finally {
    release();
  }
  const child = spawnSync(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), "--input-type=module", "-"],
    {
      input:
        "import {upgrade} from " +
        JSON.stringify(import.meta.resolve("../../../server/workspace/upgrade.ts")) +
        ";await upgrade(" +
        JSON.stringify(file) +
        ",true,p=>{if(p==='committed')process.kill(process.pid,'SIGKILL')})",
      timeout: 10000,
    },
  );
  assert.equal(child.signal, "SIGKILL", child.stderr.toString());
  const status = updateStatus(file);
  assert.match(
    inspect(),
    /Version 1.*committed[\s\S]*Matching backup paths[\s\S]*previous.sqlite/,
  );
  assert.equal(status.version, 1);
  assert.equal(status.paused, true);
  assert.equal(status.matches.length, 1);
  assert.match(status.hash!, /^[0-9a-f]{64}$/);
  appendFileSync(status.matches[0], "damage");
  assert.deepEqual(updateStatus(file).matches, []);
  assert.match(inspect(), /No matching backup/);
  const db = new Lab(file, false);
  new Holds(db.db).change("*", false, 1);
  db.db.close();
  assert.equal(updateStatus(file).paused, false);
  const reopened = new Lab(file, false);
  reopened.db.exec("DELETE FROM execution_holds WHERE revision=1");
  reopened.db.close();
  assert.throws(() => new Lab(file, false), /Incomplete/);
  assert.throws(() => updateStatus(file), /Incomplete/);
});
test("partial upgrade markers never cause silent initialization", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cos-marker-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "office.sqlite");
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA user_version=1");
    assert.throws(() => new Lab(file, false), /Incomplete/);
    db.exec(
      "PRAGMA user_version=0;CREATE TABLE workspace_updates(version INTEGER)",
    );
    assert.throws(() => new Lab(file, false), /Incomplete/);
    assert.equal(
      db.prepare("SELECT name FROM sqlite_schema WHERE name='offices'").get(),
      undefined,
    );
  } finally {
    db.close();
  }
});

for (const [name, migrate, version] of [
  ["upgrade", upgrade, 0],
  ["schema rollback", rollbackSchema, 1],
] as const) {
  for (const scenario of [
    { name: "open claim", state: "Accepted", claim: "open" },
    { name: "stale open claim", state: "Accepted", claim: "stale" },
    { name: "cancellation requested", state: "Accepted", claim: "requested" },
    { name: "legacy running work", state: "Running", claim: null },
    { name: "completed work", state: "Accepted", claim: "ended" },
  ]) {
    test(`${name} checks paused execution with ${scenario.name}`, async (t) => {
      const root = mkdtempSync(join(tmpdir(), "cos-drain-"));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const file = join(root, "office.sqlite");
      const lab = new Lab(file);
      new Runner(lab).holds.change("*", true, 0);
      lab.db.close();
      if (version === 1) await upgrade(file, true);

      const db = new DatabaseSync(file);
      try {
        const now = Date.now();
        const deadline = scenario.claim === "stale" || !scenario.claim
          ? 1
          : now + 60_000;
        db.prepare("INSERT INTO work(id,office,event,body) VALUES(?,?,?,?)").run(
          "job", "studio", "event",
          JSON.stringify({ id: "job", office: "studio", state: scenario.state, lease: "lease", deadline }),
        );
        if (scenario.claim) {
          db.prepare(
            `INSERT INTO worker_claims(
               office,job,lease,handle,binding,started,seen,requested,ended,outcome
             ) VALUES(?,?,?,?,?,?,?,?,?,?)`,
          ).run(
            "studio", "job", "lease", "handle", "binding",
            scenario.claim === "stale" ? 1 : now,
            scenario.claim === "stale" ? 1 : now,
            scenario.claim === "requested" ? now : null,
            scenario.claim === "ended" ? now : null,
            scenario.claim === "ended" ? "completed" : null,
          );
        }
      } finally {
        db.close();
      }

      const before = readFileSync(file);
      // The first status check creates the normal host-lock sidecar.
      const initial = updateStatus(file);
      assert.equal(initial.version, version);
      assert.equal(initial.paused, true);
      const entries = readdirSync(root).sort();
      if (scenario.claim === "ended") {
        assert.equal((await migrate(file)).applied, false);
        assert.deepEqual(readFileSync(file), before);
        assert.deepEqual(readdirSync(root).sort(), entries);
        assert.equal((await migrate(file, true)).applied, true);
        assert.equal(updateStatus(file).version, 1 - version);
        const updated = new DatabaseSync(file, { readOnly: true });
        try {
          assert.equal(updated.prepare("SELECT json_extract(body,'$.state') AS state FROM work").get()?.state, "Accepted");
          assert.equal(updated.prepare("SELECT outcome FROM worker_claims WHERE ended IS NOT NULL").get()?.outcome, "completed");
        } finally {
          updated.close();
        }
      } else {
        for (const commit of [false, true]) {
          await assert.rejects(migrate(file, commit, (phase) => {
            assert.fail(`Reached ${phase} before rejecting undrained work`);
          }), /worker|running/i);
          assert.deepEqual(readdirSync(root).sort(), entries);
          assert.deepEqual(readFileSync(file), before);
        }
        const status = updateStatus(file);
        assert.equal(status.version, version);
        assert.match(status.blocked ?? "", /worker|running/i);
        assert.equal(status.paused, true);
      }
    });
  }
}

test("an unfinished SQLite writer blocks maintenance before copying", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cos-busy-"));
  const file = join(root, "office.sqlite");
  const lab = new Lab(file);
  t.after(() => {
    lab.db.close();
    rmSync(root, {recursive: true, force: true});
  });
  new Runner(lab).holds.change("*", true, 0);
  lab.db.exec("BEGIN IMMEDIATE");
  try {
    await assert.rejects(upgrade(file, true), /workspace is busy/i);
    assert(!readdirSync(root).some(n => n.startsWith("before-v1")));
  } finally {
    lab.db.exec("ROLLBACK");
  }
  assert.equal(updateStatus(file).version, 0);
});
