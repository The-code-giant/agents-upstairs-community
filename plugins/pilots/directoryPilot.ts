import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9-]{1,48}$/);
const proof = z
  .string()
  .regex(/^https:\/\/[a-z0-9-]+\.invalid\/[a-z0-9-]{1,80}$/);
const grant = z.strictObject({
  contact: z.boolean(),
  publish: z.boolean(),
  totals: z.boolean(),
});
type Rights = z.infer<typeof grant>;
type Listing = {
  id: string;
  proof: string;
  verified: boolean;
  copy: string;
  performance: number;
  revision: string;
  live?: string;
  contact?: "reserved" | "recorded";
  receipt?: string;
  suppressed?: boolean;
  preview?: string;
};

export class DirectoryPilot {
  constructor(
    private db: DatabaseSync,
    private office: Office,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS niche_grants(office TEXT,niche TEXT,version TEXT,body TEXT,PRIMARY KEY(office,niche));
 CREATE TABLE IF NOT EXISTS niche_listings(office TEXT,niche TEXT,id TEXT,body TEXT,PRIMARY KEY(office,niche,id))`);
  }
  configure(niche: string, rights: Rights) {
    this.db
      .prepare("INSERT OR REPLACE INTO niche_grants VALUES(?,?,?,?)")
      .run(
        this.office,
        slug.parse(niche),
        randomUUID(),
        JSON.stringify(grant.parse(rights)),
      );
  }
  private authorized(niche: string, scope: keyof Rights) {
    const g = this.db
      .prepare("SELECT * FROM niche_grants WHERE office=? AND niche=?")
      .get(this.office, niche);
    if (!g || !grant.parse(JSON.parse(String(g.body)))[scope])
      throw Error("Missing niche grant");
    return String(g.version);
  }
  private edit<T>(
    space: string,
    key: string,
    scope: keyof Rights,
    fn: (row: Listing, grantId: string) => T,
  ) {
    const niche = slug.parse(space),
      id = slug.parse(key);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const version = this.authorized(niche, scope);
      const record = this.db
        .prepare(
          "SELECT body FROM niche_listings WHERE office=? AND niche=? AND id=?",
        )
        .get(this.office, niche, id);
      if (!record) throw Error("Unknown listing");
      const row = JSON.parse(String(record.body)) as Listing;
      const output = fn(row, version);
      this.db
        .prepare(
          "UPDATE niche_listings SET body=? WHERE office=? AND niche=? AND id=?",
        )
        .run(JSON.stringify(row), this.office, niche, id);
      this.db.exec("COMMIT");
      return output;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  claim(space: string, key: string, evidence: string) {
    const niche = slug.parse(space),
      id = slug.parse(key);
    this.authorized(niche, "publish");
    const item: Listing = {
      id,
      proof: proof.parse(evidence),
      verified: false,
      copy: "",
      performance: 0,
      revision: randomUUID(),
    };
    this.db
      .prepare("INSERT INTO niche_listings VALUES(?,?,?,?)")
      .run(this.office, niche, id, JSON.stringify(item));
    return item;
  }
  verify(niche: string, id: string, evidence: string) {
    return this.edit(niche, id, "publish", (r) => {
      if (r.proof !== proof.parse(evidence)) throw Error("Evidence changed");
      r.verified = true;
    });
  }
  suppress(niche: string, id: string) {
    this.edit(niche, id, "contact", (r) => {
      r.suppressed = true;
      delete r.receipt;
    });
  }
  reserve(niche: string, id: string) {
    return this.edit(niche, id, "contact", (r, v) => {
      if (r.suppressed || !r.verified) throw Error("Contact on hold");
      if (r.contact) return { state: "History only" as const };
      r.contact = "reserved";
      r.receipt = v + "." + randomUUID();
      return { state: "Draft only" as const, receipt: r.receipt };
    });
  }
  record(niche: string, id: string, receipt: string) {
    this.edit(niche, id, "contact", (r, v) => {
      if (
        r.suppressed ||
        r.contact !== "reserved" ||
        !r.receipt ||
        r.receipt !== receipt ||
        !receipt.startsWith(v + ".")
      )
        throw Error("Reservation changed");
      r.contact = "recorded";
      delete r.receipt;
    });
  }
  preview(
    niche: string,
    id: string,
    copy: string,
    score: number,
    revision: string,
  ) {
    return this.edit(niche, id, "publish", (r, v) => {
      if (!r.verified || r.revision !== revision) throw Error("Refresh claim");
      r.copy = z.string().trim().min(1).max(1000).parse(copy);
      r.performance = z.number().int().min(0).max(100).parse(score);
      r.revision = randomUUID();
      r.preview = v + "." + r.revision;
      return r;
    });
  }
  decide(
    niche: string,
    id: string,
    preview: string,
    accepted: boolean,
    fixture: "success" | "failure",
  ) {
    return this.edit(niche, id, "publish", (r, v) => {
      if (
        !r.preview ||
        preview !== r.preview ||
        preview !== v + "." + r.revision ||
        r.performance < 90 ||
        !r.verified
      )
        throw Error("Preview or performance check failed");
      if (accepted === true && fixture === "success") r.live = r.copy;
      delete r.preview;
      return r.live;
    });
  }
  totals(spaces: string[]) {
    const niches = new Set(z.array(slug).min(1).max(30).parse(spaces));
    let count = 0;
    for (const niche of niches) {
      this.authorized(niche, "totals");
      count += Number(
        this.db
          .prepare(
            "SELECT count(*) n FROM niche_listings WHERE office=? AND niche=? AND json_extract(body,'$.verified')=1",
          )
          .get(this.office, niche)?.n,
      );
    }
    return count;
  }
}
