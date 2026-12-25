import type { DatabaseSync } from "node:sqlite";

// Check the receipt before any initialization can recreate missing tables.
export function workspaceVersion(db: DatabaseSync) {
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (version !== 0 && version !== 1)
    throw Error(
      "Unsupported workspace schema. Use a compatible newer application.",
    );
  const marker = db
    .prepare(
      "SELECT type FROM sqlite_schema WHERE name='workspace_updates' COLLATE NOCASE",
    )
    .get();
  if (version === 0 && !marker) return { version: 0 as const };
  const invalid = Error(
    "Incomplete workspace update. Keep the office closed and check your previous backup.",
  );
  if (version !== 1 || marker?.type !== "table") throw invalid;
  try {
    const row = db
      .prepare(
        `SELECT u.prior_hash FROM workspace_updates u
      JOIN execution_holds h ON h.revision=u.pause_revision
      WHERE u.version=1 AND u.applied>0 AND h.scope='*' AND h.held=1
        AND (SELECT count(*) FROM workspace_updates)=1`,
      )
      .get();
    if (
      typeof row?.prior_hash !== "string" ||
      !/^[0-9a-f]{64}$/.test(row.prior_hash)
    )
      throw invalid;
    validateLayout(db);
    return { version: 1 as const, hash: row.prior_hash };
  } catch {
    throw invalid;
  }
}
export function validateLayout(db: DatabaseSync) {
  for (const [table, fields] of [
    ["offices", "id,body"],
    ["companies", "id,body"],
    ["execution_holds", "revision,scope,held,changed"],
  ]) {
    if (
      db.prepare("SELECT type FROM sqlite_schema WHERE name=?").get(table)
        ?.type !== "table" ||
      db
        .prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid")
        .all(table)
        .map((r) => r.name)
        .join(",") !== fields
    )
      throw Error("Unrecognized office schema.");
  }
}
