import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Job } from "./runner.ts";

const digest = (data: unknown) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");
const binding = (j: Job) =>
  digest([
    j.office,
    j.id,
    j.event,
    j.employee,
    j.lease,
    j.pid,
    j.version,
    j.checkpoint,
    j.settings,
    ...(j.assignedDefaults ? [j.assignedDefaults] : []),
    ...(j.compatibility ? [true] : []),
    ...(j.connectionScope ? [j.connectionScope] : []),
    ...(j.routeRevision === undefined ? [] : [j.routeRevision]),
    ...(j.alternate ? [true] : []),
    ...(j.objectiveKind ? [j.objectiveKind] : []),
    ...(j.localModel ? [j.localModel] : []),
    j.chain,
    j.draftGrant,
    j.sources,
    j.memory,
    j.options,
    j.goal,
  ]);
const artifact = (j: Job) =>
  digest([binding(j), j.output, j.answer, j.privateDigest]);
// SQLite belongs to one self-hosted installation. These are per-process and
// per-Runner incarnation markers, never credentials or remote device identities.
const session = randomUUID();
const windowMs = 30000;
const scoped = (j: Job, processId: string, runner: string) =>
  [processId, runner, digest([processId, runner, binding(j)])].join("/");
function matches(j: Job, value: string) {
  const [processId, runner] = value.split("/");
  if (!runner) return value === binding(j); // readable legacy receipts
  return value === scoped(j, processId, runner);
}
function sessionLabel(value: string, owner: string) {
  const [processId, runner] = value.split("/");
  if (!runner) return "legacy";
  if (processId !== session) return "other";
  return runner === owner ? "current" : "peer";
}
type Claim = {
  handle: string;
  binding: string;
  started: number;
  seen: number;
  requested: number | null;
  ended: number | null;
  seal: string | null;
  outcome: string | null;
};
export class WorkerLedger {
  private readonly owner = randomUUID();
  private ownBinding(j: Job) {
    return scoped(j, session, this.owner);
  }
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS worker_claims(
 office TEXT NOT NULL,job TEXT NOT NULL,lease TEXT NOT NULL,handle TEXT UNIQUE NOT NULL,
 binding TEXT NOT NULL,started INTEGER NOT NULL,seen INTEGER NOT NULL,requested INTEGER,ended INTEGER,seal TEXT,outcome TEXT,
 PRIMARY KEY(office,job,lease));
 CREATE INDEX IF NOT EXISTS workers_by_office ON worker_claims(office,ended,started);
 CREATE TRIGGER IF NOT EXISTS journal_worker_cancel AFTER UPDATE OF requested ON worker_claims
 WHEN OLD.requested IS NULL AND NEW.requested IS NOT NULL BEGIN
 INSERT INTO journal(office,at,actor,action,ref) VALUES(NEW.office,NEW.requested,'Supervisor','Cancellation requested',substr(NEW.job,1,12));END;`);
  }
  claim(j: Job) {
    const now = Date.now();
    this.db
      .prepare(
        "INSERT INTO worker_claims(office,job,lease,handle,binding,started,seen) VALUES(?,?,?,?,?,?,?)",
      )
      .run(
        j.office,
        j.id,
        j.lease!,
        randomUUID(),
        this.ownBinding(j),
        now,
        now,
      );
  }
  private row(j: Job) {
    if (!j.lease || !j.id || !j.office) return undefined;
    return this.db
      .prepare(
        "SELECT * FROM worker_claims WHERE office=? AND job=? AND lease=?",
      )
      .get(j.office, j.id, j.lease ?? "") as Claim | undefined;
  }
  matchesCheckpoint(j: Job) {
    const row = this.row(j);
    if (!row)
      return (
        !j.supervised && !j.assignedDefaults && this.integrity(j) === "legacy"
      );
    return !!row.ended && matches(j, row.binding) && row.outcome === j.state;
  }
  sameClaim(j: Job) {
    const row = this.row(j);
    return !!row && !row.ended && row.binding === this.ownBinding(j);
  }
  // A different supervisor may observe a live claim but cannot renew it.
  live(j: Job) {
    const row = this.row(j);
    if (!row || row.ended || !matches(j, row.binding)) return false;
    if (
      j.pid === process.pid &&
      sessionLabel(row.binding, this.owner) === "other"
    )
      return false;
    return row.seen > Date.now() - windowMs && row.seen <= Date.now();
  }
  valid(j: Job) {
    const row = this.row(j);
    return (
      !!row &&
      !row.ended &&
      row.seen > Date.now() - windowMs &&
      row.seen <= Date.now() &&
      row.binding === this.ownBinding(j)
    );
  }
  canceled(j: Job) {
    return this.row(j)?.requested != null;
  }
  heartbeat(j: Job) {
    const now = Date.now();
    return !!this.db
      .prepare(
        `UPDATE worker_claims SET seen=? WHERE office=? AND job=? AND lease=? AND binding=?
 AND requested IS NULL AND ended IS NULL AND seen>? AND seen<=?
 AND EXISTS(SELECT 1 FROM work WHERE work.office=worker_claims.office AND work.id=worker_claims.job
 AND json_extract(body,'$.lease')=worker_claims.lease AND json_extract(body,'$.state')='Running' AND json_extract(body,'$.deadline')>?)`,
      )
      .run(
        now,
        j.office,
        j.id,
        j.lease!,
        this.ownBinding(j),
        now - windowMs,
        now,
        now,
      ).changes;
  }
  request(j: Job, handle?: string) {
    if (!j.lease || j.state !== "Running") return false;
    const row = this.row(j);
    if (!row || !matches(j, row.binding)) return false;
    return !!this.db
      .prepare(
        `UPDATE worker_claims SET requested=? WHERE office=? AND job=? AND lease=? AND binding=?
 AND (handle=? OR ? IS NULL) AND requested IS NULL AND ended IS NULL
 AND EXISTS(SELECT 1 FROM work WHERE work.office=worker_claims.office AND work.id=worker_claims.job
 AND json_extract(body,'$.lease')=worker_claims.lease AND json_extract(body,'$.state')='Running')`,
      )
      .run(
        Date.now(),
        j.office,
        j.id,
        j.lease,
        row.binding,
        handle ?? null,
        handle ?? null,
      ).changes;
  }
  private recoverable(j: Job) {
    if (j.state !== "Running") return false;
    if (
      (j.supervised && !this.live(j)) ||
      !j.pid ||
      (j.deadline ?? j.created + 150000) <= Date.now()
    )
      return true;
    try {
      process.kill(j.pid, 0);
      return false;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ESRCH";
    }
  }
  // Called within the supervisor recovery transaction, using the saved row.
  interruptIfLost(j: Job) {
    if (!this.recoverable(j)) return false;
    const current = this.db
      .prepare("SELECT body FROM work WHERE office=? AND id=?")
      .get(j.office, j.id);
    if (
      !current ||
      JSON.stringify(JSON.parse(String(current.body))) !== JSON.stringify(j)
    )
      return false;
    j.state = "Interrupted · review required";
    this.db
      .prepare(
        "UPDATE worker_claims SET ended=?,outcome=?,seal=NULL WHERE office=? AND job=? AND lease=? AND ended IS NULL",
      )
      .run(Date.now(), j.state, j.office, j.id, j.lease ?? "");
    return true;
  }
  finish(j: Job) {
    if (
      j.state !== "Canceled" &&
      (!this.valid(j) || this.canceled(j) || (j.deadline ?? 0) <= Date.now())
    )
      throw Error("Worker no longer owns checkpoint");
    const seal =
      j.state === "Awaiting review" || j.state === "Saved in Work"
        ? artifact(j)
        : null;
    const changed = this.db
      .prepare(
        "UPDATE worker_claims SET ended=?,outcome=?,seal=? WHERE office=? AND job=? AND lease=? AND binding=? AND ended IS NULL",
      )
      .run(
        Date.now(),
        j.state,
        seal,
        j.office,
        j.id,
        j.lease ?? "",
        this.ownBinding(j),
      ).changes;
    if (!changed) throw Error("Worker no longer owns checkpoint");
  }
  integrity(j: Job) {
    const row = this.row(j);
    if (!row) {
      const known =
        j.id &&
        j.office &&
        this.db
          .prepare(
            "SELECT 1 FROM worker_claims WHERE office=? AND job=? LIMIT 1",
          )
          .get(j.office, j.id);
      return j.supervised || known ? "changed" : "legacy";
    }
    if (!row.seal)
      return j.state === "Awaiting review" || j.state === "Saved in Work"
        ? "changed"
        : "none";
    return row.seal === artifact(j) ? "verified" : "changed";
  }
  list(office: string) {
    const rows = this.db
      .prepare(
        `SELECT w.body,c.binding,c.handle,c.started,c.seen,c.requested,c.ended,c.outcome,
 w.event,json_extract(w.body,'$.employee') employee,json_extract(w.body,'$.deadline') deadline,
 json_extract(w.body,'$.attempts[#-1].path') path
 FROM worker_claims c JOIN work w ON w.office=c.office AND w.id=c.job AND json_extract(w.body,'$.lease')=c.lease
 WHERE c.office=? AND (c.ended IS NULL OR c.outcome LIKE 'Interrupted%' OR c.requested IS NOT NULL)
 ORDER BY c.ended IS NULL DESC,c.started DESC
 LIMIT max(30,(SELECT count(*) FROM worker_claims WHERE office=? AND ended IS NULL))`,
      )
      .all(office, office) as unknown as {
      body: string;
      binding: string;
      handle: string;
      started: number;
      seen: number;
      requested: number | null;
      ended: number | null;
      outcome: string | null;
      employee: string;
      event: string;
      deadline: number;
      path: string | null;
    }[];
    return rows
      .filter((r, i) => !r.ended || i < 30)
      .map((r) => ({
        handle: r.handle,
        started: r.started,
        seen: r.seen,
        requested: r.requested,
        ended: r.ended,
        outcome: r.outcome,
        employee: r.employee,
        event: r.event,
        deadline: r.deadline,
        path: r.path,
        session: matches(JSON.parse(r.body), r.binding)
          ? sessionLabel(r.binding, this.owner)
          : ("unknown" as const),
      }));
  }
}
