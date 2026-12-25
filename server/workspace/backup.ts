import { DatabaseSync } from "node:sqlite";
import {
  createHash,
  generateKeyPairSync,
  createPublicKey,
  createPrivateKey,
  diffieHellman,
  hkdfSync,
  randomBytes,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import { z } from "zod";
import type { Lab } from "../lab.ts";
import type { Office } from "../../src/contracts.ts";
import { readRecords } from "./records.ts";
import { screenNote } from "./vault.ts";

const day = 86400000,
  max = 32 * 1024 * 1024;
const sha = (v: string | Buffer) =>
  createHash("sha256").update(v).digest("hex");
const digest = (v: unknown) => sha(JSON.stringify(v));
// A display hint only. Cryptographic checks always use the full key.
function keyLabel(office: Office, hash: unknown) {
  return typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash)
    ? digest(["backup-key/1", office, hash]).slice(0, 16)
    : null;
}
const format = "companyos-recovery/2";
const text = z.string();
const ticket = z.object({
  id: text,
  employee: text,
  task: text,
  criteria: text,
  output: text.optional(),
});
const project = z.object({
  id: text,
  revision: z.number().int(),
  goal: text,
  manager: text,
  actor: text,
  state: text,
  due: text,
  tickets: z.array(ticket),
  summary: text.optional(),
});
const keySchema = text.regex(/^[a-zA-Z0-9+/=]{40,128}$/);
const input = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("key") }),
  z.strictObject({ op: z.literal("export"), key: keySchema }),
  z.strictObject({
    op: z.literal("check"),
    key: keySchema,
    file: text.max(48 * 1024 * 1024),
  }),
  z.strictObject({
    op: z.enum(["review", "history"]),
    key: keySchema,
    file: text.max(48 * 1024 * 1024),
  }),
  z.strictObject({ op: z.literal("enable"), key: keySchema }),
  z.strictObject({ op: z.literal("disable") }),
  z.strictObject({
    op: z.literal("download"),
    id: text.regex(/^[a-f0-9]{64}$/),
  }),
]);
function pair() {
  const keys = generateKeyPairSync("x25519");
  return {
    key: keys.privateKey
      .export({ type: "pkcs8", format: "der" })
      .toString("base64"),
    pub: keys.publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
  };
}
function privateKey(key: string) {
  const obj = createPrivateKey({
    key: Buffer.from(key, "base64"),
    type: "pkcs8",
    format: "der",
  });
  if (obj.asymmetricKeyType !== "x25519") throw Error("Invalid key");
  return obj;
}
function recipient(key: string) {
  return createPublicKey(privateKey(key))
    .export({ type: "spki", format: "der" })
    .toString("base64");
}
function secret(key: string, pub: string, iv: Buffer) {
  const publicKey = createPublicKey({
    key: Buffer.from(pub, "base64"),
    type: "spki",
    format: "der",
  });
  if (publicKey.asymmetricKeyType !== "x25519")
    throw Error("Invalid recipient");
  return Buffer.from(
    hkdfSync(
      "sha256",
      diffieHellman({ privateKey: privateKey(key), publicKey }),
      iv,
      format,
      32,
    ),
  );
}
function seal(office: string, pub: string, plaintext: string) {
  if (Buffer.byteLength(plaintext) > max) throw Error("Limit");
  const temp = pair(),
    iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret(temp.key, pub, iv), iv);
  cipher.setAAD(Buffer.from(JSON.stringify([format, office, pub, temp.pub])));
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([
    Buffer.from("COSBAK02"),
    Buffer.from(temp.pub, "base64"),
    iv,
    data,
    cipher.getAuthTag(),
  ]);
}
function unseal(office: string, key: string, data: Buffer) {
  if (
    data.length < 81 ||
    data.length > max + 80 ||
    data.subarray(0, 8).toString() !== "COSBAK02"
  )
    throw Error("Format");
  const pub = data.subarray(8, 52).toString("base64"),
    iv = data.subarray(52, 64);
  const dec = createDecipheriv("aes-256-gcm", secret(key, pub, iv), iv);
  dec.setAAD(
    Buffer.from(JSON.stringify([format, office, recipient(key), pub])),
  );
  dec.setAuthTag(data.subarray(-16));
  return JSON.parse(
    Buffer.concat([dec.update(data.subarray(64, -16)), dec.final()]).toString(),
  );
}
function manifest(records: Record<string, unknown[]>) {
  return Object.entries(records).map(([section, rows]) => ({
    section,
    count: rows.length,
    hash: digest(rows),
  }));
}
function collect(lab: Lab, o: Office, now: number) {
  const db = lab.db,
    template = lab.templates()[o];
  if (!template) throw Error("Missing company");
  const team = readRecords(db, o, {
    name: template.name,
    objective: template.job,
  });
  const projects = db
    .prepare("SELECT body FROM projects WHERE office=? ORDER BY id")
    .all(o)
    .map((row) => project.parse(JSON.parse(String(row.body))));
  const evidence = projects.flatMap((p) =>
    p.tickets.flatMap((t) =>
      t.output === undefined
        ? []
        : [{ project: p.id, ticket: t.id, hash: sha(t.output) }],
    ),
  );
  const notes = db
    .prepare(
      "SELECT k.id,k.source,k.text,k.at,l.expires FROM knowledge k LEFT JOIN knowledge_life l USING(office,id) WHERE k.office=? AND (l.expires IS NULL OR l.expires>?) ORDER BY k.id",
    )
    .all(o, now);
  const lessons = db
    .prepare(
      "SELECT id,employee,project,ticket,wording FROM project_lessons WHERE office=? AND ended IS NULL ORDER BY id",
    )
    .all(o);
  const messages = db
    .prepare(
      "SELECT id,person,question,reply,at FROM dialogue WHERE office=? ORDER BY id",
    )
    .all(o);
  const goals = db
    .prepare("SELECT body FROM company_goals WHERE office=? ORDER BY id")
    .all(o)
    .map((row) =>
      z
        .object({
          title: text,
          unit: text,
          baseline: z.number(),
          target: z.number(),
          review: text,
          id: text,
        })
        .parse(JSON.parse(String(row.body))),
    );
  return {
    goals,
    profile: [team.profile],
    employees: team.employees.map(({ active, ...person }) => ({
      ...person,
      retired: !active,
    })),
    departments: team.departments,
    reporting: team.reporting,
    notes,
    projects,
    evidence,
    lessons,
    messages,
  };
}
type Records = ReturnType<typeof collect>;
function verify(data: Records) {
  const people = new Set(data.employees.map((e) => e.id));
  if (!people.size || people.size !== data.employees.length)
    throw Error("Roster");
  for (const r of data.reporting)
    if (!people.has(r.id) || (r.lead && !people.has(r.lead)))
      throw Error("Reporting link");
  const outputs = data.projects.flatMap((p) =>
    p.tickets.flatMap((t) =>
      t.output === undefined
        ? []
        : [{ project: p.id, ticket: t.id, hash: sha(t.output) }],
    ),
  );
  if (digest(outputs) !== digest(data.evidence))
    throw Error("Evidence mismatch");
  for (const p of data.projects) {
    if (
      !people.has(p.manager) ||
      !people.has(p.actor) ||
      p.tickets.some((t) => !people.has(t.employee))
    )
      throw Error("Assignment link");
  }
  for (const x of data.lessons)
    if (
      !data.projects.some(
        (p) => p.id === x.project && p.tickets.some((t) => t.id === x.ticket),
      )
    )
      throw Error("Lesson link");
}
function isolated(data: Records) {
  verify(data);
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE records(section TEXT,seq INTEGER,body TEXT CHECK(json_valid(body)),PRIMARY KEY(section,seq));CREATE TABLE execution_holds(scope TEXT,held INTEGER);INSERT INTO execution_holds VALUES('*',1)",
    );
    const put = db.prepare("INSERT INTO records VALUES(?,?,?)");
    for (const [section, rows] of Object.entries(data))
      rows.forEach((row, i) => put.run(section, i, JSON.stringify(row)));
    db.exec("PRAGMA query_only=ON");
    if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok")
      throw Error("Integrity");
    const restored = Object.fromEntries(
      Object.keys(data).map((section) => [
        section,
        db
          .prepare("SELECT body FROM records WHERE section=? ORDER BY seq")
          .all(section)
          .map((row) => JSON.parse(String(row.body))),
      ]),
    );
    if (digest(manifest(restored)) !== digest(manifest(data)))
      throw Error("Count mismatch");
    return restored;
  } finally {
    db.close();
  }
}
export class Backups {
  constructor(private lab: Lab) {
    lab.db
      .exec(`CREATE TABLE IF NOT EXISTS backup_plan(office TEXT PRIMARY KEY,pub TEXT,due INTEGER,last INTEGER,failed INTEGER);
   CREATE TABLE IF NOT EXISTS backup_history(office TEXT,id TEXT,created INTEGER,recipient TEXT,verified INTEGER,duration INTEGER,PRIMARY KEY(office,id));
   CREATE TABLE IF NOT EXISTS backup_gap(office TEXT PRIMARY KEY,due INTEGER,resumed INTEGER,missed INTEGER);
   CREATE TABLE IF NOT EXISTS sealed_copies(office TEXT,id TEXT,created INTEGER,data BLOB,PRIMARY KEY(office,id));`);
  }
  private write(o: Office, pub: string, now: number, scheduled: boolean) {
    const db = this.lab.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (
        scheduled &&
        !db
          .prepare(
            "SELECT 1 FROM backup_plan WHERE office=? AND pub=? AND due<=?",
          )
          .get(o, pub, now)
      )
        throw Error("Plan changed");
      const records = collect(this.lab, o, now);
      verify(records);
      const json = JSON.stringify({
        format,
        office: o,
        at: now,
        manifest: manifest(records),
        records,
      });
      screenNote(json);
      const bytes = seal(o, pub, json),
        id = sha(bytes);
      db.prepare("INSERT INTO backup_history VALUES(?,?,?,?,NULL,NULL)").run(
        o,
        id,
        now,
        sha(pub),
      );
      if (scheduled) {
        const plan = db
          .prepare("SELECT due FROM backup_plan WHERE office=?")
          .get(o)!;
        const missed = Math.floor((now - Number(plan.due)) / day);
        if (missed > 0) {
          db.prepare(
            "INSERT OR REPLACE INTO backup_gap(office,due,resumed,missed) VALUES(?,?,?,?)",
          ).run(o, plan.due, now, missed);
        }
        db.prepare("INSERT INTO sealed_copies VALUES(?,?,?,?)").run(
          o,
          id,
          now,
          bytes,
        );
        db.prepare(
          "UPDATE backup_plan SET due=?,last=?,failed=NULL WHERE office=?",
        ).run(now + day, now, o);
        const weeks = new Set<number>();
        const rows = db
          .prepare(
            "SELECT id,created FROM sealed_copies WHERE office=? ORDER BY created DESC",
          )
          .all(o);
        for (const row of rows.slice(7)) {
          const week = Math.floor(Number(row.created) / (7 * day));
          if (weeks.has(week) || weeks.size >= 4)
            db.prepare("DELETE FROM sealed_copies WHERE office=? AND id=?").run(
              o,
              row.id,
            );
          else weeks.add(week);
        }
      }
      db.exec("COMMIT");
      return bytes;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  archiveLabel(o: Office, copy: Buffer) {
    const history = this.lab.db
      .prepare("SELECT recipient FROM backup_history WHERE office=? AND id=?")
      .get(o, sha(copy));
    return keyLabel(o, history?.recipient);
  }
  status(o: Office) {
    const db = this.lab.db;
    const plan = db
      .prepare("SELECT due,last,failed,pub FROM backup_plan WHERE office=?")
      .get(o);
    const active = plan ? sha(String(plan.pub)) : null;
    const drill = db
      .prepare(
        `SELECT created,verified,duration,recipient FROM backup_history
         WHERE office=? AND verified IS NOT NULL AND (? IS NULL OR recipient=?)
         ORDER BY verified DESC, created DESC LIMIT 1`,
      )
      .get(o, active, active);
    return {
      plan: plan && { due: plan.due, last: plan.last, failed: plan.failed, keyLabel: keyLabel(o, active) },
      drill: drill && { created: drill.created, verified: drill.verified, duration: drill.duration, keyLabel: keyLabel(o, drill.recipient) },
      gap: db
        .prepare("SELECT due,resumed,missed FROM backup_gap WHERE office=?")
        .get(o),
      copies: db
        .prepare(
          `SELECT c.id,c.created,length(c.data) AS size,h.verified,h.recipient FROM sealed_copies c
           LEFT JOIN backup_history h ON h.office=c.office AND h.id=c.id
           WHERE c.office=? ORDER BY c.created DESC`,
        )
        .all(o)
        .map(({id, created, size, verified, recipient}) => ({
          id, created, size, verified, keyLabel: keyLabel(o, recipient),
        })),
    };
  }
  tick(now = Date.now(), paused: (o: string) => boolean = () => false) {
    const db = this.lab.db;
    for (const row of db
      .prepare(
        "SELECT office,pub FROM backup_plan WHERE due<=? AND (failed IS NULL OR failed<=?)",
      )
      .all(now, now - 3600000)) {
      const office = String(row.office) as Office;
      if (paused(office)) continue;
      try {
        this.write(office, String(row.pub), now, true);
      } catch {
        db.prepare(
          "UPDATE backup_plan SET failed=? WHERE office=? AND pub=?",
        ).run(now, office, row.pub);
      }
    }
  }
  act(o: Office, raw: unknown, now = Date.now()) {
    const db = this.lab.db,
      op = input.parse(raw);
    if (!Object.hasOwn(this.lab.templates(), o)) throw Error("Company");
    if (op.op === "key") {
      const { key, pub } = pair();
      return { key, keyLabel: keyLabel(o, sha(pub)) };
    }
    if (op.op === "export") return this.write(o, recipient(op.key), now, false);
    if (op.op === "disable") {
      db.prepare("DELETE FROM backup_plan WHERE office=?").run(o);
      return this.status(o);
    }
    if (op.op === "enable") {
      const pub = recipient(op.key);
      if (
        !db
          .prepare(
            "SELECT 1 FROM backup_history WHERE office=? AND recipient=? AND verified IS NOT NULL",
          )
          .get(o, sha(pub))
      )
        throw Error("Verify before scheduling");
      db.prepare("INSERT INTO backup_plan VALUES(?,?,?,NULL,NULL)").run(
        o,
        pub,
        now,
      );
      return this.status(o);
    }
    if (op.op === "download") {
      const row = db
        .prepare("SELECT data FROM sealed_copies WHERE office=? AND id=?")
        .get(o, op.id);
      if (
        !row ||
        !(row.data instanceof Uint8Array) ||
        sha(Buffer.from(row.data)) !== op.id
      )
        throw Error("Unavailable");
      return Buffer.from(row.data);
    }
    const start = performance.now(),
      bytes = Buffer.from(op.file, "base64"),
      id = sha(bytes);
    const archive = unseal(o, op.key, bytes);
    if (
      archive.format !== format ||
      archive.office !== o ||
      digest(archive.manifest) !== digest(manifest(archive.records))
    )
      throw Error("Invalid snapshot");
    const history = db
      .prepare(
        "SELECT created FROM backup_history WHERE office=? AND id=? AND recipient=?",
      )
      .get(o, id, sha(recipient(op.key)));
    if (!history || history.created !== archive.at)
      return {
        quarantined: true,
        reason:
          "Missing original history. Keep the archive isolated for manual review.",
      };
    const records = archive.records as Records;
    verify(records);
    db.exec("BEGIN");
    let live: Records;
    try {
      live = collect(this.lab, o, now);
    } finally {
      db.exec("ROLLBACK");
    }
    if (op.op === "history") {
      if (
        now < archive.at ||
        !db
          .prepare(
            "SELECT 1 FROM backup_history WHERE office=? AND id=? AND verified IS NOT NULL",
          )
          .get(o, id)
      )
        throw Error("Test this copy first");
      const retained: Record<string, string[]> = {};
      for (const [section, rows] of Object.entries(records)) {
        const current = new Set(live[section as keyof Records].map(digest));
        retained[section] = rows
          .map(digest)
          .filter((hash) => current.has(hash));
      }
      const checkpoint = seal(
        o,
        recipient(op.key),
        JSON.stringify({
          format: "companyos-history/1",
          office: o,
          id,
          checked: now,
          retained,
        }),
      );
      return {
        history: checkpoint.toString("base64"),
        fingerprint: sha(checkpoint),
        keyLabel: keyLabel(o, sha(recipient(op.key))),
        checked: now,
      };
    }
    // Reconcile current authority and deletions. Recovered data never confers access.
    const before = manifest(records).reduce((n, r) => n + r.count, 0);
    for (const section of [
      "notes",
      "lessons",
      "messages",
      "projects",
      "goals",
    ] as const) {
      const current = new Set(live[section].map((row) => digest(row)));
      Object.assign(records, {
        [section]: records[section].filter((row) => current.has(digest(row))),
      });
    }
    records.evidence = records.evidence.filter((e) =>
      records.projects.some((p) => p.id === e.project),
    );
    records.lessons = records.lessons.filter((e) =>
      records.projects.some((p) => p.id === e.project),
    );
    records.employees = records.employees.map((p) => ({
      ...p,
      retired:
        p.retired || !live.employees.some((x) => x.id === p.id && !x.retired),
    }));
    const restored = isolated(records);
    const counts = manifest(restored);
    const report = {
      office: o,
      paused: true,
      grants: 0,
      created: archive.at,
      keyLabel: keyLabel(o, sha(recipient(op.key))),
      elapsed: Math.ceil(performance.now() - start),
      age: Math.max(0, now - archive.at),
      excluded: before - counts.reduce((n, r) => n + r.count, 0),
      counts,
    };
    db.prepare(
      "UPDATE backup_history SET verified=?,duration=? WHERE office=? AND id=?",
    ).run(now, report.elapsed, o, id);
    return op.op === "review"
      ? { ...report, quarantined: true, records: restored }
      : report;
  }
}

// Offline quarantine only. A public encryption key does not authenticate the
// writer. The owner must bring a trusted digest kept apart from these files.
export function recoverOffline(
  office: string,
  key: string,
  copy: Buffer,
  history: Buffer,
  fingerprint: string,
  now = Date.now(),
) {
  if (!/^[a-z0-9]+$/.test(office) || sha(history) !== fingerprint)
    throw Error("History mismatch");
  const proof = unseal(office, key, history);
  if (
    proof.format !== "companyos-history/1" ||
    proof.office !== office ||
    proof.id !== sha(copy) ||
    !Number.isSafeInteger(proof.checked) ||
    proof.checked > now
  )
    throw Error("Wrong checkpoint");
  const data = unseal(office, key, copy);
  if (
    data.format !== format ||
    data.office !== office ||
    !Number.isSafeInteger(data.at) ||
    data.at > proof.checked ||
    digest(data.manifest) !== digest(manifest(data.records))
  )
    throw Error("Invalid copy");
  const records: Records = data.records;
  verify(records);
  const total = manifest(records).reduce((sum, r) => sum + r.count, 0);
  for (const [section, rows] of Object.entries(records)) {
    const allow = new Set(proof.retained[section]);
    Object.assign(records, {
      [section]: rows.filter((row) => allow.has(digest(row))),
    });
  }
  records.employees = records.employees.filter((p) => !p.retired);
  const people = new Set(records.employees.map((p) => p.id));
  records.reporting = records.reporting.filter(
    (r) => people.has(r.id) && (!r.lead || people.has(r.lead)),
  );
  records.messages = records.messages.filter((m) =>
    people.has(String(m.person)),
  );
  records.notes = records.notes.filter(
    (n) => n.expires === null || Number(n.expires) > now,
  );
  records.projects = records.projects.filter(
    (p) =>
      people.has(p.manager) &&
      people.has(p.actor) &&
      p.tickets.every((t) => people.has(t.employee)),
  );
  const projects = new Set(records.projects.map((p) => p.id));
  records.evidence = records.evidence.filter((e) => projects.has(e.project));
  records.lessons = records.lessons.filter(
    (l) => projects.has(String(l.project)) && people.has(String(l.employee)),
  );
  const restored = isolated(records);
  const counts = manifest(restored);
  return {
    office,
    created: data.at,
    checked: proof.checked,
    historyAgeMs: now - proof.checked,
    warning:
      "Later deletions and access changes are unknown. Reconcile before reuse.",
    paused: true,
    quarantined: true,
    grants: 0,
    counts,
    excluded: total - counts.reduce((sum, r) => sum + r.count, 0),
    records: restored,
  };
}

// Historical rows never become runnable records. The new office ID is authenticated as well.
export function sealHistory(
  o: string,
  key: string,
  records: ReturnType<typeof recoverOffline>["records"],
) {
  return seal(
    o,
    recipient(key),
    JSON.stringify({ kind: "read-only/1", records }),
  );
}
export function historyPage(
  o: string,
  key: string,
  bytes: Buffer,
  section: string,
  offset: number,
) {
  const data = unseal(o, key, bytes);
  if (
    data.kind !== "read-only/1" ||
    !Object.hasOwn(data.records, section) ||
    !Array.isArray(data.records[section])
  )
    throw Error("History");
  const rows = data.records[section].filter(
    (row: { expires?: number | null }) =>
      section !== "notes" || row.expires == null || row.expires > Date.now(),
  );
  return {
    section,
    offset,
    total: rows.length,
    rows: rows.slice(offset, offset + 5),
  };
}
