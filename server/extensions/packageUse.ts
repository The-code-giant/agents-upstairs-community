import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Office } from "../../src/contracts.ts";

export function useSchema(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS package_use(
 office TEXT,id TEXT,employee TEXT,binding TEXT NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL,
 PRIMARY KEY(office,id,employee));
 CREATE TRIGGER IF NOT EXISTS remove_package_usage AFTER DELETE ON extensions BEGIN
 DELETE FROM package_use WHERE office=OLD.office AND id=OLD.id; END;
 CREATE TRIGGER IF NOT EXISTS remove_shared_usage AFTER DELETE ON checklist_shares BEGIN
 DELETE FROM package_use WHERE office=OLD.office AND id=OLD.id AND employee=OLD.employee; END;`);
}
export function binding(nonce: string) {
  return createHash("sha256").update(nonce).digest("hex");
}
// Write inside the operation's completion transaction, after the final grant check.
export function recordUse(
  db: DatabaseSync,
  office: Office,
  id: string,
  employee: string,
  nonce: string,
  kind: "read" | "checklist",
) {
  db.prepare(
    "INSERT OR REPLACE INTO package_use(office,id,employee,binding,kind,at) VALUES(?,?,?,?,?,?)",
  ).run(office, id, employee, binding(nonce), kind, Date.now());
}
