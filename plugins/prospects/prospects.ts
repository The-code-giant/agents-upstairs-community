import { inquiryEvent } from "../outreach/inquiryEvents.ts";
import {
  salesCommand,
  decodeSale,
  salesRow,
  updateSale,
} from "../sales/salesToday.ts";
import { contactCommand, ContactDirectory } from "./contactEvidence.ts";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import type { Office } from "../../src/contracts.ts";
const text = z.string().trim().min(2).max(160);
const lead = z
  .object({
    domain: z
      .string()
      .trim()
      .toLowerCase()
      .transform((x) => x.replace(/^www\./, ""))
      .pipe(z.hostname()),
    profile: text,
    signal: text,
    role: text,
    observed: z.iso.date(),
    source: z
      .url({ protocol: /^https$/ })
      .max(240)
      .refine((x) => {
        const url = new URL(x);
        return !url.username && !url.password && !url.search && !url.hash;
      }),
    verified: z.boolean(),
    matches: z.boolean(),
    history: z.enum(["unknown", "clear", "contacted", "suppressed", "replied"]),
  })
  .strict();
export type Candidate = z.infer<typeof lead>;
export function assess(c: Candidate) {
  if (c.history !== "clear") return "Hold · " + c.history;
  if (!c.verified || !c.matches) return "Verify role and fit";
  const age =
    Date.parse(new Date().toISOString().slice(0, 10)) - Date.parse(c.observed);
  return age < 0 || age > 30 * 86400000
    ? "Check signal date"
    : "Ready for review";
}
export function prospects(
  db: DatabaseSync,
  o: Office,
  input: unknown,
  directory = new ContactDirectory(false, "{}", o),
) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS contact_reviews(office TEXT,domain TEXT,revision TEXT PRIMARY KEY,token TEXT,at INTEGER,actor TEXT);CREATE INDEX IF NOT EXISTS reviews_by_domain ON contact_reviews(office,domain);CREATE TABLE IF NOT EXISTS sales_grant(office TEXT PRIMARY KEY);CREATE TABLE IF NOT EXISTS prospects(office TEXT,domain TEXT,body TEXT,PRIMARY KEY(office,domain));CREATE TABLE IF NOT EXISTS sales_state(office TEXT, domain TEXT,body TEXT,PRIMARY KEY(office,domain));CREATE TABLE IF NOT EXISTS sales_events(office TEXT,domain TEXT,revision TEXT PRIMARY KEY,at INTEGER,body TEXT);CREATE INDEX IF NOT EXISTS sales_events_domain ON sales_events(office,domain);BEGIN IMMEDIATE",
  );
  try {
    const cmd = z
      .discriminatedUnion("kind", [
        salesCommand,
        contactCommand,
        z.object({ kind: z.literal("read") }),
        z.object({ kind: z.literal("enable") }),
        z.object({ kind: z.literal("disable") }),
        z.object({ kind: z.literal("assess"), candidate: lead }),
        z.object({ kind: z.literal("suppress"), domain: z.string() }),
      ])
      .parse(input);
    if (cmd.kind === "enable")
      db.prepare("INSERT OR IGNORE INTO sales_grant VALUES(?)").run(o);
    if (cmd.kind === "disable") {
      inquiryEvent(db,o,true);
      if (db.prepare("DELETE FROM sales_grant WHERE office=?").run(o).changes)
        db.prepare(
          "INSERT INTO contact_reviews SELECT office,domain,lower(hex(randomblob(16))),NULL,?, 'disable' FROM prospects WHERE office=?",
        ).run(Date.now(), o);
    }
    const enabled = !!db
      .prepare("SELECT 1 FROM sales_grant WHERE office=?")
      .get(o);
    if (cmd.kind === "assess") {
      if (!enabled) throw Error();
      db.prepare("INSERT INTO prospects VALUES(?,?,?)").run(
        o,
        cmd.candidate.domain,
        JSON.stringify(cmd.candidate),
      );
      if(cmd.candidate.history==="replied") inquiryEvent(db,o);
    }
    if (cmd.kind === "sales") {
      if (!enabled) throw Error();
      const row = db
        .prepare("SELECT body FROM prospects WHERE office=? AND domain=?")
        .get(o, cmd.domain);
      if (!row) throw Error();
      const c = lead.parse(JSON.parse(String(row.body)));
      updateSale(db, o, c, assess(c) === "Ready for review", cmd);
      if (cmd.event.kind === "reply") inquiryEvent(db, o);
    }
    if (cmd.kind === "suppress") {
      if (!enabled) throw Error();
      db.prepare(
        "UPDATE prospects SET body=json_set(body,'$.history','suppressed') WHERE office=? AND domain=?",
      ).run(o, cmd.domain);
    }
    const businesses = enabled ? candidateRows(db, o) : [];
    if (
      cmd.kind === "reviewContact" &&
      !businesses.some((r) => r.domain === cmd.domain)
    )
      throw Error();
    const rows = businesses.map((r) => ({
      ...r,
      contacts: directory.review(
        db,
        o,
        r,
        cmd.kind === "reviewContact" && cmd.domain === r.domain
          ? cmd
          : undefined,
      ),
    }));
    db.exec("COMMIT");
    return { enabled, rows };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export function candidateRows(db: DatabaseSync, o: Office, domain?: string) {
  return db
    .prepare(
      "SELECT p.body, s.body AS sale FROM prospects p LEFT JOIN sales_state s USING(office,domain) WHERE p.office=?" +
        (domain ? " AND p.domain=?" : "") +
        " ORDER BY p.rowid DESC",
    )
    .all(o, ...(domain ? [domain] : []))
    .map((x) => {
      const c = lead.parse(JSON.parse(String(x.body)));
      return salesRow(c, assess(c), decodeSale(x.sale));
    });
}
