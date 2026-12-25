import { workspaceVersion, validateLayout } from "./workspaceVersion.ts";
import { backup, DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import {
  readdirSync,
  copyFileSync,
  constants,
  lstatSync,
  mkdtempSync,
  statfsSync,
  rmSync,
  openSync,
  closeSync,
  fsyncSync,
  readSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { acquireHost } from "./hostLock.ts";

function digest(path: string, sync = true) {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  const hash = createHash("sha256");
  try {
    const b = Buffer.alloc(65536);
    let n;
    while ((n = readSync(fd, b, 0, b.length, null)))
      hash.update(b.subarray(0, n));
    if (sync) fsyncSync(fd);
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}
function integrity(db: DatabaseSync) {
  if (
    db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
    db.prepare("PRAGMA foreign_key_check").get()
  )
    throw Error("Repair database integrity before upgrading.");
}
const markerSQL =
  "CREATE TABLE workspace_updates(version INTEGER PRIMARY KEY,applied INTEGER NOT NULL,pause_revision INTEGER NOT NULL,prior_hash TEXT NOT NULL)";
const historySQL =
  "CREATE TABLE workspace_rollbacks(seq INTEGER PRIMARY KEY,requested INTEGER NOT NULL,pause_revision INTEGER NOT NULL,applied INTEGER NOT NULL,prior_hash TEXT NOT NULL,snapshot_hash TEXT NOT NULL)";
function reversible(db: DatabaseSync) {
  // Only our exact metadata change is reversible. Never cascade to other records.
  const marker = db
    .prepare("SELECT sql FROM sqlite_schema WHERE name='workspace_updates'")
    .get();
  const history = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE name='workspace_rollbacks' COLLATE NOCASE",
    )
    .get();
  if (
    marker?.sql !== markerSQL ||
    (history && history.sql !== historySQL) ||
    db
      .prepare(
        `SELECT 1 FROM sqlite_schema WHERE name NOT IN ('workspace_updates','workspace_rollbacks')
        AND (sql LIKE '%workspace_updates%' OR sql LIKE '%workspace_rollbacks%') LIMIT 1`,
      )
      .get()
  )
    throw Error(
      "Unexpected update schema or dependency. Keep the office paused.",
    );
}
// This check runs under the same IMMEDIATE transaction as the snapshot
// and commit. Pausing admission alone does not settle existing claims.
function workerBlock(db: DatabaseSync) {
  for (const [table, column] of [["work", "body"], ["worker_claims", "ended"]]) {
    const entry = db.prepare(
      "SELECT type FROM sqlite_schema WHERE name=? COLLATE NOCASE",
    ).get(table);
    if (!entry) continue; // Older offices can predate the worker ledger.
    if (entry.type !== "table" ||
        !db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name=? COLLATE NOCASE").get(table, column))
      return "Cannot verify worker records. Keep the workspace paused and check the database layout.";
    const pending = table === "work"
      ? db.prepare(`SELECT 1 FROM work WHERE CASE WHEN json_valid(body)
          THEN COALESCE(json_extract(body,'$.state'),'Running')='Running'
          ELSE 1 END LIMIT 1`).get()
      : db.prepare("SELECT 1 FROM worker_claims WHERE ended IS NULL LIMIT 1").get();
    if (pending)
      return "Work is running or a worker has not checked out. Keep all companies paused. Reopen the current app, review Workers, then quit and check again.";
  }
}

function journalHolds(db: DatabaseSync) {
  const entry = db
    .prepare(
      "SELECT type FROM sqlite_schema WHERE name='recovery_deferred' COLLATE NOCASE",
    )
    .get();
  if (!entry) return undefined; // Older offices can predate recovery_deferred.
  if (
    entry.type !== "table" ||
    !["scope", "office", "kind", "item"].every((column) =>
      db
        .prepare(
          "SELECT 1 FROM pragma_table_info(?) WHERE name=? COLLATE NOCASE",
        )
        .get("recovery_deferred", column),
    )
  )
    throw Error(
      "Cannot verify journal restrictions. Keep the workspace paused and check the database layout.",
    );
  const counts = db
    .prepare(
      `SELECT
        count(*) FILTER (WHERE scope='*') AS global,
        count(*) FILTER (WHERE scope IS NOT '*') AS company
      FROM recovery_deferred
      WHERE kind='journal'`,
    )
    .get();
  const global = Number(counts?.global ?? 0);
  const company = Number(counts?.company ?? 0);
  return global > 0 || company > 0 ? { global, company } : undefined;
}

function check(db: DatabaseSync, reverse = false) {
  const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
  if (reverse && version !== 1)
    throw Error("Only a committed v1 update can be reversed.");
  if (!reverse && version !== 0)
    throw Error(
      version === 1 ? "Already updated." : "Unsupported workspace version.",
    );
  workspaceVersion(db);
  if (reverse) reversible(db);
  // Clearing old certifications must never delete or mutate dependent data.
  if (
    db
      .prepare(
        `SELECT 1 FROM sqlite_schema WHERE
    (type='trigger' AND tbl_name='extension_checks' COLLATE NOCASE) OR
    (type='table' AND name!='extension_checks' AND instr(lower(sql),'extension_checks')>0)
    LIMIT 1`,
      )
      .get()
  )
    throw Error(
      "Unexpected extension check dependency. Keep the office paused.",
    );
  validateLayout(db);
  integrity(db);
  const hold = db
    .prepare(
      "SELECT revision,held FROM execution_holds WHERE scope='*' ORDER BY revision DESC LIMIT 1",
    )
    .get();
  if (hold?.held !== 1)
    throw Error("Pause all companies in Run controls and quit the host first.");
  const blocked = workerBlock(db);
  if (blocked) throw Error(blocked);
  journalHolds(db); // Reject an unreadable recovery ledger before changing schema.
  for (const table of ["offices", "companies"])
    if (
      db
        .prepare(
          "SELECT 1 FROM " +
            table +
            " WHERE body IS NULL OR NOT json_valid(body) LIMIT 1",
        )
        .get()
    )
      throw Error("Unreadable company record.");
  if (
    db
      .prepare(
        "SELECT 1 FROM companies c LEFT JOIN offices o ON o.id=c.id WHERE o.id IS NULL LIMIT 1",
      )
      .get()
  )
    throw Error("Missing office.");
  return Number(hold.revision);
}
function apply(
  db: DatabaseSync,
  revision: number,
  hash: string,
  reverse: boolean,
) {
  if (check(db, reverse) !== revision) throw Error("Pause changed");
  if (reverse) {
    db.exec(historySQL.replace("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS "));
    db.prepare(
      `INSERT INTO workspace_rollbacks(requested,pause_revision,applied,prior_hash,snapshot_hash)
      SELECT ?,?,applied,prior_hash,? FROM workspace_updates WHERE version=1`,
    ).run(Date.now(), revision, hash);
    db.exec("DROP TABLE workspace_updates; PRAGMA user_version=0");
  } else {
    db.exec(markerSQL + "; PRAGMA user_version=1");
    db.prepare("INSERT INTO workspace_updates VALUES(1,?,?,?)").run(
      Date.now(),
      revision,
      hash,
    );
  }
  if (
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='extension_checks'",
      )
      .get()
  )
    db.exec("DELETE FROM extension_checks");
  integrity(db);
  if (
    db
      .prepare(
        "SELECT held FROM execution_holds WHERE scope='*' ORDER BY revision DESC LIMIT 1",
      )
      .get()?.held !== 1 ||
    !verified(db, hash, reverse)
  )
    throw Error("Update verification failed.");
}
function verified(db: DatabaseSync, hash: string, reverse: boolean) {
  const current = workspaceVersion(db);
  if (!reverse) return current.version === 1 && current.hash === hash;
  return (
    current.version === 0 &&
    db
      .prepare(
        "SELECT snapshot_hash FROM workspace_rollbacks ORDER BY seq DESC LIMIT 1",
      )
      .get()?.snapshot_hash === hash
  );
}
type Checkpoint = (phase: string) => void;
export function upgrade(path: string, commit = false, checkpoint?: Checkpoint) {
  return migrate(path, commit, false, checkpoint);
}
export function rollbackSchema(
  path: string,
  commit = false,
  checkpoint?: Checkpoint,
) {
  return migrate(path, commit, true, checkpoint);
}
async function migrate(
  path: string,
  commit: boolean,
  reverse: boolean,
  checkpoint: (phase: string) => void = () => {},
) {
  if (!lstatSync(path).isFile())
    throw Error("Select a local workspace database.");
  const release = acquireHost(path);
  try {
    const db = new DatabaseSync(path);
    try {
      try {
        db.exec("PRAGMA synchronous=FULL; PRAGMA busy_timeout=500; BEGIN IMMEDIATE");
      } catch (error) {
        if ((((error as { errcode?: number }).errcode ?? 0) & 0xff) === 5)
          throw Error("The workspace is busy. Keep it paused and wait for the other writer to finish.");
        throw error;
      }
      const revision = check(db, reverse);
      const disk = statfsSync(dirname(path), { bigint: true });
      const size =
        Number(db.prepare("PRAGMA page_count").get()?.page_count) *
        Number(db.prepare("PRAGMA page_size").get()?.page_size);
      if (disk.bavail * disk.bsize < BigInt(3 * size + 67108864))
        throw Error("Provide space for two copies and the update journal.");
      const dir = mkdtempSync(
        join(dirname(path), reverse ? "before-rollback-" : "before-v1-"),
      );
      const prior = join(dir, "previous.sqlite"),
        stage = join(dir, "trial.sqlite");
      try {
        const reader = new DatabaseSync(path, { readOnly: true });
        try {
          await backup(reader, prior);
        } finally {
          reader.close();
        }
        const hash = digest(prior);
        if (process.platform !== "win32") {
          for (const folder of [dir, dirname(dir)]) {
            const fd = openSync(folder, "r");
            try {
              fsyncSync(fd);
            } finally {
              closeSync(fd);
            }
          }
        }
        checkpoint("backup");
        copyFileSync(prior, stage, constants.COPYFILE_EXCL);
        const trial = new DatabaseSync(stage);
        try {
          trial.exec("BEGIN IMMEDIATE");
          apply(trial, revision, hash, reverse);
          trial.exec("COMMIT");
        } finally {
          trial.close();
        }
        const reopened = new DatabaseSync(stage, { readOnly: true });
        try {
          integrity(reopened);
          if (!verified(reopened, hash, reverse))
            throw Error("Trial did not persist.");
        } finally {
          reopened.close();
        }
        checkpoint("trial");
        if (!commit) return { applied: false, revision };
        if (digest(prior) !== hash) throw Error("Backup changed");
        apply(db, revision, hash, reverse);
        checkpoint("commit");
        if (digest(prior) !== hash) throw Error("Backup changed");
        db.exec("COMMIT");
        checkpoint("committed");
        return { applied: true, revision, prior, hash };
      } finally {
        if (!commit) rmSync(dir, { recursive: true, force: true });
        else rmSync(stage, { force: true });
      }
    } finally {
      db.close();
    }
  } finally {
    release();
  }
}

export function updateStatus(path: string) {
  if (!lstatSync(path).isFile())
    throw Error("Select a local workspace database.");
  const release = acquireHost(path);
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      db.exec("BEGIN");
      const result = workspaceVersion(db);
      if (result.version === 0) validateLayout(db);
      integrity(db);
      const paused =
        db
          .prepare(
            "SELECT held FROM execution_holds WHERE scope='*' ORDER BY revision DESC LIMIT 1",
          )
          .get()?.held === 1;
      const matches: string[] = [];
      const rollback =
        result.version === 0 &&
        db
          .prepare(
            "SELECT 1 FROM sqlite_schema WHERE name='workspace_rollbacks' AND sql=?",
          )
          .get(historySQL)
          ? db
              .prepare(
                "SELECT requested,snapshot_hash FROM workspace_rollbacks ORDER BY seq DESC LIMIT 1",
              )
              .get()
          : undefined;
      if (
        rollback &&
        (!Number.isSafeInteger(rollback.requested) ||
          Number(rollback.requested) <= 0 ||
          Number(rollback.requested) > 8640000000000000 ||
          typeof rollback.snapshot_hash !== "string" ||
          !/^[0-9a-f]{64}$/.test(rollback.snapshot_hash))
      )
        throw Error("Incomplete rollback receipt. Keep the office paused.");
      const expected =
        result.version === 1 ? result.hash : rollback?.snapshot_hash;
      const folder =
        result.version === 1
          ? /^before-v1-[a-zA-Z0-9]{6}$/
          : /^before-rollback-[a-zA-Z0-9]{6}$/;
      if (expected) {
        for (const entry of readdirSync(dirname(path), {
          withFileTypes: true,
        })) {
          if (!entry.isDirectory() || !folder.test(entry.name)) continue;
          const file = join(dirname(path), entry.name, "previous.sqlite");
          try {
            if (lstatSync(file).isFile() && digest(file, false) === expected)
              matches.push(file);
          } catch {
            /* Inaccessible or incomplete backups cannot be verified. */
          }
        }
      }
      const blocked = workerBlock(db);
      const holds = journalHolds(db);
      return {
        ...result,
        ...(blocked ? { blocked } : {}),
        ...(holds ? { journalHolds: holds } : {}),
        paused,
        matches,
        ...(rollback
          ? {
              rollbackAt: Number(rollback.requested),
              hash: String(rollback.snapshot_hash),
            }
          : {}),
      };
    } finally {
      db.close();
    }
  } finally {
    release();
  }
}
