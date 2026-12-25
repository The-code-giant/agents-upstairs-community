import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { canonical } from "../../server/extensions/manifest.ts";
import type { Runner } from "../../server/runtime/runner.ts";
import type { Office } from "../../src/contracts.ts";
import type { SalesPlaybook } from "../sales/salesPlaybook.ts";
import { ContactDirectory } from "../prospects/contactEvidence.ts";
import { candidateRows } from "../prospects/prospects.ts";
import {
  getPolicy,
  checkPolicy,
  contentIssues,
  deliveryWindow,
  recipientTime,
  type MessageKind,
  type MailPolicy,
} from "./mailPolicy.ts";
const hash = (x: unknown) =>
  createHash("sha256").update(canonical(x)).digest("hex");
const base = { domain: z.hostname() },
  id = z.string().uuid(),
  revision = z.union([id, z.literal("")]),
  decision = { ...base, revision: id, confirm: z.literal(true) };
const schema = z.discriminatedUnion("kind", [
  z.strictObject({ ...base, kind: z.literal("view") }),
  z.strictObject({
    ...base,
    kind: z.literal("save"),
    revision,
    source: z.string().length(64),
    subject: z.string().max(160),
    body: z.string().max(4000),
    after: z.number().safe().int().nullable(),
  }),
  z.strictObject({
    ...decision,
    kind: z.literal("approve"),
    digest: z.string().length(64),
  }),
  z.strictObject({ ...decision, kind: z.literal("defer") }),
  z.strictObject({ ...decision, kind: z.literal("decline") }),
  z.strictObject({
    ...decision,
    kind: z.literal("exercise"),
    digest: z.string().length(64),
  }),
  z.strictObject({ ...decision, kind: z.literal("reconcile"), receipt: id }),
]);
type Draft = {
  version?: string;
  revision: string;
  event: string;
  source: string;
  subject: string;
  body: string;
  after: number;
  at: number;
  state:
    | "review"
    | "approved"
    | "declined"
    | "deferred"
    | "invalidated"
    | "unknown"
    | "confirmed"
    | "not_delivered";
  digest?: string;
  expires?: number;
  receipt?: string;
  destination?: string;
  kind: MessageKind;
};
type Policy = (o: Office, d: string) => MailPolicy | null;
type Exercise = (
  receipt: string,
  op: "reserve" | "check",
  envelope?: Readonly<Record<string, unknown>>,
) => "confirmed" | "not_delivered" | "unknown";
export class MailDesk {
  constructor(
    private r: Runner,
    private book: SalesPlaybook,
    private now = Date.now,
    private policy?: Policy,
    private fake?: Exercise,
  ) {
    r.db
      .exec(`CREATE TABLE IF NOT EXISTS message_desk(office TEXT,domain TEXT,body TEXT,PRIMARY KEY(office,domain));
 CREATE TABLE IF NOT EXISTS sample_receipts(office TEXT,event TEXT,receipt TEXT UNIQUE,digest TEXT,PRIMARY KEY(office,event));
 CREATE TABLE IF NOT EXISTS message_log(office TEXT,domainHash TEXT,revision TEXT,at INTEGER,state TEXT,digest TEXT);`);
  }
  private get(o: Office, domain: string): Draft | undefined {
    const row = this.r.db
      .prepare("SELECT body FROM message_desk WHERE office=? AND domain=?")
      .get(o, domain);
    return row ? JSON.parse(String(row.body)) : undefined;
  }
  private put(o: Office, domain: string, d: Draft) {
    const db = this.r.db;
    db.prepare("INSERT OR REPLACE INTO message_desk VALUES(?,?,?)").run(
      o,
      domain,
      JSON.stringify(d),
    );
    db.prepare("INSERT INTO message_log VALUES(?,?,?,?,?,?)").run(
      o,
      hash(domain),
      d.revision,
      this.now(),
      d.state,
      d.digest ?? hash(d),
    );
  }
  private read(o: Office, domain: string) {
    const db = this.r.db,
      now = this.now(),
      sample = this.r.lab.examples;
    if (!db.prepare("SELECT 1 FROM sales_grant WHERE office=?").get(o))
      throw Error();
    const row = candidateRows(db, o, domain)[0];
    if (!row) throw Error();
    const saved = this.get(o, domain),
      h = this.r.holds.state(o);
    const kind: MessageKind =
      row.history === "replied"
        ? "reply"
        : row.history === "contacted"
          ? "followup"
          : "first";
    const policy = this.policy
      ? this.policy(o, domain)
      : getPolicy(o, domain, sample);
    if (sample && !this.policy && policy)
      policy.history = row.history === "suppressed" ? "unknown" : row.history;
    const event = hash([
      o,
      domain,
      kind,
      kind === "reply"
        ? row.sale.reply?.reference
        : kind === "followup"
          ? row.sale.contact?.reference
          : "first",
    ]);

    const p =
      policy?.domain === domain &&
      policy.office === o &&
      policy.granted &&
      policy.validUntil > now
        ? policy
        : null;
    const directory = new ContactDirectory(sample, undefined, o);
    const reviewed = kind === "first" ? directory.review(db, o, row) : null;
    const contact = reviewed
      ? reviewed.choices.find((x) => x.token && x.token === reviewed.approved)
      : p && directory.verifiedForThread(o, row, p.recipient);
    const draft =
      kind === "first" && row.history === "clear" && !h.held
        ? this.book.keptDraft(o, domain)
        : null;
    const blocks: string[] = [];
    if (h.held)
      blocks.push(
        "Work is paused. Earlier approvals cannot be used after resume.",
      );
    if (row.history === "suppressed" || row.history === "unknown")
      blocks.push("Check suppression and contact history.");
    if (!contact) blocks.push("Current verified contact evidence is required.");
    if (kind === "first" && !draft)
      blocks.push("Keep a current first draft in Sales specialists.");
    if (
      kind === "reply" &&
      (!row.pending ||
        !row.sale.reply ||
        !row.sale.category ||
        row.sale.category === "Opt-out")
    )
      blocks.push("Review the incoming reply before preparing a response.");
    if (kind === "followup" && !row.sale.contact)
      blocks.push("Record the earlier contact first.");
    const hold = checkPolicy(p, o, domain, contact?.email ?? "", kind, now);
    if (hold) blocks.push(hold);
    const source = hash([
      o,
      domain,
      kind,
      sample,
      p,
      row.sale.revision,
      row.history,
      contact,
      directory.review(db, o, row).revision,
      draft,
      h.revision,
    ]);
    const destination = p
      ? hash([o, domain, p.account, p.lead, p.thread, p.recipient])
      : undefined;
    const canReconcile =
      sample &&
      !h.held &&
      !!destination &&
      saved?.state === "unknown" &&
      saved.destination === destination;
    if (saved?.state === "unknown" && !canReconcile)
      blocks.push(
        "Resume the office and restore access to the original CRM record to check this receipt.",
      );
    const same = saved?.source === source;
    const confirmed =
      sample &&
      !!db
        .prepare("SELECT 1 FROM sample_receipts WHERE office=? AND event=?")
        .get(o, event);
    const fixed =
      saved?.state === "unknown" ||
      (saved?.state === "confirmed" && saved.event === event);
    if (confirmed && !fixed)
      blocks.push("A receipt already exists for this event.");
    if (fixed)
      blocks.push(
        saved.state === "unknown"
          ? "Check the CRM receipt before any retry."
          : "This sample handoff was confirmed. No duplicate is allowed.",
      );
    const canEdit = !blocks.length;
    const subject = same ? saved.subject : (draft?.subject ?? ""),
      body = same ? saved.body : (draft?.body ?? "");
    const after = same ? saved.after : now;
    const slot = deliveryWindow(
      p?.zone ?? null,
      p?.zoneConfirmed ?? false,
      after,
    );
    const current = deliveryWindow(
      p?.zone ?? null,
      p?.zoneConfirmed ?? false,
      now,
    );
    if (!slot || !current)
      blocks.push("Confirm the recipient’s time zone in the CRM.");
    if (
      slot &&
      same &&
      saved.state === "review" &&
      slot.at <= now &&
      (!current?.open || now - slot.at >= 900000)
    )
      blocks.push("Time has passed. Update the review time.");
    if (slot && p && slot.at >= p.validUntil)
      blocks.push("Refresh CRM evidence for the requested time.");
    if (
      !same ||
      saved.state === "declined" ||
      saved.state === "deferred" ||
      saved.state === "invalidated" ||
      saved.state === "not_delivered"
    )
      blocks.push("Save the exact text and timing for review.");
    blocks.push(...contentIssues(subject, body));
    const sender = p?.override?.alias ?? p?.defaultAlias;
    const version = same ? (saved.version ?? saved.revision) : null;
    const approvalUntil = slot && p ? Math.min(slot.until, p.validUntil) : null;
    const envelope = {
      version,
      event,
      approvalUntil,
      office: o,
      kind,
      domain,
      source,
      account: p?.account,
      alias: sender,
      thread: p?.thread,
      to: [contact?.email],
      cc: [],
      bcc: [],
      attachments: [],
      subject,
      body,
      after,
      slot: slot?.at,
    };
    const digest = hash(envelope);
    const valid =
      same &&
      saved.state === "approved" &&
      saved.digest === digest &&
      saved.expires === approvalUntil &&
      !!saved.expires &&
      saved.expires > now;
    if (same && saved.state === "approved" && !valid)
      blocks.push("Approval expired. Save and review again.");
    const due = !!slot && slot.at <= now && !!current?.open;
    const allowed = !!p && !!contact && !hold;
    return {
      sample,
      event,
      domain,
      kind,
      revision: saved?.revision ?? "",
      version,
      approvalUntil,
      cutoffLabel:
        approvalUntil && slot ? recipientTime(approvalUntil, slot.zone) : null,
      state: fixed
        ? saved.state
        : !saved
          ? "new"
          : !same
            ? "stale"
            : saved.state,
      source,
      envelope: allowed ? envelope : undefined,
      digest,
      subject,
      body,
      after,
      slot,
      current,
      now,
      blocks,
      canEdit,
      canApprove: !blocks.length && same && saved.state === "review",
      approved: !!valid && !blocks.length,
      canReconcile,
      destination,
      canExercise: !!valid && !blocks.length && sample && due,
      receipt: saved?.receipt,
      expires: valid ? saved.expires : null,
      account: allowed ? p.account : null,
      alias: allowed ? sender : null,
      override: allowed && !!p.override,
      thread: allowed ? p.thread : null,
      to: allowed ? contact.email : null,
      signal: row.signal,
      observed: row.observed,
      evidence: row.source,
      archived:
        !same && saved && allowed && canEdit
          ? { subject: saved.subject, body: saved.body, at: saved.at }
          : null,
      author: draft?.author ?? "Owner",
      fit: draft?.fit,
      offer: draft?.offer,
    };
  }
  run(o: Office, input: unknown) {
    const cmd = schema.parse(input),
      domain = cmd.domain,
      db = this.r.db;
    const transaction = <T>(fn: () => T) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    };
    const action = transaction(() => {
      const v = this.read(o, domain);
      const prior = this.get(o, domain);
      // Persist an observed invalidation even if the command itself is stale.
      // Unknown receipts must remain locked for reconciliation.
      if (prior?.state === "approved" && !v.approved) {
        this.put(o, domain, {
          ...prior,
          revision: randomUUID(),
          state: "invalidated",
          digest: undefined,
          expires: undefined,
        });
        return cmd.kind === "view" ? null : ("invalidated" as const);
      }
      if (cmd.kind === "view") return null;
      if (v.revision !== cmd.revision) throw Error();
      const now = this.now(),
        revision = randomUUID();
      if (cmd.kind === "reconcile") {
        if (
          !v.canReconcile ||
          prior?.state !== "unknown" ||
          prior.receipt !== cmd.receipt
        )
          throw Error();
        return { op: "check" as const, receipt: cmd.receipt, source: v.source };
      }
      if (cmd.kind === "exercise") {
        if (
          !v.canExercise ||
          !v.approvalUntil ||
          now >= v.approvalUntil ||
          !prior ||
          cmd.digest !== v.digest ||
          !v.to?.endsWith(".invalid") ||
          !v.alias?.endsWith(".invalid")
        )
          throw Error();
        const receipt = randomUUID();
        // The local simulator commits its receipt and pending state atomically.
        if (!this.fake)
          db.prepare("INSERT INTO sample_receipts VALUES(?,?,?,?)").run(
            o,
            v.event,
            receipt,
            v.digest,
          );
        this.put(o, domain, {
          ...prior,
          revision,
          state: "unknown",
          receipt,
          destination: v.destination,
        });
        return {
          op: "reserve" as const,
          receipt,
          envelope: v.envelope,
          source: v.source,
        };
      }
      if (!v.canEdit) throw Error();
      if (cmd.kind === "save") {
        if (
          cmd.source !== v.source ||
          contentIssues(cmd.subject, cmd.body).length
        )
          throw Error();
        const after = cmd.after ?? now;
        if (after < now || after > now + 7 * 86400000) throw Error();
        this.put(o, domain, {
          revision,
          version: revision,
          event: v.event,
          subject: cmd.subject,
          body: cmd.body.replaceAll("\r\n", "\n"),
          source: v.source,
          kind: v.kind,
          state: "review",
          at: now,
          after,
        });
      } else {
        if (!prior || prior.source !== v.source) throw Error();
        if (cmd.kind === "approve") {
          if (
            !v.canApprove ||
            !v.approvalUntil ||
            now >= v.approvalUntil ||
            v.digest !== cmd.digest
          )
            throw Error();
          this.put(o, domain, {
            ...prior,
            revision,
            version: prior.version ?? prior.revision,
            state: "approved",
            digest: v.digest,
            expires: v.approvalUntil,
          });
        } else
          this.put(o, domain, {
            ...prior,
            revision,
            state: cmd.kind === "defer" ? "deferred" : "declined",
            digest: undefined,
            expires: undefined,
          });
      }
      return null;
    });
    if (action === "invalidated") throw Error("Approval expired or changed");
    if (action) {
      let outcome: ReturnType<Exercise> = "unknown";
      try {
        const d = this.get(o, domain);
        if (!d || d.receipt !== action.receipt || !d.digest) throw Error();
        if (this.fake)
          outcome = this.fake(action.receipt, action.op, action.envelope);
        else {
          if (
            db
              .prepare(
                "SELECT 1 FROM sample_receipts WHERE office=? AND event=? AND receipt=? AND digest=?",
              )
              .get(o, d.event, action.receipt, d.digest)
          )
            outcome = "confirmed";
        }
      } catch {}
      if (outcome === "confirmed" || outcome === "not_delivered")
        transaction(() => {
          const current = this.get(o, domain);
          if (
            current?.state !== "unknown" ||
            current.receipt !== action.receipt
          )
            throw Error();
          const fresh = this.read(o, domain);
          if (!fresh.canReconcile || fresh.source !== action.source) return;
          this.put(o, domain, {
            ...current,
            revision: randomUUID(),
            state: outcome as "confirmed" | "not_delivered",
          });
        });
    }
    return this.read(o, domain);
  }
}
