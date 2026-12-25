import { journalKey, legacyJournal, RecoveryQueue } from "../workspace/recoveryQueue.ts";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Office } from "../../src/contracts.ts";
import { inspectPlugin } from "../../sdk/extensions/hooks.ts";
import { z } from "zod";
const heldEntry =
  "EXISTS (SELECT 1 FROM recovery_deferred d WHERE d.scope IN ('*',e.office) AND d.office=e.office AND d.kind='journal' AND d.item IN (journal_key(e.office,e.plugin,e.generation,e.project,e.revision),legacy_journal_key(e.office)))";
const install = z
  .object({
    op: z.literal("install"),
    file: z.unknown(),
    digest: z.string(),
    publisher: z.string(),
  })
  .strict();
const change = z
  .object({
    op: z.enum(["enable", "disable", "remove", "retry"]),
    generation: z.string().uuid(),
  })
  .strict();
export class ReceiptHooks {
  constructor(
    readonly db: DatabaseSync,
    readonly paused: (o: Office) => boolean,
    private readonly recovery = new RecoveryQueue(db),
  ) {
    db.function(
      "journal_key",
      { deterministic: true, directOnly: true },
      journalKey,
    );
    db.function(
      "legacy_journal_key",
      { deterministic: true, directOnly: true },
      legacyJournal,
    );
    db.exec(`
 CREATE TABLE IF NOT EXISTS receipt_plugins(office TEXT,id TEXT,generation TEXT UNIQUE,file TEXT,digest TEXT,enabled INTEGER,PRIMARY KEY(office,id));
 CREATE TABLE IF NOT EXISTS receipt_events(office TEXT,plugin TEXT,generation TEXT,project TEXT,revision INTEGER,at INTEGER,state TEXT,PRIMARY KEY(office,plugin,generation,project,revision));
 CREATE INDEX IF NOT EXISTS receipt_queue ON receipt_events(state,office,at);
 CREATE TRIGGER IF NOT EXISTS project_receipts AFTER UPDATE OF body ON projects
 WHEN json_extract(OLD.body,'$.state')='Ready' AND json_extract(NEW.body,'$.state')='Complete'
 AND json_extract(NEW.body,'$.approval.scope')='internal' AND json_extract(NEW.body,'$.approval.revision')=OLD.revision
 BEGIN
 INSERT OR IGNORE INTO receipt_events SELECT office,id,generation,NEW.id,NEW.revision,json_extract(NEW.body,'$.approval.at'),'pending' FROM receipt_plugins WHERE office=NEW.office AND enabled=1;
 END;
 `);
  }
  preview(file: unknown) {
    try {
      return inspectPlugin(file);
    } catch {
      throw Error(
        "Use a signed receipt plugin with a supported layout and valid signature.",
      );
    }
  }
  list(o: Office) {
    const plugins = this.db
      .prepare("SELECT * FROM receipt_plugins WHERE office=? ORDER BY id")
      .all(o);
    return {
      held: this.paused(o),
      items: plugins.map((row) => {
        const generation = String(row.generation);
        let info: ReturnType<typeof inspectPlugin> | undefined;
        try {
          const checked = inspectPlugin(JSON.parse(String(row.file)));
          if (checked.digest === row.digest && checked.spec.id === row.id)
            info = checked;
        } catch {}
        const counts = this.db
          .prepare(
            "SELECT count(*) FILTER(WHERE state='failed') failed,count(*) FILTER(WHERE state='pending') pending,count(*) FILTER(WHERE state='delivered') total, count(*) FILTER(WHERE state='pending' AND " +
              heldEntry +
              ") deferred FROM receipt_events e WHERE e.office=? AND e.plugin=?",
          )
          .get(o, row.id)!;
        const recent = this.db
          .prepare(
            "SELECT project,revision,at FROM receipt_events WHERE office=? AND plugin=? AND state='delivered' ORDER BY at DESC,rowid DESC LIMIT 10",
          )
          .all(o, row.id)
          .map((r) => ({
            project: String(r.project),
            revision: Number(r.revision),
            at: Number(r.at),
          }));
        return {
          id: String(row.id),
          generation,
          enabled: !!row.enabled,
          info,
          pending: Number(counts.pending),
          deferred: Number(counts.deferred),
          failed: Number(counts.failed),
          total: Number(counts.total),
          recent,
        };
      }),
    };
  }
  act(o: Office, raw: unknown) {
    const parsed = z.union([install, change]).safeParse(raw);
    if (!parsed.success)
      throw Error("Invalid journal request. Refresh Extensions and try again.");
    const a = parsed.data;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (a.op === "install") {
        const p = this.preview(a.file);
        if (p.digest !== a.digest || p.publisher !== a.publisher)
          throw Error("Check the publisher and preview again.");
        if (
          Number(
            this.db
              .prepare("SELECT count(*) n FROM receipt_plugins WHERE office=?")
              .get(o)!.n,
          ) >= 8
        )
          throw Error("Remove a journal first. Limit eight per office.");
        if (
          !this.db
            .prepare(
              "INSERT OR IGNORE INTO receipt_plugins VALUES(?,?,?,?,?,0)",
            )
            .run(o, p.spec.id, randomUUID(), JSON.stringify(a.file), p.digest)
            .changes
        )
          throw Error(
            "Already installed. Remove the old journal before replacing it.",
          );
      } else {
        const g = a.generation;
        const row = this.db
          .prepare(
            "SELECT * FROM receipt_plugins WHERE office=? AND generation=?",
          )
          .get(o, g);
        if (!row) throw Error("Journal changed. Refresh Extensions.");
        if (a.op === "remove") {
          this.db
            .prepare("DELETE FROM receipt_events WHERE office=? AND plugin=?")
            .run(o, row.id);
          this.db
            .prepare(
              "DELETE FROM receipt_plugins WHERE office=? AND generation=?",
            )
            .run(o, g);
        } else if (a.op === "disable") {
          this.db
            .prepare(
              "DELETE FROM receipt_events WHERE office=? AND generation=? AND state!='delivered'",
            )
            .run(o, g);
          this.db
            .prepare(
              "UPDATE receipt_plugins SET enabled=0,generation=? WHERE office=? AND generation=?",
            )
            .run(randomUUID(), o, g);
        } else {
          const p = this.preview(JSON.parse(String(row.file)));
          if (this.paused(o) || p.digest !== row.digest || p.spec.id !== row.id)
            throw Error("Check the office pause and journal integrity.");
          if (a.op === "enable" && !row.enabled)
            this.db
              .prepare(
                "UPDATE receipt_plugins SET enabled=1,generation=? WHERE office=? AND generation=?",
              )
              .run(randomUUID(), o, g);
          else if (a.op === "retry" && row.enabled)
            this.db
              .prepare(
                "UPDATE receipt_events SET state='pending' WHERE office=? AND generation=? AND state='failed'",
              )
              .run(o, g);
          else throw Error("Refresh Extensions first.");
        }
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    if (a.op === "retry") this.drain(o);
  }
  // A delivered row is the card. The state transition and grant check are one atomic write.
  drain(office?: Office) {
    try {
      const offices = office
        ? [office]
        : this.db
            .prepare(
              "SELECT DISTINCT office FROM receipt_events WHERE state='pending'",
            )
            .all()
            .map((r) => String(r.office) as Office);
      for (const o of offices) {
        this.db.exec("BEGIN IMMEDIATE");
        try {
          if (!this.paused(o) && !this.recovery.blocked(o, "journal", o))
            this.deliver(o);
          this.db.exec("COMMIT");
        } catch (e) {
          this.db.exec("ROLLBACK");
          throw e;
        }
      }
    } catch {
      console.warn(
        "Local journals unavailable. Saved decisions will be checked again.",
      );
    }
  }
  private deliver(o: Office) {
    const rows = this.db
      .prepare(
        "SELECT e.rowid seq,e.generation,p.file,p.digest,p.id FROM receipt_events e JOIN receipt_plugins p ON p.office=e.office AND p.id=e.plugin AND p.generation=e.generation AND p.enabled=1 WHERE e.office=? AND e.state='pending' " +
          "AND NOT " + heldEntry + " " +
          "ORDER BY e.at,e.rowid LIMIT 32",
      )
      .all(o);
    for (const r of rows) {
      try {
        const check = inspectPlugin(JSON.parse(String(r.file)));
        if (check.spec.id !== r.id || check.digest !== r.digest)
          throw Error("Plugin changed.");
        this.db
          .prepare(
            "UPDATE receipt_events SET state='delivered' WHERE rowid=? AND office=? AND generation=? AND state='pending' AND EXISTS(SELECT 1 FROM receipt_plugins WHERE office=? AND generation=? AND enabled=1 AND digest=? AND file=?)",
          )
          .run(r.seq, o, r.generation, o, r.generation, r.digest, r.file);
      } catch {
        this.db
          .prepare(
            "UPDATE receipt_events SET state='failed' WHERE rowid=? AND office=? AND generation=? AND state='pending'",
          )
          .run(r.seq, o, r.generation);
      }
    }
  }
}
