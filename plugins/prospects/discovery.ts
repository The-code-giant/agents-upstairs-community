import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { clean } from "../../src/operations/signalRules.ts";
import { screenNote } from "../../server/workspace/vault.ts";
import type { Runner } from "../../server/runtime/runner.ts";
import type { Office } from "../../src/contracts.ts";
export class DiscoveryError extends Error {}
const phrase = z
  .string()
  .trim()
  .min(2)
  .max(100)
  .refine((x) => clean(x).length >= 2 && !/[\p{C}@]/u.test(x));
const format = z.strictObject({
  label: phrase,
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().positive().max(262144),
});
const token = z.string().uuid();
const cmd = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("view") }),
  z.strictObject({
    kind: z.literal("quote"),
    file: format.nullable(),
    category: phrase,
    region: phrase,
  }),
  z.strictObject({
    kind: z.literal("search"),
    token,
    confirm: z.literal(true),
    cost: z.literal(0),
    csv: z.string().max(262144).optional(),
  }),
  z.strictObject({
    kind: z.literal("stage"),
    token,
    domains: z.array(z.hostname()).min(1).max(10),
    confirm: z.literal(true),
  }),
  z.strictObject({
    kind: z.literal("remove"),
    id: token,
    confirm: z.literal(true),
  }),
  z.strictObject({ kind: z.literal("discard"), token }),
]);
const sample = [
  "name,website,category,region",
  ...[
    "Juniper",
    "Cedar",
    "Pine",
    "Linden",
    "Lake",
    "Summit",
    "Grove",
    "Sky",
    "Sunrise",
    "Willow",
  ].map(
    (x, i) =>
      x +
      " Dental,https://" +
      (i ? x.toLowerCase() + ".invalid" : "juniper-dental.example/services") +
      ",Dental clinic,Vancouver",
  ),
  "Harbour Books,https://harbour.invalid,Bookshop,Vancouver",
].join("\n");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const includes = (s: string, t: string) =>
  (" " + clean(s) + " ").includes(" " + clean(t) + " ");
type Business = {
  name: string;
  website: string;
  domain: string;
  region: string;
  category: string;
  line: number;
};
type Origin = {
  file: z.infer<typeof format>;
  region: string;
  category: string;
  sample: boolean;
  at: number;
};
export type Staged = Business & { origin: Origin; id: string; added: number };
type Quote = Omit<Origin, "at"> & { cost: 0; token: string; expires: number };
type Hits = {
  token: string;
  expires: number;
  rows: Business[];
  origin: Origin;
  duplicates: number;
  extra: number;
  invalid: number;
  scanned: number;
};
type Pending = {
  epoch: number;
  timer: NodeJS.Timeout;
  quote?: Quote;
  hits?: Hits;
};

function cells(raw: string) {
  const out: string[] = [];
  let i = 0;
  while (i <= raw.length) {
    let text = "";
    if (raw[i] === '"') {
      i++;
      while (i < raw.length) {
        if (raw[i] !== '"') {
          text += raw[i++];
          continue;
        }
        if (raw[i + 1] !== '"') break;
        text += '"';
        i += 2;
      }
      if (raw[i++] !== '"')
        throw new DiscoveryError(
          "Close quoted CSV fields. Each business must use one line.",
        );
    } else {
      while (i < raw.length && raw[i] !== ",") {
        if (raw[i] === '"')
          throw new DiscoveryError("Check CSV quotes before searching.");
        text += raw[i++];
      }
    }
    out.push(text.trim());
    if (i === raw.length) break;
    if (raw[i++] !== "," || out.length >= 4)
      throw new DiscoveryError(
        "Use exactly four columns and quote values containing commas.",
      );
  }
  return out;
}
export function canonical(host: string) {
  return host
    .toLowerCase()
    .replace(/^(?:www\.)+/, "")
    .replace(/\.+$/, "");
}
function extract(csv: string, q: Quote, known: Set<string>) {
  const lines = csv
    .replace(/^\uFEFF/, "")
    .trimEnd()
    .split(/\r?\n/);
  const header = cells(lines.shift() ?? "").map((h) => h.toLowerCase());
  if (
    header.length !== 4 ||
    !["name", "website", "category", "region"].every((k) => header.includes(k))
  )
    throw new DiscoveryError(
      "Use only name, website, category and region as the CSV headings.",
    );
  if (lines.length > 3000)
    throw new DiscoveryError(
      "Choose a smaller directory with up to 3,000 businesses.",
    );
  const rows: Business[] = [];
  let duplicates = 0,
    invalid = 0,
    extra = 0;
  for (const [i, line] of lines.entries()) {
    let values: string[];
    try {
      values = cells(line);
    } catch {
      invalid++;
      continue;
    }
    if (values.length !== 4) {
      invalid++;
      continue;
    }
    const field = (k: string) => values[header.indexOf(k)];
    const name = field("name"),
      region = field("region"),
      category = field("category"),
      website = field("website");
    const u = URL.parse(website);
    if (
      ![name, region, category].every((x) => phrase.safeParse(x).success) ||
      !u ||
      u.protocol !== "https:" ||
      u.port ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      website.length > 240 ||
      u.href.length > 240 ||
      /[\p{C}\\]/u.test(website)
    ) {
      invalid++;
      continue;
    }
    const domain = canonical(u.hostname);
    if (
      !z.hostname().safeParse(domain).success ||
      !/[.][a-z]{2,63}$/.test(domain) ||
      /\.(?:local|internal|localhost|onion|home|arpa)$/.test(domain)
    ) {
      invalid++;
      continue;
    }
    try {
      screenNote([name, region, category, website].join(" "));
    } catch {
      invalid++;
      continue;
    }
    if (!includes(region, q.region) || !includes(category, q.category))
      continue;
    if (known.has(domain)) {
      duplicates++;
      continue;
    }
    known.add(domain);
    if (rows.length >= 10) {
      extra++;
      continue;
    }
    rows.push({ name, domain, website: u.href, region, category, line: i + 2 });
  }
  return { rows, duplicates, invalid, extra, scanned: lines.length };
}
export class Discovery {
  private pending = new Map<Office, Pending>();
  constructor(
    private runner: Runner,
    private now = Date.now,
  ) {
    runner.db.exec(
      "CREATE TABLE IF NOT EXISTS research_tray(office TEXT,domain TEXT,id TEXT UNIQUE,body TEXT,PRIMARY KEY(office,domain))",
    );
  }
  clear(scope = "*") {
    for (const [o, p] of this.pending)
      if (scope === "*" || scope === o) {
        clearTimeout(p.timer);
        this.pending.delete(o);
      }
  }
  private remember(
    o: Office,
    epoch: number,
    pick: Pick<Pending, "quote" | "hits">,
  ) {
    this.clear(o);
    const timer = setTimeout(() => this.clear(o), 600000).unref();
    this.pending.set(o, { epoch, timer, ...pick });
  }
  run(o: Office, input: unknown) {
    const { db, holds, lab } = this.runner,
      action = cmd.parse(input);
    const sampleOnly = lab.examples;
    db.exec("BEGIN IMMEDIATE");
    try {
      const enabled = !!db
        .prepare("SELECT 1 FROM sales_grant WHERE office=?")
        .get(o);
      if (!enabled) {
        this.clear(o);
        if (action.kind !== "view")
          throw new DiscoveryError("Enable research in Sales first.");
        db.exec("COMMIT");
        return null;
      }
      const { held, revision } = holds.state(o);
      const now = this.now(),
        expires = now + 600000;
      if (held && action.kind !== "view" && action.kind !== "discard")
        throw new DiscoveryError(
          "This workspace is paused. Resume before searching.",
        );
      let quote: Quote | null = null,
        hits: Hits | null = null;
      const p = this.pending.get(o);
      if (action.kind === "quote") {
        if (sampleOnly !== (action.file === null))
          throw new DiscoveryError("Choose a directory for this workspace.");
        const file = action.file ?? {
          label: "Fictional local directory",
          hash: sha(sample),
          bytes: Buffer.byteLength(sample),
        };
        screenNote([file.label, action.region, action.category].join(" "));
        quote = {
          token: randomUUID(),
          expires,
          region: action.region,
          category: action.category,
          file,
          sample: sampleOnly,
          cost: 0,
        };
        this.remember(o, revision, { quote });
      }
      const prior = new Map<string, string>();
      for (const row of db
        .prepare(
          "SELECT domain,json_extract(body,'$.history') AS status FROM prospects WHERE office=?",
        )
        .all(o)) {
        const domain = canonical(String(row.domain));
        if (prior.get(domain) !== "suppressed")
          prior.set(domain, String(row.status ?? "unknown"));
      }
      const known = () =>
        new Set([
          ...prior.keys(),
          ...db
            .prepare("SELECT domain FROM research_tray WHERE office=?")
            .all(o)
            .map((x) => canonical(String(x.domain))),
        ]);
      if (action.kind === "view" || action.kind === "remove") this.clear(o);
      if (action.kind === "search") {
        const q = p?.quote;
        if (
          !q ||
          q.token !== action.token ||
          q.expires <= now ||
          p.epoch !== revision
        )
          throw new DiscoveryError(
            "Search approval expired or changed. Review the source again.",
          );
        this.clear(o);
        const csv = sampleOnly ? sample : action.csv;
        if (
          !csv ||
          (sampleOnly && action.csv !== undefined) ||
          sha(csv) !== q.file.hash ||
          Buffer.byteLength(csv) !== q.file.bytes
        )
          throw new DiscoveryError("The directory changed. Choose it again.");
        hits = {
          ...extract(csv, q, known()),
          origin: {
            file: q.file,
            region: q.region,
            category: q.category,
            sample: sampleOnly,
            at: now,
          },
          token: randomUUID(),
          expires,
        };
        this.remember(o, revision, { hits });
      }
      if (action.kind === "stage") {
        const h = p?.hits;
        if (
          !h ||
          h.token !== action.token ||
          h.expires <= now ||
          p.epoch !== revision
        )
          throw new DiscoveryError("Results changed or expired. Search again.");
        const taken = known();
        const selected = h.rows.filter((x) =>
          action.domains.includes(x.domain),
        );
        if (
          selected.length !== action.domains.length ||
          selected.some((x) => taken.has(x.domain))
        )
          throw new DiscoveryError(
            "A selected business changed or already exists. Search again.",
          );
        const insert = db.prepare("INSERT INTO research_tray VALUES(?,?,?,?)");
        for (const row of selected) {
          const item: Staged = {
            ...row,
            id: randomUUID(),
            added: now,
            origin: h.origin,
          };
          insert.run(o, row.domain, item.id, JSON.stringify(item));
        }
        this.clear(o);
      }
      if (
        action.kind === "discard" &&
        (p?.quote?.token === action.token || p?.hits?.token === action.token)
      )
        this.clear(o);
      if (action.kind === "remove") {
        if (
          !db
            .prepare("DELETE FROM research_tray WHERE office=? AND id=?")
            .run(o, action.id).changes
        )
          throw new DiscoveryError("That entry changed. Reload the tray.");
      }
      const tray = db
        .prepare(
          "SELECT json_remove(body,'$.evidence','$.evidenceRevision') AS body,domain FROM research_tray WHERE office=? ORDER BY rowid DESC",
        )
        .all(o)
        .map((x) => ({
          ...(JSON.parse(String(x.body)) as Staged),
          existing: prior.get(canonical(String(x.domain))) ?? null,
        }));
      db.exec("COMMIT");
      return { sampleOnly, held, quote, hits, tray };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}
