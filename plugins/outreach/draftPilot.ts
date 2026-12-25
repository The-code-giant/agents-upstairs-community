import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { canonical } from "../../server/extensions/manifest.ts";
import type { Office } from "../../src/contracts.ts";

// Trusted host simulation only. No transport, credentials or live recipients.
const key = z.string().regex(/^[a-zA-Z0-9_-]{1,90}$/);
const email = z
  .email()
  .toLowerCase()
  .refine((x) => x.endsWith(".invalid"));
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const brief = z.strictObject({
  id: key,
  client: key,
  thread: key,
  kind: z.enum(["first", "followup", "reply"]),
  to: z.tuple([email]),
  cc: z.tuple([]),
  bcc: z.tuple([]),
  subject: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[^\r\n]+$/),
  body: z.string().min(1).max(4000),
  attachments: z.array(sha).max(10),
});
const mailbox = z.strictObject({
  account: key,
  defaultAlias: email,
  verified: z.array(email).max(30),
});
const policy = z.strictObject({
  client: key,
  address: email,
  consent: z.boolean(),
  suppressed: z.boolean(),
  history: z.enum(["unknown", "clear", "contacted", "replied"]),
  thread: key,
  override: z.strictObject({ alias: email, approved: z.boolean() }).optional(),
});
const digest = (x: unknown) =>
  createHash("sha256").update(canonical(x)).digest("hex");
export type PilotDraft = z.infer<typeof brief>;
export class DraftPilot {
  constructor(
    private db: DatabaseSync,
    private office: Office,
    private eligible: (employee: string) => boolean,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS pilot_policy(office TEXT,kind TEXT,id TEXT,stamp TEXT,body TEXT,PRIMARY KEY(office,kind,id));
 CREATE TABLE IF NOT EXISTS pilot_queue(office TEXT,id TEXT,employee TEXT,contact TEXT,kind TEXT,body TEXT,digest TEXT,receipt TEXT,state TEXT,PRIMARY KEY(office,id));
 CREATE UNIQUE INDEX IF NOT EXISTS pilot_first ON pilot_queue(office,contact) WHERE kind='first' AND state IN ('unknown','confirmed');`);
  }
  private transaction<T>(fn: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  private set(kind: string, id: string, value: unknown) {
    this.db
      .prepare("INSERT OR REPLACE INTO pilot_policy VALUES(?,?,?,?,?)")
      .run(this.office, kind, key.parse(id), randomUUID(), canonical(value));
  }
  configure(value: unknown) {
    this.set("mail", "sender", mailbox.parse(value));
  }
  contact(value: unknown) {
    const data = policy.parse(value);
    this.set("contact", data.client, data);
  }
  grant(employee: string, enabled: boolean) {
    this.set("grant", employee, z.boolean().parse(enabled));
  }
  private read(kind: string, id: string) {
    const row = this.db
      .prepare(
        "SELECT stamp,body FROM pilot_policy WHERE office=? AND kind=? AND id=?",
      )
      .get(this.office, kind, id);
    if (!row) throw Error("Missing policy");
    return { stamp: String(row.stamp), data: JSON.parse(String(row.body)) };
  }
  private envelope(employee: string, draft: PilotDraft) {
    const grant = this.read("grant", employee);
    if (grant.data !== true || !this.eligible(employee))
      throw Error("Draft permission required");
    const source = this.read("mail", "sender"),
      record = this.read("contact", draft.client);
    const sender = mailbox.parse(source.data),
      client = policy.parse(record.data);
    const alias = client.override?.alias ?? sender.defaultAlias;
    if (client.override?.approved === false || !sender.verified.includes(alias))
      throw Error("Sender unavailable");
    if (
      client.suppressed ||
      !client.consent ||
      client.address !== draft.to[0] ||
      draft.thread !== client.thread ||
      client.history !==
        ({ first: "clear", followup: "contacted", reply: "replied" } as const)[
          draft.kind
        ]
    )
      throw Error("Contact not eligible");
    if (
      this.db
        .prepare(
          "SELECT 1 FROM pilot_queue WHERE office=? AND contact=? AND (state='unknown' OR (state='confirmed' AND kind='first' AND ?='first'))",
        )
        .get(this.office, client.address, draft.kind)
    )
      throw Error("Check contact history");
    return {
      office: this.office,
      employee,
      grant: grant.stamp,
      policy: record.stamp,
      mailbox: source.stamp,
      account: sender.account,
      alias,
      draft,
    };
  }
  stage(employee: string, input: unknown) {
    const draft = brief.parse(input);
    return this.transaction(() => {
      const envelope = this.envelope(employee, draft);
      const hash = digest(envelope);
      const prior = this.db
        .prepare("SELECT digest,state FROM pilot_queue WHERE office=? AND id=?")
        .get(this.office, draft.id);
      if (prior) {
        if (prior.digest !== hash || prior.state !== "review")
          throw Error("Draft changed or already processed");
      } else
        this.db
          .prepare(
            "INSERT INTO pilot_queue VALUES(?,?,?,?,?,?,?,NULL,'review')",
          )
          .run(
            this.office,
            draft.id,
            employee,
            draft.to[0],
            draft.kind,
            canonical(draft),
            hash,
          );
      return { draft, alias: envelope.alias, account: envelope.account, hash };
    });
  }
  private transition(id: string, hash: string, receipt?: string) {
    return this.transaction(() => {
      const row = this.db
        .prepare(
          "SELECT * FROM pilot_queue WHERE office=? AND id=? AND digest=?",
        )
        .get(this.office, key.parse(id), sha.parse(hash));
      const approving = receipt === undefined;
      if (
        !row ||
        row.state !== (approving ? "review" : "approved") ||
        (!approving && row.receipt !== receipt)
      )
        throw Error("Stale decision");
      const draft = brief.parse(JSON.parse(String(row.body)));
      if (digest(this.envelope(String(row.employee), draft)) !== hash)
        throw Error("Re-review required");
      const next = randomUUID();
      this.db
        .prepare(
          "UPDATE pilot_queue SET state=?,receipt=? WHERE office=? AND id=?",
        )
        .run(approving ? "approved" : "unknown", next, this.office, id);
      return next;
    });
  }
  approve(id: string, hash: string) {
    return this.transition(id, hash);
  }
  reserve(id: string, hash: string, receipt: string) {
    return this.transition(id, hash, z.uuid().parse(receipt));
  }
  reconcile(
    id: string,
    receipt: string,
    outcome: "confirmed" | "not_delivered",
  ) {
    const status = z.enum(["confirmed", "not_delivered"]).parse(outcome);
    if (
      !this.db
        .prepare(
          "UPDATE pilot_queue SET state=? WHERE office=? AND id=? AND state='unknown' AND receipt=?",
        )
        .run(status, this.office, id, receipt).changes
    )
      throw Error("No matching reconciliation");
  }
}
