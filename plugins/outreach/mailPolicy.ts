import { z } from "zod";
import { screenNote } from "../../server/workspace/vault.ts";
import type { Office } from "../../src/contracts.ts";
const email = z.email().max(254).toLowerCase();
const key = z.string().regex(/^[A-Za-z0-9_-]{1,96}$/);
const policy = z.strictObject({
  office: key,
  domain: z.hostname(),
  version: key,
  account: key,
  lead: key,
  thread: key,
  defaultAlias: email,
  verified: z.array(email).max(50),
  override: z.strictObject({ alias: email, approved: z.boolean() }).nullable(),
  recipient: email,
  consent: z.boolean(),
  suppressed: z.boolean(),
  granted: z.boolean(),
  history: z.enum(["unknown", "clear", "contacted", "replied"]),
  validUntil: z.number().int().positive().safe(),
  zone: z.string().max(90).nullable(),
  zoneConfirmed: z.boolean(),
});
export type MailPolicy = z.infer<typeof policy>;
export type MessageKind = "first" | "followup" | "reply";
export function getPolicy(
  o: Office,
  domain: string,
  sample: boolean,
  config = process.env.COMPANYOS_CRM_REVIEW,
): MailPolicy | null {
  try {
    if (sample) {
      if (o !== "studio" || domain !== "pine.invalid") return null;
      return {
        office: o,
        domain,
        version: "exercise-1",
        account: "alder-sample",
        lead: "pine",
        thread: "pine-01",
        defaultAlias: "hello@alder.invalid",
        verified: ["hello@alder.invalid", "care@alder.invalid"],
        override: { alias: "care@alder.invalid", approved: true },
        recipient: "jamie@pine.invalid",
        history: "clear",
        granted: true,
        suppressed: false,
        consent: true,
        validUntil: Number.MAX_SAFE_INTEGER,
        zone: "America/Vancouver",
        zoneConfirmed: true,
      };
    }
    const raw = JSON.parse(config ?? "{}");
    if (!Object.hasOwn(raw, o)) return null;
    const rows = z.array(policy).max(1000).parse(raw[o]);
    const hits = rows.filter((x) => x.office === o && x.domain === domain);
    if (hits.length !== 1 || rows.some((x) => x.office !== o)) return null;
    const hit = hits[0];
    if (
      rows.some(
        (x) =>
          x !== hit && (x.lead === hit.lead || x.recipient === hit.recipient),
      )
    )
      return null;
    return hit;
  } catch {
    return null;
  }
}
export function checkPolicy(
  p: MailPolicy | null,
  o: Office,
  domain: string,
  address: string,
  kind: MessageKind,
  now: number,
) {
  if (
    !p ||
    p.office !== o ||
    p.domain !== domain ||
    p.recipient !== address ||
    !p.granted ||
    p.validUntil <= now
  )
    return "A current CRM record and draft grant are required.";
  if (!p.consent || p.suppressed)
    return "CRM consent or suppression blocks this message.";
  if (
    p.history !==
    ({ first: "clear", followup: "contacted", reply: "replied" } as const)[kind]
  )
    return "Review prior contact and replies in the CRM.";
  const sender = p.override?.alias ?? p.defaultAlias;
  if (p.override?.approved === false || !p.verified.includes(sender))
    return "The selected sender is unavailable. Verify that exact alias in the CRM.";
  return "";
}
export function contentIssues(subject: string, body: string) {
  const issues: string[] = [];
  const raw = subject + "\n" + body;
  const text = raw.normalize("NFKC").replace(/[。｡]/g, ".");
  if (
    !subject.trim() ||
    !body.trim() ||
    /[\p{C}]/u.test(subject) ||
    /[\p{C}]/u.test(body.replace(/\r?\n/g, ""))
  )
    issues.push("Enter a subject and body without hidden characters.");
  if (
    /[{}\[\]<>]|\$[A-Za-z_]\w*|%[\w.-]+%|\|\w+\||\b(?:FIRST_NAME|LAST_NAME|COMPANY_NAME)\b/i.test(
      text,
    )
  )
    issues.push("Resolve placeholders and remove markup.");
  if (
    /@|:\/\/|\b(?:https?|ftp|file|mailto|data|tel|javascript):|www\s*\.|[\p{L}\d-](?:\.|\s+dot\s+)[\p{L}]{2,}|\b\d{1,3}(?:\.\d{1,3}){3}\b/iu.test(
      text,
    )
  )
    issues.push("Remove links and embedded addresses for this review.");
  try {
    screenNote(text);
  } catch {
    issues.push("Remove credentials.");
  }
  return issues;
}
const clocks = new Map<string, Intl.DateTimeFormat>();
function clock(zone: string) {
  let fmt = clocks.get(zone);
  if (!fmt) {
    if (!/^(?:UTC|[A-Za-z_]+\/[A-Za-z_+-]+(?:\/[A-Za-z_+-]+)?)$/.test(zone))
      throw Error();
    fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      weekday: "short",
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
    });
    if (clocks.size >= 100) clocks.clear();
    clocks.set(zone, fmt);
  }
  return fmt;
}
// Keep both ends of the review window on one time-zone database.
export function recipientTime(time: number, zone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(time);
}
export function deliveryWindow(
  zone: string | null,
  confirmed: boolean,
  at: number,
) {
  if (!zone || !confirmed) return null;
  try {
    const fmt = clock(zone);
    const local = fmt.format(at);
    // The deadline belongs to the reviewed slot, even when approved late.
    const slot = (time: number, eligibleNow: boolean) => {
      let until = time + 900000;
      for (
        let t = Math.floor(time / 60000) * 60000 + 60000;
        t < until;
        t += 60000
      ) {
        if (!open(fmt.format(t))) until = t;
      }
      return {
        until,
        local,
        zone,
        at: time,
        open: eligibleNow,
        label: recipientTime(time, zone),
      };
    };
    const open = (time: string) =>
      !/Sat|Sun/.test(time) &&
      time.slice(-5) >= "09:00" &&
      time.slice(-5) < "17:00";
    if (open(local)) return slot(at, true);
    let next = Math.floor(at / 60000) * 60000;
    for (let i = 0; i < 96 * 4; i++) {
      next += 900000;
      if (open(fmt.format(next))) {
        while (next > at && open(fmt.format(next - 60000))) next -= 60000;
        return slot(next, false);
      }
    }
  } catch {}
  return null;
}
