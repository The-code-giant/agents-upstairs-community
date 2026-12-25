import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
// Include the installation generation so reinstalling a journal never reuses a release.
export function journalKey(
  office: unknown,
  plugin: unknown,
  generation: unknown,
  project: unknown,
  revision: unknown,
) {
  return hash([office, "journal", plugin, generation, project, revision]);
}
export function legacyJournal(office: unknown) {
  return hash([office, "journal", office]);
}
const sources = [
  [
    "project",
    "projects",
    "id",
    "json_extract(body,'$.state') IN ('Planning','Assigned','Review')",
  ],
  [
    "workflow",
    "missions",
    "id",
    "json_extract(body,'$.state') IN ('Queued','Running','Budget paused','Waiting for quota')",
  ],
  ["report", "report_schedules", "person", "status='Scheduled'"],
  ["heartbeat", "employee_checks", "person", "minutes>0"],
  ["backup", "backup_plan", "office", "1=1"],
  ["monitor", "duty", "office", "enabled=1"],
  ["journal", "receipt_events", "office", "state='pending'"],
] as const;
type Kind = (typeof sources)[number][0];
type Item = { key: string; office: string; kind: Kind; label: string };
export class RecoveryQueue {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS recovery_checks(
      token TEXT PRIMARY KEY,scope TEXT NOT NULL,revision INTEGER NOT NULL,digest TEXT NOT NULL,
      created INTEGER NOT NULL,released INTEGER,selection TEXT);
      CREATE INDEX IF NOT EXISTS recovery_latest ON recovery_checks(scope,revision);
      CREATE TABLE IF NOT EXISTS recovery_deferred(
      scope TEXT NOT NULL,office TEXT NOT NULL,kind TEXT NOT NULL,item TEXT NOT NULL,
      PRIMARY KEY(scope,office,kind,item))`);
  }
  deferred(office: string, kind: Kind, item: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM recovery_deferred WHERE scope IN ('*',?) AND office=? AND kind=? AND item=?",
      )
      .get(office, office, kind, item);
  }
  private snapshot(scope: string, revision: number, held: boolean) {
    const db = this.db;
    const deferredRows = db
      .prepare(
        "SELECT office,kind,item FROM recovery_deferred WHERE scope=? ORDER BY office,kind,item",
      )
      .all(scope);
    const previous = new Set(deferredRows.map((r) => String(r.item)));
    const journalOffices = new Set<string>();
    const items = new Map<string, Item>();
    const rows: string[] = [];
    for (const [kind, table, column, condition] of sources) {
      if (
        !db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
          .get(table)
      )
        continue;
      const query = db.prepare(
        `SELECT * FROM ${table} WHERE (office=? OR ?='*') AND ${condition} ORDER BY office,rowid`,
      );
      for (const row of query.iterate(scope, scope)) {
        const office = String(row.office),
          id = String(row[column]),
          key =
            kind === "journal"
              ? journalKey(
                  office,
                  row.plugin,
                  row.generation,
                  row.project,
                  row.revision,
                )
              : hash([office, kind, id]);
        if (
          !held &&
          !previous.has(key) &&
          !(kind === "journal" && previous.has(legacyJournal(office)))
        )
          continue;
        if (kind === "journal") journalOffices.add(office);
        // A check from the old grouped UI cannot approve the new choices.
        rows.push(hash([kind, key, row]));
        const body =
          kind === "project" || kind === "workflow"
            ? JSON.parse(String(row.body))
            : undefined;
        const label = String(
          body?.goal ||
            body?.grant?.spec?.name ||
            (kind === "journal"
              ? "Journal entry · " +
                row.plugin +
                " · Project " +
                String(row.project).slice(0, 8) +
                " · Revision " +
                row.revision
              : kind === "monitor"
                ? "Pipeline checks"
                : id),
        ).slice(0, 110);
        items.set(key, { office, key, kind, label });
      }
    }
    for (const row of deferredRows) {
      const office = String(row.office),
        key = String(row.item);
      if (
        row.kind !== "journal" ||
        (scope !== "*" && office !== scope) ||
        key !== legacyJournal(office) ||
        journalOffices.has(office)
      )
        continue;
      rows.push(hash(["journal", key, "legacy", office]));
      items.set(key, {
        office,
        key,
        kind: "journal",
        label: String(
          "Legacy journal hold · " + office + " · No pending entries",
        ).slice(0, 110),
      });
    }
    const boundaries = db
      .prepare(
        "SELECT scope,max(revision) AS revision FROM execution_holds WHERE ?='*' OR scope IN ('*',?) GROUP BY scope ORDER BY scope",
      )
      .all(scope, scope);
    const digest = hash([scope, revision, held, boundaries, rows]);
    return { digest, items: [...items.values()] };
  }
  view(scope: string, revision: number, held: boolean) {
    if (
      !held &&
      !this.db
        .prepare("SELECT 1 FROM recovery_deferred WHERE scope=?")
        .get(scope)
    )
      return;
    const { digest, items } = this.snapshot(scope, revision, held);
    if (!held && !items.length) return;
    const row = this.db
      .prepare(
        "SELECT * FROM recovery_checks WHERE scope=? AND revision=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(scope, revision);
    const age = Date.now() - Number(row?.created);
    const receipt =
      row &&
      row.released === null &&
      row.digest === digest &&
      age >= 0 &&
      age < 300000
        ? { token: String(row.token), at: Number(row.created) }
        : undefined;
    return { items, receipt };
  }
  // The caller owns BEGIN IMMEDIATE and verifies stop state before entering.
  check(scope: string, revision: number, held: boolean) {
    const token = randomUUID(),
      { digest, items } = this.snapshot(scope, revision, held);
    if (!held && !items.length) throw Error("No deferred items");
    this.db
      .prepare(
        "INSERT INTO recovery_checks(token,scope,revision,digest,created) VALUES(?,?,?,?,?)",
      )
      .run(token, scope, revision, digest, Date.now());
    if (this.view(scope, revision, held)?.receipt?.token !== token)
      throw Error("Local queue check failed");
  }
  release(
    scope: string,
    revision: number,
    held: boolean,
    token: string,
    selected: string[],
  ) {
    const check = this.view(scope, revision, held);
    if (
      !check?.receipt ||
      check.receipt.token !== token ||
      (!held && !selected.length)
    )
      throw Error("Run a fresh check");
    const keys = new Set(selected);
    if (
      keys.size !== selected.length ||
      selected.some((k) => !check.items.some((item) => item.key === k))
    )
      throw Error("Invalid selection");
    for (const item of check.items) {
      const sql = keys.has(item.key)
        ? "DELETE FROM recovery_deferred WHERE scope=? AND office=? AND kind=? AND item=?"
        : "INSERT OR IGNORE INTO recovery_deferred(scope,office,kind,item) VALUES(?,?,?,?)";
      this.db.prepare(sql).run(scope, item.office, item.kind, item.key);
    }
    // The enclosing IMMEDIATE transaction installs all granular exclusions first.
    const legacy = new Set(
      check.items
        .filter((i) => i.kind === "journal" && i.key !== legacyJournal(i.office))
        .map((i) => i.office),
    );
    for (const office of legacy) {
      this.db
        .prepare(
          "DELETE FROM recovery_deferred WHERE scope=? AND office=? AND kind='journal' AND item=?",
        )
        .run(scope, office, legacyJournal(office));
    }
    if (
      !this.db
        .prepare(
          "UPDATE recovery_checks SET released=?,selection=? WHERE token=? AND released IS NULL",
        )
        .run(Date.now(), JSON.stringify(selected), token).changes
    )
      throw Error("Receipt already used");
  }
  blocked(office: string, kind: Kind, id: string) {
    return this.deferred(office, kind, hash([office, kind, id]));
  }
}
