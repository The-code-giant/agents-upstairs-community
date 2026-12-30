import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import type { GoogleTools } from "./googleTools.ts";
import type { CompanyToolsView } from "./companyTools.ts";
import { screenNote } from "../workspace/vault.ts";
import { publishedInboxes } from "./prospectResearch.ts";

const envelope = z.strictObject({
  op: z.literal("outbox"),
  id: z.string().uuid(),
});
const command = z.union([
  envelope.extend({ action: z.enum(["check", "hold"]) }),
  envelope.extend({
    action: z.literal("send"),
    approval: z.string().length(64),
    eligible: z.literal(true),
  }),
]);
const draft = z.object({
  domain: z.string().max(253),
  subject: z
    .string()
    .trim()
    .regex(/^[ -~]{1,150}$/)
    .refine((x) => !x.includes("=?")),
  body: z
    .string()
    .trim()
    .min(10)
    .max(3500)
    .refine((s) => !/[\p{Cf}\x00-\x09\x0b-\x1f\x7f]/u.test(s)),
  followUp: z.boolean().default(false),
});
type Message = z.infer<typeof draft> & {
  id: string;
  manager: string;
  to: string;
  state: "Draft" | "Sent" | "Unknown" | "Reply detected" | "Bounce detected";
  sender?: string;
  threadId?: string;
  messageId?: string;
  checked?: number;
  replyChecked?: number;
  attempted?: number;
  authorized?: string;
  project?: string;
  conflict?: boolean;
  policyId?: string;
};
const policyInput = z.strictObject({
  subject: draft.shape.subject,
  body: draft.shape.body,
  followUpBody: draft.shape.body,
});
type StandingPolicy = z.infer<typeof policyInput> & {
  manager: string;
  sender: string;
  id: string;
};
type Mailbox = NonNullable<ReturnType<GoogleTools["crmMailbox"]>>;
type Lookup = (o: Office, m: string, to: string) => Mailbox | undefined;
export type OutboxView = Omit<Message, "authorized" | "state"> & {
  state: string;
  blocked?: string;
  approval?: string;
};
const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");

export type HeaderEntry = { name: string; value: string };

export function classifyInboundMessage(
  headers: ReadonlyArray<HeaderEntry>,
): "reply" | "bounce" {
  const map = new Map<string, string>();
  for (const h of headers) {
    const key = h.name.trim().toLowerCase();
    const val = h.value.trim();
    if (key && val) map.set(key, map.has(key) ? `${map.get(key)}; ${val}` : val);
  }
  const failedRecipients = map.get("x-failed-recipients") ?? "";
  if (failedRecipients.length > 0) return "bounce";

  const from = map.get("from") ?? "";
  if (
    from === "<>" ||
    /\b(?:mailer-daemon|postmaster|mail delivery subsystem)\b/i.test(from)
  ) {
    return "bounce";
  }

  const autoSubmitted = map.get("auto-submitted") ?? "";
  if (/^auto-(?:replied|generated|notified)\b/i.test(autoSubmitted)) {
    return "bounce";
  }

  const contentType = map.get("content-type") ?? "";
  if (
    /multipart\/report/i.test(contentType) &&
    /report-type\s*=\s*"?delivery-status"?/i.test(contentType)
  ) {
    return "bounce";
  }

  const subject = map.get("subject") ?? "";
  if (
    /^(?:undeliverable|delivery status notification|mail delivery failed|returned mail|failure notice)\b/i.test(
      subject,
    )
  ) {
    return "bounce";
  }

  return "reply";
}

export function classifyThreadOutcome(
  thread: ReadonlyArray<{
    labelIds: ReadonlyArray<string>;
    payload?: { headers?: ReadonlyArray<HeaderEntry> };
  }>,
): "Sent" | "Reply detected" | "Bounce detected" {
  const inbound = thread.filter((x) => !x.labelIds.includes("SENT"));
  if (inbound.length === 0) return "Sent";
  const hasHumanReply = inbound.some(
    (msg) => classifyInboundMessage(msg.payload?.headers ?? []) === "reply",
  );
  return hasHumanReply ? "Reply detected" : "Bounce detected";
}
const rfcId = (m: Message) => m.id + "@" + m.sender!.split("@")[1];
function mime(m: Message, parent?: string) {
  const body = Buffer.from(m.body.replace(/\n/g, "\r\n"))
    .toString("base64")
    .match(/.{1,76}/g)!
    .join("\r\n");
  const data = [
    "From: " + m.sender,
    "To: " + m.to,
    "Subject: " + m.subject,
    "Message-ID: <" + rfcId(m) + ">",
    "Date: " + new Date(m.attempted!).toUTCString(),
    ...(parent ? ["References: " + parent, "In-Reply-To: " + parent] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    body,
    "",
  ].join("\r\n");
  return Buffer.from(data).toString("base64url");
}
function addresses(v: CompanyToolsView, domain: string) {
  if (!v.research?.enabled || !v.leads.some((l) => l.domain === domain))
    return [];
  return [
    ...new Set(
      v.research.results
        .filter(
          (x) =>
            x.domain === domain &&
            x.status === "read" &&
            v.research!.pages.includes(x.url),
        )
        .flatMap((x) => publishedInboxes(x.emails, domain)),
    ),
  ];
}
export class CrmOutbox {
  constructor(
    private db: DatabaseSync,
    private current: (o: Office) => CompanyToolsView,
    private lookup: Lookup,
    private now = Date.now,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS crm_outbox(office TEXT,id TEXT,domain TEXT,step INTEGER,body TEXT NOT NULL,PRIMARY KEY(office,id),UNIQUE(office,domain,step));
 CREATE UNIQUE INDEX IF NOT EXISTS crm_sender_attempt ON crm_outbox(lower(json_extract(body,'$.sender')),lower(json_extract(body,'$.to')),step) WHERE json_extract(body,'$.sender') IS NOT NULL;
 CREATE TABLE IF NOT EXISTS crm_suppression(office TEXT,domain TEXT,PRIMARY KEY(office,domain));
 CREATE TABLE IF NOT EXISTS crm_outbox_policy(office TEXT PRIMARY KEY, body TEXT NOT NULL);`);
  }
  policy(o: Office): StandingPolicy | undefined {
    const row = this.db
      .prepare("SELECT body FROM crm_outbox_policy WHERE office=?")
      .get(o);
    return row ? JSON.parse(String(row.body)) : undefined;
  }
  setPolicy(o: Office, manager: string, sender: string, raw: unknown) {
    const data = policyInput.parse(raw);
    screenNote(data.subject + " " + data.body + " " + data.followUpBody);
    if (
      !this.current(o).createdBy ||
      this.current(o).manager !== manager ||
      !/^[^@\s]+@[^@\s]+$/.test(sender)
    )
      throw Error("Invalid policy");
    const policy: StandingPolicy = {
      ...data,
      manager,
      sender: sender.toLowerCase(),
      id: randomUUID(),
    };
    this.db
      .prepare(
        "INSERT INTO crm_outbox_policy VALUES(?,?) ON CONFLICT(office) DO UPDATE SET body=excluded.body",
      )
      .run(o, JSON.stringify(policy));
    return policy;
  }
  revokePolicy(o: Office) {
    this.db.prepare("DELETE FROM crm_outbox_policy WHERE office=?").run(o);
  }
  async runPolicy(o: Office, manager: string, check: () => void) {
    const policy = this.policy(o);
    if (!policy || policy.manager !== manager)
      throw Error("No standing policy");
    const guard = () => {
      check();
      if (
        this.policy(o)?.id !== policy.id ||
        this.current(o).manager !== manager
      )
        throw Error("Policy changed");
    };
    guard();
    let sent = 0,
      checked = 0;
    for (const initial of this.all(o).filter(
      (x) => x.manager === manager && !x.followUp,
    )) {
      guard();
      const v = this.current(o);
      const evidence = v.research?.results.some(
        (x) =>
          x.domain === initial.domain &&
          x.status === "read" &&
          v.research!.pages.includes(x.url) &&
          x.partnershipInquiry === true &&
          x.mx === true &&
          x.emails.includes(initial.to) &&
          this.now() >= x.checked &&
          this.now() - x.checked < 86400000,
      );
      if (
        !evidence ||
        !/^(partners|partnerships)@/i.test(initial.to) ||
        !v.leads.some(
          (x) => x.domain === initial.domain && x.stage === "Qualified",
        ) ||
        this.lookup(o, manager, initial.to)?.sender.toLowerCase() !==
          policy.sender
      )
        continue;
      const eligibleGuard = () => {
        guard();
        const latest = this.current(o);
        if (
          !latest.research?.results.some(
            (x) =>
              x.domain === initial.domain &&
              x.status === "read" &&
              latest.research!.pages.includes(x.url) &&
              x.partnershipInquiry === true &&
              x.mx === true &&
              x.emails.includes(initial.to) &&
              this.now() >= x.checked &&
              this.now() - x.checked < 86400000,
          ) ||
          !latest.leads.some(
            (x) => x.domain === initial.domain && x.stage === "Qualified",
          ) ||
          this.lookup(o, manager, initial.to)?.sender.toLowerCase() !==
            policy.sender
        )
          throw Error("Eligibility changed");
      };
      if (initial.state === "Sent") {
        try {
          await this.act(
            o,
            { op: "outbox", id: initial.id, action: "check" },
            eligibleGuard,
          );
          checked++;
        } catch {
          continue;
        }
      }
      guard();
      const first = this.all(o).find((x) => x.id === initial.id)!;
      if (
        first.state === "Sent" &&
        first.policyId === policy.id &&
        this.now() - (first.attempted ?? this.now()) >= 72 * 3600000
      ) {
        this.queue(o, manager, {
          domain: first.domain,
          subject: policy.subject,
          body: policy.followUpBody,
          followUp: true,
        });
      }
      const candidate =
        first.state === "Draft"
          ? first
          : first.state === "Sent" && first.policyId === policy.id
            ? this.all(o).find((x) => x.domain === first.domain && x.followUp)
            : undefined;
      if (!candidate || candidate.state !== "Draft" || candidate.conflict)
        continue;
      const updated = {
        ...candidate,
        policyId: policy.id,
        subject: candidate.followUp ? first.subject : policy.subject,
        body: candidate.followUp ? policy.followUpBody : policy.body,
      };
      this.save(o, candidate, updated);
      guard();
      const view = this.view(o, this.current(o)).find(
        (x) => x.id === updated.id,
      );
      if (!view?.approval || view.sender?.toLowerCase() !== policy.sender)
        continue;
      try {
        await this.act(
          o,
          {
            op: "outbox",
            id: updated.id,
            action: "send",
            approval: view.approval,
            eligible: true,
          },
          eligibleGuard,
        );
        if (this.all(o).find((x) => x.id === updated.id)?.state === "Sent")
          sent++;
      } catch {
        /* Unknown attempts remain for manual reconciliation. */
      }
    }
    return { sent, checked };
  }
  private all(o: Office): Message[] {
    return this.db
      .prepare("SELECT body FROM crm_outbox WHERE office=? ORDER BY rowid")
      .all(o)
      .map((x) => JSON.parse(String(x.body)));
  }
  private held(o: Office, domain: string) {
    return !!this.db
      .prepare("SELECT 1 FROM crm_suppression WHERE office=? AND domain=?")
      .get(o, domain);
  }
  private save(o: Office, old: Message, next: Message) {
    const r = this.db
      .prepare(
        "UPDATE crm_outbox SET body=? WHERE office=? AND id=? AND body=?",
      )
      .run(JSON.stringify(next), o, old.id, JSON.stringify(old));
    if (!r.changes) throw Error("Message changed");
  }
  queue(o: Office, manager: string, raw: unknown, project?: string) {
    const result = draft.safeParse(raw);
    if (!result.success) return false;
    try {
      screenNote(result.data.body + " " + result.data.subject);
    } catch {
      return false;
    }
    const d = result.data,
      v = this.current(o),
      targets = addresses(v, d.domain);
    if (
      !v.createdBy ||
      v.manager !== manager ||
      targets.length !== 1 ||
      this.held(o, d.domain) ||
      !v.leads.some(
        (l) =>
          l.domain === d.domain && ["Research", "Qualified"].includes(l.stage),
      )
    )
      return false;
    const first = this.all(o).find((m) => m.domain === d.domain && !m.followUp);
    if (
      d.followUp &&
      (!first ||
        first.state === "Reply detected" ||
        first.state === "Bounce detected" ||
        first.to !== targets[0])
    )
      return false;
    const m: Message = {
      ...d,
      project,
      id: randomUUID(),
      manager,
      to: targets[0],
      state: "Draft",
      subject: d.followUp ? first!.subject : d.subject,
    };
    return !!this.db
      .prepare("INSERT OR IGNORE INTO crm_outbox VALUES(?,?,?,?,?)")
      .run(o, m.id, m.domain, Number(m.followUp), JSON.stringify(m)).changes;
  }
  private describe(
    o: Office,
    m: Message,
    all: Message[],
    v: CompanyToolsView,
  ): OutboxView {
    const { authorized, ...out } = m;
    if (this.held(o, m.domain))
      return { ...out, state: "Held", blocked: "This business is suppressed." };
    if (m.state !== "Draft") return out;
    const first = m.followUp
      ? all.find((x) => x.domain === m.domain && !x.followUp)
      : undefined;
    const mail = this.lookup(o, m.manager, m.to);
    const targets = addresses(v, m.domain);
    const blocked =
      v.manager !== m.manager ||
      !v.createdBy ||
      targets.length !== 1 ||
      targets[0] !== m.to
        ? "Check CRM access and published address."
        : !v.research?.results.some(
              (x) =>
                x.domain === m.domain &&
                v.research!.pages.includes(x.url) &&
                x.status === "read" &&
                x.mx === true &&
                x.emails.includes(m.to) &&
                this.now() - x.checked < 86400000 &&
                this.now() >= x.checked,
            )
          ? "Refresh public address and routing evidence."
          : !v.leads.some(
                (l) => l.domain === m.domain && l.stage === "Qualified",
              )
            ? "Verify eligibility and qualify the lead in Local CRM."
            : !mail
              ? "Connect sender and correspondence check for the same Google account and manager."
              : m.conflict
                ? "Prior correspondence found. Review manually."
                : m.followUp &&
                    (!first ||
                      first.state !== "Sent" ||
                      first.sender !== mail.sender ||
                      !first.threadId ||
                      !first.messageId ||
                      first.to !== m.to)
                  ? "Initial send and matching thread required. Replies stop follow-ups."
                  : first &&
                      this.now() - (first.attempted ?? this.now()) <
                        72 * 3600000
                    ? "Wait at least 72 hours after the first send."
                    : undefined;
    return {
      ...out,
      sender: mail?.sender,
      threadId: first?.threadId,
      blocked,
      approval: blocked
        ? undefined
        : hash([
            o,
            m,
            v.version,
            mail!.sender,
            mail!.grant,
            first,
            Math.floor(this.now() / 900000),
          ]),
    };
  }
  view(o: Office, v: CompanyToolsView) {
    const all = this.all(o);
    return all.map((m) => this.describe(o, m, all, v));
  }
  async act(o: Office, input: unknown, check: () => void) {
    const a = command.parse(input),
      all = this.all(o),
      m = all.find((x) => x.id === a.id);
    check();
    if (!m) throw Error();
    if (a.action === "hold") {
      this.db
        .prepare("INSERT OR IGNORE INTO crm_suppression VALUES(?,?)")
        .run(o, m.domain);
      return;
    }
    const v = this.current(o),
      mail = this.lookup(o, m.manager, m.to);
    if (!mail || v.manager !== m.manager || this.held(o, m.domain))
      throw Error();
    if (a.action === "check") {
      if (m.sender !== mail.sender || !["Unknown", "Sent"].includes(m.state))
        throw Error();
      const next = { ...m };
      if (m.state === "Unknown") {
        const matches = await mail.search(rfcId(m));
        if (
          matches.length !== 1 ||
          (m.threadId && m.threadId !== matches[0].threadId)
        )
          throw Error();
        next.messageId = matches[0].id;
        next.threadId = matches[0].threadId;
      }
      const thread = await mail.thread(next.threadId!);
      const own = thread.find(
        (x) => x.id === next.messageId && x.labelIds.includes("SENT"),
      );
      if (!own) throw Error();
      if (
        m.state === "Unknown" &&
        !own.payload.headers.some(
          (h) =>
            h.name.toLowerCase() === "message-id" &&
            h.value === "<" + rfcId(m) + ">",
        )
      )
        throw Error();
      next.state = classifyThreadOutcome(thread);
      next.replyChecked = next.checked = this.now();
      check();
      if (this.lookup(o, m.manager, m.to)?.grant !== mail.grant) throw Error();
      this.save(o, m, next);
      return;
    }
    if (a.action !== "send") throw Error();
    const verify = () => {
      check();
      const rows = this.all(o),
        row = rows.find((x) => x.id === m.id);
      if (
        !row ||
        this.describe(o, row, rows, this.current(o)).approval !== a.approval
      )
        throw Error();
    };
    verify();
    const matches = await mail.search();
    const first = m.followUp
      ? all.find((x) => x.domain === m.domain && !x.followUp)
      : undefined;
    let parent: string | undefined;
    if (first) {
      const thread = await mail.thread(first.threadId!);
      const original = thread.find(
        (x) => x.id === first.messageId && x.labelIds.includes("SENT"),
      );
      const outcome = classifyThreadOutcome(thread);
      if (outcome !== "Sent") {
        verify();
        this.save(o, first, {
          ...first,
          state: outcome,
          replyChecked: this.now(),
          checked: this.now(),
        });
        return;
      }
      if (
        !original ||
        thread.length !== 1 ||
        matches.length !== 1 ||
        matches[0].id !== first.messageId ||
        matches[0].threadId !== first.threadId
      )
        throw Error();
      parent = z
        .string()
        .regex(/^<[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+>$/)
        .parse(
          original.payload.headers.find(
            (x) => x.name.toLowerCase() === "message-id",
          )?.value,
        );
    } else if (matches.length) {
      verify();
      this.save(o, m, { ...m, conflict: true });
      return;
    }
    verify();
    const pending: Message = {
      ...m,
      state: "Unknown",
      sender: mail.sender,
      threadId: first?.threadId,
      attempted: this.now(),
      authorized: a.approval,
    };
    const raw = mime(pending, parent);
    this.save(o, m, pending);
    const receipt = await mail.deliver(raw, pending.threadId);
    if (first && receipt.threadId !== first.threadId) throw Error();
    this.save(o, pending, {
      ...pending,
      state: "Sent",
      messageId: receipt.id,
      threadId: receipt.threadId,
      checked: this.now(),
    });
  }
}
