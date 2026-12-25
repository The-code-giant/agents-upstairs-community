import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { canonical } from "../../server/extensions/manifest.ts";
import type { Office } from "../../src/contracts.ts";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
const email = z
  .email()
  .toLowerCase()
  .refine((x) => x.endsWith(".invalid"));
const time = z.number().int().positive();
const row = z.strictObject({ user: id, address: email, created: time });
type Person = z.infer<typeof row>;
const cursor = z.strictObject({
  ts: time,
  seq: z.number().int().nonnegative(),
});
const entry = z.strictObject({ position: cursor, event: id, person: row });
const hash = (value: unknown) =>
  createHash("sha256").update(canonical(value)).digest("hex");
const webhook = z.object({
  type: z.literal("user.created"),
  instance_id: id,
  data: z.object({
    id,
    created_at: time,
    primary_email_address_id: id,
    email_addresses: z.array(z.object({ id, email_address: email })).max(10),
  }),
});
export class SignupConflict extends Error {
  readonly status = 409;
}
export class SignupPilot {
  constructor(
    private db: DatabaseSync,
    private office: Office,
    private tenant: string,
    private secret: Buffer,
    private clock = Date.now,
  ) {
    id.parse(tenant);
    if (secret.length < 32) throw Error("Signing key required");
    db.exec(`CREATE TABLE IF NOT EXISTS sample_signups(office TEXT,tenant TEXT,user TEXT,address TEXT,created INTEGER,legacy INTEGER,activated INTEGER,returned INTEGER,failure INTEGER,PRIMARY KEY(office,tenant,user),UNIQUE(office,tenant,address));
 CREATE TABLE IF NOT EXISTS sample_events(office TEXT,id TEXT,tenant TEXT,digest TEXT,user TEXT,PRIMARY KEY(office,id));
 CREATE TABLE IF NOT EXISTS sample_cursor(office TEXT,tenant TEXT,ts INTEGER,seq INTEGER,PRIMARY KEY(office,tenant));`);
  }
  private atomic<T>(fn: () => T) {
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
  private inspect(p: Person) {
    if (p.created > this.clock()) throw Error("Future source date");
    const prior = this.db
      .prepare(
        "SELECT * FROM sample_signups WHERE office=? AND tenant=? AND (user=? OR address=?)",
      )
      .all(this.office, this.tenant, p.user, p.address);
    if (
      prior.length &&
      (prior.length !== 1 ||
        prior[0].user !== p.user ||
        prior[0].address !== p.address ||
        prior[0].created !== p.created)
    )
      throw new SignupConflict("Identity conflict");
    return prior.length ? "existing" : "new";
  }
  private store(p: Person, legacy: boolean) {
    const state = this.inspect(p);
    if (state === "new")
      this.db
        .prepare(
          "INSERT INTO sample_signups VALUES(?,?,?,?,?,?,NULL,NULL,NULL)",
        )
        .run(
          this.office,
          this.tenant,
          p.user,
          p.address,
          p.created,
          Number(legacy),
        );
    return state;
  }
  private record(event: string, p: Person, digest: string) {
    const seen = this.db
      .prepare("SELECT * FROM sample_events WHERE office=? AND id=?")
      .get(this.office, event);
    if (seen) {
      if (seen.tenant !== this.tenant || seen.digest !== digest)
        throw new SignupConflict("Delivery conflict");
      return "duplicate";
    }
    const state = this.store(p, this.clock() - p.created > 86400000);
    this.db
      .prepare("INSERT INTO sample_events VALUES(?,?,?,?,?)")
      .run(this.office, event, this.tenant, digest, p.user);
    return state;
  }
  receive(raw: Buffer, headers: Headers) {
    const event = id.parse(headers.get("svix-id")),
      ts = headers.get("svix-timestamp") ?? "",
      sig = headers.get("svix-signature") ?? "";
    if (
      raw.length > 65536 ||
      sig.length > 2048 ||
      !/^\d{10}$/.test(ts) ||
      Math.abs(this.clock() - Number(ts) * 1000) > 300000
    )
      throw Error("Invalid delivery");
    const mac = createHmac("sha256", this.secret)
      .update(event + "." + ts + ".")
      .update(raw)
      .digest();
    if (
      !sig
        .split(" ")
        .some(
          (v) =>
            /^v1,[A-Za-z0-9+/]{43}=$/.test(v) &&
            timingSafeEqual(mac, Buffer.from(v.slice(3), "base64")),
        )
    )
      throw Error("Invalid delivery");
    const { instance_id, data } = webhook.parse(
      JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(raw)),
    );
    if (instance_id !== this.tenant) throw new SignupConflict("Wrong tenant");
    const addresses = data.email_addresses.filter(
      (x) => x.id === data.primary_email_address_id,
    );
    if (addresses.length !== 1) throw Error("Missing primary");
    const p = {
      user: data.id,
      address: addresses[0].email_address,
      created: data.created_at,
    };
    return this.atomic(() =>
      this.record(event, p, createHash("sha256").update(raw).digest("hex")),
    );
  }
  preview(input: unknown) {
    const rows = z.array(row).min(1).max(50).parse(input);
    if (
      new Set(rows.map((x) => x.user)).size !== rows.length ||
      new Set(rows.map((x) => x.address)).size !== rows.length
    )
      throw new SignupConflict("Duplicate rows");
    const changes = rows.map((person) => ({
      person,
      state: this.inspect(person),
    }));
    return { changes, revision: hash([this.office, this.tenant, changes]) };
  }
  importLegacy(input: unknown, revision: string) {
    return this.atomic(() => {
      const batch = this.preview(input);
      if (batch.revision !== revision)
        throw new SignupConflict("Refresh preview");
      for (const c of batch.changes) this.store(c.person, true);
      return batch.changes.filter((c) => c.state === "new").length;
    });
  }
  position() {
    const old = this.db
      .prepare("SELECT ts,seq FROM sample_cursor WHERE office=? AND tenant=?")
      .get(this.office, this.tenant);
    return old ? cursor.parse(old) : { ts: 0, seq: 0 };
  }
  replay(expected: ReturnType<SignupPilot["position"]>, input: unknown) {
    const page = z.array(entry).min(1).max(25).parse(input);
    return this.atomic(() => {
      let last = this.position();
      if (canonical(last) !== canonical(expected))
        throw new SignupConflict("Stale cursor");
      for (const item of page) {
        const next = item.position;
        if (
          next.ts > this.clock() ||
          next.ts < last.ts ||
          (next.ts === last.ts && next.seq <= last.seq)
        )
          throw Error("Out of order");
        this.record("replay:" + item.event, item.person, hash(item.person));
        last = next;
      }
      this.db
        .prepare("INSERT OR REPLACE INTO sample_cursor VALUES(?,?,?,?)")
        .run(this.office, this.tenant, last.ts, last.seq);
      return last;
    });
  }
  milestone(
    user: string,
    kind: "activated" | "returned" | "failure",
    at: number,
  ) {
    const field = z.enum(["activated", "returned", "failure"]).parse(kind);
    const person = this.db
      .prepare(
        "SELECT * FROM sample_signups WHERE office=? AND tenant=? AND user=?",
      )
      .get(this.office, this.tenant, id.parse(user));
    if (
      !person ||
      time.parse(at) < Number(person.created) ||
      at > this.clock() ||
      (field === "returned" &&
        (!person.activated || at < Number(person.activated) + 7 * 86400000))
    )
      throw Error("Invalid milestone");
    this.db
      .prepare(
        "UPDATE sample_signups SET " +
          field +
          "=? WHERE office=? AND tenant=? AND user=? AND " +
          field +
          " IS NULL",
      )
      .run(at, this.office, this.tenant, user);
  }
  report() {
    return this.db
      .prepare(
        "SELECT legacy,count(*) AS accounts,count(activated) AS activated,count(returned) AS retained,count(CASE WHEN failure IS NOT NULL AND activated IS NULL THEN 1 END) AS blocked FROM sample_signups WHERE office=? AND tenant=? GROUP BY legacy ORDER BY legacy",
      )
      .all(this.office, this.tenant)
      .map((r) => ({ ...r }));
  }
  draft(user: string) {
    const p = this.db
      .prepare(
        "SELECT * FROM sample_signups WHERE office=? AND tenant=? AND user=?",
      )
      .get(this.office, this.tenant, user);
    if (
      !p ||
      p.legacy ||
      p.activated ||
      this.clock() - Number(p.created) > 86400000
    )
      throw Error("No welcome draft");
    return {
      state: "Review only",
      to: p.address,
      body: p.failure
        ? "Can we help you finish setup?"
        : "Welcome! What would you like to set up first?",
    };
  }
}
