import type { DatabaseSync } from "node:sqlite";
export function installDevices(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS verifier_hosts(office TEXT PRIMARY KEY,pub TEXT,secret TEXT);
CREATE TABLE IF NOT EXISTS verifiers(office TEXT,binding TEXT,fingerprint TEXT PRIMARY KEY,device TEXT UNIQUE,pending INTEGER,seq INTEGER,revoked INTEGER,request TEXT,expected TEXT,outcome TEXT,last INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS one_device ON verifiers(office) WHERE revoked=0;
CREATE TABLE IF NOT EXISTS verifier_log(office TEXT,stamp INTEGER,fingerprint TEXT,action TEXT,proof TEXT);
CREATE TABLE IF NOT EXISTS stop_targets(
 revision INTEGER NOT NULL,office TEXT NOT NULL,kind TEXT NOT NULL,reference TEXT NOT NULL,
 acknowledged INTEGER, PRIMARY KEY(revision,office,kind,reference));
CREATE TRIGGER IF NOT EXISTS capture_verifier_target AFTER UPDATE OF pending ON verifiers
WHEN NEW.pending>0 AND NEW.revoked=0 BEGIN
 INSERT OR IGNORE INTO stop_targets VALUES(NEW.pending,NEW.office,'Verifier',NEW.fingerprint,NULL);
END;
CREATE TRIGGER IF NOT EXISTS verifier_hold AFTER INSERT ON execution_holds WHEN NEW.held=1 BEGIN
INSERT INTO verifier_log SELECT office,NEW.changed,fingerprint,'Stop pending',NULL FROM verifiers WHERE revoked=0 AND (NEW.scope='*' OR office=NEW.scope);
UPDATE verifiers SET pending=NEW.revision,seq=seq+1,request=NULL,expected=NULL,outcome='Stop pending' WHERE revoked=0 AND (NEW.scope='*' OR office=NEW.scope);
END;`);
}
export function waiting(db: DatabaseSync, scope: string) {
  return Number(
    db
      .prepare(
        "SELECT count(*) n FROM verifiers WHERE pending>0 AND revoked=0 AND (?='*' OR office=?)",
      )
      .get(scope, scope)?.n,
  );
}
