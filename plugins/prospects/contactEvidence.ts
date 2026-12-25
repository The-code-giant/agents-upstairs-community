import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import type { salesRow } from "../sales/salesToday.ts";
import { SalesError } from "../sales/salesToday.ts";
type Business = ReturnType<typeof salesRow>;
const label = z
  .string()
  .trim()
  .min(2)
  .max(100)
  .regex(/^[^<>@\p{C}]+$/u);
const receipt = z.strictObject({
  provider: label,
  reference: z.string().regex(/^[A-Za-z0-9_-]{2,80}$/),
  result: z.enum(["valid", "unknown", "invalid", "risky", "suppressed"]),
  date: z.iso.date(),
});
const record = z.strictObject({
  domain: z.hostname().toLowerCase(),
  name: label,
  role: label,
  basis: z.enum(["confirmed", "possible"]),
  source: z
    .string()
    .url()
    .max(320)
    .refine((raw) => {
      const u = new URL(raw);
      return (
        u.protocol === "https:" &&
        !u.username &&
        !u.password &&
        !u.port &&
        !u.search &&
        !u.hash
      );
    })
    .nullable(),
  observed: z.iso.date().nullable(),
  email: z.email().max(254).toLowerCase().nullable(),
  check: receipt.nullable(),
});
const hash = (data: unknown) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");
const pin = z.string().regex(/^[0-9a-f]{64}$/);
export const contactCommand = z.strictObject({
  kind: z.literal("reviewContact"),
  domain: z.hostname(),
  revision: z.string().max(64),
  token: pin.nullable(),
  confirm: z.literal(true),
});
type Command = z.infer<typeof contactCommand>;
function fixture(today: string) {
  const common = {
    domain: "pine.invalid",
    role: "Office manager",
    source: "https://pine.invalid/team",
    observed: today,
  };
  return [
    {
      ...common,
      name: "Jamie Lane",
      basis: "confirmed",
      email: "jamie@pine.invalid",
      check: {
        provider: "Offline sample",
        result: "valid",
        date: today,
        reference: "demo-01",
      },
    },
    {
      ...common,
      name: "Sam Park",
      basis: "possible",
      source: null,
      observed: null,
      email: null,
      check: null,
    },
  ];
}
export class ContactDirectory {
  private byDomain = new Map<string, z.infer<typeof record>[]>();
  private problem = "";
  private duplicates = new Set<string>();
  constructor(
    readonly sample = false,
    config = process.env.COMPANYOS_CONTACT_EVIDENCE,
    private office = "studio",
    private today = new Date().toISOString().slice(0, 10),
  ) {
    try {
      const source = sample
        ? { studio: fixture(today) }
        : JSON.parse(config || "{}");
      if (!source || typeof source !== "object" || Array.isArray(source))
        throw Error();
      const rows = z
        .array(record)
        .max(5000)
        .parse(Object.hasOwn(source, office) ? source[office] : []);
      const seen = new Set<string>();
      for (const x of rows) {
        const group = this.byDomain.get(x.domain) ?? [];
        group.push(x);
        this.byDomain.set(x.domain, group);
        for (const key of [
          x.email,
          x.check &&
            hash([
              x.check.provider.toLowerCase(),
              x.check.reference.toLowerCase(),
            ]),
        ]) {
          if (!key) continue;
          if (seen.has(key)) this.duplicates.add(key);
          seen.add(key);
        }
      }
    } catch {
      this.byDomain.clear();
      this.problem =
        "The host’s contact file needs correction. No checks are available.";
    }
  }
  private reason(c: z.infer<typeof record>, r: Business) {
    const age = (d: string) =>
      (Date.parse(this.today) - Date.parse(d)) / 86400000;
    const fresh = (d: string) => age(d) >= 0 && age(d) <= 30;
    if (c.basis !== "confirmed" || !c.source || !c.observed)
      return "Possible match only. Confirm the name and role at the business.";
    if (c.role.toLowerCase() !== r.role.trim().toLowerCase())
      return "Role differs from the assessment.";
    const u = new URL(c.source);
    if (
      u.protocol !== "https:" ||
      u.host.replace(/^www\./, "") !== r.domain ||
      u.username ||
      u.password ||
      u.search ||
      u.hash
    )
      return "Use a source on this business’s HTTPS site.";
    if (!fresh(c.observed)) return "Role evidence needs a current date.";
    if (!c.email || !c.check) return "Missing address or verification result.";
    if (c.email.split("@")[1] !== r.domain)
      return "Address belongs to a different domain.";
    if (
      this.duplicates.has(c.email) ||
      this.duplicates.has(
        hash([c.check.provider.toLowerCase(), c.check.reference.toLowerCase()]),
      )
    )
      return "Duplicate address or provider reference. Resolve at source.";
    if (c.check.result !== "valid")
      return "Address check returned " + c.check.result + ".";
    if (!fresh(c.check.date)) return "Address check needs a current date.";
    return "";
  }
  verifiedForThread(o: string, r: Business, email: string) {
    if (
      o !== this.office ||
      !r.matches ||
      !r.verified ||
      !["contacted", "replied"].includes(r.history)
    )
      return null;
    return (
      (this.byDomain.get(r.domain) ?? []).find(
        (x) => x.email === email && !this.reason(x, r),
      ) ?? null
    );
  }
  review(
    db: DatabaseSync,
    office: string,
    r: Business,
    cmd?: Command,
  ): ContactStatus {
    if (office !== this.office) throw Error();
    const prior = db
      .prepare(
        "SELECT revision,token,actor FROM contact_reviews WHERE office=? AND domain=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(office, r.domain);
    const revision = String(prior?.revision ?? "");
    const open =
      r.state === "Ready for review" &&
      r.sale.decision === "Shortlist" &&
      r.history === "clear";
    const hold = !open
      ? "Shortlist a business with clear history first."
      : this.problem;
    const choices = hold
      ? []
      : (this.byDomain.get(r.domain) ?? []).map((c) => {
          const reason = this.reason(c, r);
          return {
            ...c,
            reason,
            token: reason
              ? null
              : hash([office, this.sample, r.domain, r.sale.revision, c]),
          };
        });
    const selected = choices.find((c) => c.token && c.token === prior?.token);
    if (cmd) {
      if (
        cmd.domain !== r.domain ||
        revision !== cmd.revision ||
        (cmd.token === null
          ? !prior?.token
          : !choices.some((c) => c.token === cmd.token) ||
            cmd.token === prior?.token)
      )
        throw new SalesError(
          "Contact or evidence changed. Reload Sales and check the latest records.",
        );
      db.prepare("INSERT INTO contact_reviews VALUES(?,?,?,?,?,?)").run(
        office,
        r.domain,
        randomUUID(),
        cmd.token,
        Date.now(),
        "owner",
      );
      return this.review(db, office, r);
    }
    if (prior?.token && !selected) {
      db.prepare("INSERT INTO contact_reviews VALUES(?,?,?,?,?,?)").run(
        office,
        r.domain,
        randomUUID(),
        null,
        Date.now(),
        "invalidated",
      );
      return this.review(db, office, r);
    }
    return {
      choices,
      hold,
      revision,
      sample: this.sample,
      approved: selected?.token ?? null,
      needsReview: prior?.actor === "invalidated",
    };
  }
}
export type ContactStatus = {
  choices: (z.infer<typeof record> & {
    reason: string;
    token: string | null;
  })[];
  hold: string;
  revision: string;
  sample: boolean;
  approved: string | null;
  needsReview: boolean;
};
