import { desktopFiles } from "../server/previewAssets.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import {
  createPackageFromStreams,
  extractFile,
  listPackage,
} from "@electron/asar";
import electron from "electron";
import { offices } from "../src/contracts.ts";
import { Lab } from "../server/lab.ts";
import { Runner } from "../server/runtime/runner.ts";
import { ReceiptHooks } from "../server/extensions/receiptHooks.ts";
import { journalKey } from "../server/workspace/recoveryQueue.ts";
import { updateStatus } from "../server/workspace/upgrade.ts";

const archive = resolve(".data", "desktop-smoke-" + randomUUID() + ".asar");
const profile = archive + ".profile";
const files = new Map();
const { name, version } = JSON.parse(readFileSync("package.json", "utf8"));
files.set(
  "package.json",
  Buffer.from(JSON.stringify({ name, version, main: "desktop.cjs" })),
);
for (const [name, bytes] of desktopFiles()) files.set("dist/" + name, bytes);
for (const path of ["desktop.cjs", "preload.cjs", "desktop-service.cjs"]) {
  assert(lstatSync(path).isFile(), path);
  files.set(path, readFileSync(path));
}
const entries = ["dist", "dist/assets"].map((path) => ({
  type: "directory",
  path,
  unpacked: false,
}));
for (const [path, bytes] of files)
  entries.push({
    path,
    type: "file",
    unpacked: false,
    stat: { size: bytes.length, mode: 0o644 },
    streamGenerator: () => Readable.from([bytes]),
  });

function timeoutGuard(timeout, options = {}) {
  return { ...options, timeout, killSignal: "SIGKILL" };
}

function verifyTimeoutGuard() {
  const hung = spawnSync(
    process.execPath,
    ["-e", "process.on('SIGTERM', () => {}); setTimeout(() => {}, 5000);"],
    timeoutGuard(500, { encoding: "utf8" }),
  );
  assert.equal(hung.error?.code, "ETIMEDOUT");
  assert.equal(hung.signal, "SIGKILL");
  assert.equal(hung.status, null);
}

function runKilledUpgrade(file, phase) {
  const child = spawnSync(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), "--input-type=module", "-"],
    timeoutGuard(15000, {
      input:
        "import {upgrade} from " +
        JSON.stringify(import.meta.resolve("../server/workspace/upgrade.ts")) +
        ";await upgrade(" +
        JSON.stringify(file) +
        ",true,p=>{if(p===" +
        JSON.stringify(phase) +
        ")process.kill(process.pid,'SIGKILL')})",
    }),
  );
  assert.equal(
    child.error,
    undefined,
    `${child.error?.message ?? ""} ${child.stderr?.toString() ?? ""}`.trim(),
  );
  assert.equal(child.signal, "SIGKILL", child.stderr?.toString() ?? "");
}

function runElectronRecoveryDrill() {
  const output = execFileSync(
    electron,
    [archive, "--smoke", "--recovery-drill"],
    timeoutGuard(65000, { encoding: "utf8" }),
  );
  console.log(output);
  for (const expected of [
    "Recovery drill durable pause verified before serve",
    "Testing archived desktop recovery drill",
    "Desktop recovery drill checks passed. Closing to drain.",
    "Desktop drained and checkpointed",
  ])
    assert(output.includes(expected), expected);
}

verifyTimeoutGuard();

try {
  await createPackageFromStreams(archive, entries);
  assert.deepEqual(
    listPackage(archive).sort(),
    entries.map((e) => "/" + e.path).sort(),
  );
  for (const [path, bytes] of files)
    assert(extractFile(archive, path).equals(bytes), path);
  console.log(files.size, "archive files matched");

  // Guard checks: refuse --recovery-drill outside archived smoke or with custom path before touching data.
  for (const [label, args, checkProfile] of [
    ["without --smoke", [archive, "--recovery-drill"], true],
    [
      "with custom path argument",
      [archive, "--smoke", "--recovery-drill=" + join(profile, "other.sqlite")],
      true,
    ],
    [
      "outside asar archive",
      [resolve("desktop.cjs"), "--smoke", "--recovery-drill"],
      false,
    ],
  ]) {
    const refused = spawnSync(
      electron,
      args,
      timeoutGuard(20000, { encoding: "utf8" }),
    );
    assert.equal(refused.error, undefined, `Error launching refusal (${label})`);
    assert.equal(refused.signal, null, `Unexpected signal on refusal (${label})`);
    assert.equal(
      refused.status,
      1,
      `Expected exit 1 for --recovery-drill refusal (${label})`,
    );
    if (checkProfile)
      assert(
        !existsSync(profile),
        `Refused --recovery-drill (${label}) must not create profile`,
      );
  }

  // Ordinary archive smoke (in-memory Lab).
  const result = execFileSync(
    electron,
    [archive, "--smoke"],
    timeoutGuard(65000, { encoding: "utf8" }),
  );
  console.log(result);
  for (const expected of [
    "Testing archived desktop UI",
    "Lock, sleep and manual resume passed",
    "Manual resume combined missed duties once without AI",
    "Expired subscription decision rejected after resume",
    "Pause dialog defaults, duplicate and stale choices passed",
    "Desktop notebook reload and saved separator passed",
    "Desktop drained and checkpointed",
  ])
    assert(result.includes(expected), expected);

  // Fresh isolated archive.profile for the file-backed recovery drill fixture.
  rmSync(profile, { recursive: true, force: true });
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const file = join(profile, "office.sqlite");

  const projectId = randomUUID();
  let pluginId;
  let pluginGeneration;
  let expectedKey;

  const lab = new Lab(file, false);
  try {
    lab.create("studio", offices.studio);
    const runner = new Runner(lab);
    lab.db.exec(
      "CREATE TABLE IF NOT EXISTS projects(office TEXT,id TEXT,revision INTEGER,body TEXT,PRIMARY KEY(office,id));" +
        "CREATE TABLE IF NOT EXISTS duty_control(id INTEGER PRIMARY KEY CHECK(id=1), paused INTEGER NOT NULL CHECK(paused IN (0,1)));" +
        "INSERT OR REPLACE INTO duty_control VALUES(1,1);",
    );
    const hooks = new ReceiptHooks(
      lab.db,
      (office) => runner.holds.state(office).held,
      runner.holds.recovery,
    );
    const preview = hooks.preview("starter");
    hooks.act("studio", {
      op: "install",
      file: "starter",
      publisher: preview.publisher,
      digest: preview.digest,
    });
    const installed = hooks.list("studio").items[0];
    hooks.act("studio", { op: "enable", generation: installed.generation });
    const enabled = hooks.list("studio").items[0];
    pluginId = enabled.id;
    pluginGeneration = enabled.generation;

    lab.db
      .prepare("INSERT INTO projects VALUES(?,?,1,?)")
      .run("studio", projectId, JSON.stringify({ state: "Ready" }));
    lab.db
      .prepare("UPDATE projects SET body=?,revision=2 WHERE office=? AND id=?")
      .run(
        JSON.stringify({
          state: "Complete",
          approval: { at: 122, scope: "internal", revision: 1 },
        }),
        "studio",
        projectId,
      );
    expectedKey = journalKey("studio", pluginId, pluginGeneration, projectId, 2);

    for (const scope of ["studio", "*"]) {
      runner.holds.change(
        scope,
        true,
        runner.holds.current(scope).revision,
        "emergency",
      );
      runner.holds.change(
        scope,
        true,
        runner.holds.current(scope).revision,
        "review",
      );
      const { held, revision } = runner.holds.current(scope);
      runner.holds.change(scope, held, revision, "check");
      const view = runner.holds.recovery.view(scope, revision, held);
      assert(view?.receipt);
      const journalEntries = view.items.filter((row) => row.kind === "journal");
      assert.equal(journalEntries.length, 1);
      assert.equal(journalEntries[0].key, expectedKey);
      runner.holds.change(scope, false, revision, "release", view.receipt.token, []);
    }
    runner.holds.change("*", true, runner.holds.current("*").revision);
  } finally {
    lab.db.close();
  }

  function verifyDrillState(expectedVersion) {
    const status = updateStatus(file);
    assert.equal(status.version, expectedVersion);
    assert.equal(status.paused, true);
    assert.equal(status.blocked, undefined);
    assert.deepEqual(status.journalHolds, { global: 1, company: 1 });
    if (expectedVersion === 1) {
      assert(status.matches.length >= 1, "Expected matching v1 backup");
      assert.match(status.hash ?? "", /^[0-9a-f]{64}$/);
    }
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(
        db.prepare("PRAGMA user_version").get()?.user_version,
        expectedVersion,
      );
      const marker = db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name='workspace_updates'",
        )
        .get();
      if (expectedVersion === 0) assert.equal(marker, undefined);
      else
        assert.equal(
          db.prepare("SELECT version FROM workspace_updates").get()?.version,
          1,
        );
      assert.equal(
        db.prepare("SELECT paused FROM duty_control WHERE id=1").get()?.paused,
        1,
      );
      assert.equal(
        db
          .prepare(
            "SELECT held FROM execution_holds WHERE scope='*' ORDER BY revision DESC LIMIT 1",
          )
          .get()?.held,
        1,
      );
      const deferred = db
        .prepare(
          "SELECT scope,office,kind,item FROM recovery_deferred ORDER BY scope,office,kind,item",
        )
        .all()
        .map((row) => ({
          scope: row.scope,
          office: row.office,
          kind: row.kind,
          item: row.item,
        }));
      assert.deepEqual(deferred, [
        { scope: "*", office: "studio", kind: "journal", item: expectedKey },
        {
          scope: "studio",
          office: "studio",
          kind: "journal",
          item: expectedKey,
        },
      ]);
      const receipts = db
        .prepare(
          "SELECT office,plugin,generation,project,revision,state FROM receipt_events",
        )
        .all()
        .map((row) => ({
          office: row.office,
          plugin: row.plugin,
          generation: row.generation,
          project: row.project,
          revision: Number(row.revision),
          state: row.state,
        }));
      assert.deepEqual(receipts, [
        {
          office: "studio",
          plugin: pluginId,
          generation: pluginGeneration,
          project: projectId,
          revision: 2,
          state: "pending",
        },
      ]);
      assert.equal(db.prepare("SELECT count(*) AS n FROM work").get()?.n, 0);
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM worker_claims").get()?.n,
        0,
      );
    } finally {
      db.close();
    }
  }

  verifyDrillState(0);

  // Stage 1: SIGKILL at commit leaves schema v0; real Electron launch + drain keeps holds and pending receipt intact.
  runKilledUpgrade(file, "commit");
  verifyDrillState(0);
  runElectronRecoveryDrill();
  verifyDrillState(0);

  // Stage 2: SIGKILL at committed leaves schema v1; real Electron launch + drain keeps holds and pending receipt intact.
  runKilledUpgrade(file, "committed");
  verifyDrillState(1);
  runElectronRecoveryDrill();
  verifyDrillState(1);

  console.log("Archived desktop recovery drill passed");
} finally {
  rmSync(archive, { force: true });
  rmSync(profile, { recursive: true, force: true });
}
