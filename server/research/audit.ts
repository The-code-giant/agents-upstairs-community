import type { DatabaseSync } from "node:sqlite";
export function audit(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS journal(seq INTEGER PRIMARY KEY,office TEXT,at INTEGER,actor TEXT,action TEXT,ref TEXT);
 CREATE INDEX IF NOT EXISTS backup_journal_step ON journal(office,ref,seq) WHERE actor='Backup';
 CREATE TRIGGER IF NOT EXISTS nochange BEFORE UPDATE ON journal BEGIN SELECT RAISE(ABORT,'Append only');END;
 CREATE TRIGGER IF NOT EXISTS noremove BEFORE DELETE ON journal BEGIN SELECT RAISE(ABORT,'Append only');END;`);
  // Older installs incorrectly labelled every roster write as an owner action.
  db.exec(
    "DROP TRIGGER IF EXISTS journal_staff_rosters_INSERT; DROP TRIGGER IF EXISTS journal_staff_rosters_UPDATE;",
  );
  for (const [table, actor, action, ref] of [
    ["staff_rosters", "'Staff service'", "'Roster changed'", "NULL"],
    [
      "work",
      "CASE WHEN json_extract(NEW.body,'$.state') IN ('Accepted','Rejected') THEN 'Owner' ELSE 'Runner' END",
      "json_extract(NEW.body,'$.state')",
      "substr(NEW.id,1,12)",
    ],
    [
      "tickets",
      "'Decision desk'",
      "json_extract(NEW.body,'$.state')",
      "substr(json_extract(NEW.body,'$.hash'),1,12)",
    ],
    ["office_caps", "'Owner'", "'Company cap '||NEW.attempts", "NULL"],
    ["knowledge", "'Owner'", "'Reference saved'", "substr(NEW.id,1,12)"],
  ]) {
    if (
      !db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
        .get(table)
    )
      continue;
    for (const op of ["INSERT", "UPDATE"])
      db.exec(
        `CREATE TRIGGER IF NOT EXISTS journal_${table}_${op} AFTER ${op} ON ${table} BEGIN INSERT INTO journal(office,at,actor,action,ref) VALUES(NEW.office,unixepoch('subsec')*1000,${actor},${action},${ref}); END;`,
      );
  }
}
