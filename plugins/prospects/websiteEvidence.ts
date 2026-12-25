import { randomUUID } from "node:crypto";
import { z } from "zod";
import { PageReader, type PageSource } from "../../server/research/publicPage.ts";
import { screenNote } from "../../server/workspace/vault.ts";
import type { Office } from "../../src/contracts.ts";
import type { Runner } from "../../server/runtime/runner.ts";
import { canonical, type Staged } from "./discovery.ts";

const topics = ["Services", "Hiring", "Expansion", "Booking"] as const;
const patterns: Record<(typeof topics)[number], RegExp> = {
  Services: /\b(?:services?|provides?|we offer|speciali[sz]e|treatments?)\b/i,
  Hiring: /\b(?:hiring|careers|open positions?|job openings?|join our team)\b/i,
  Expansion:
    /\b(?:new (?:office|location|clinic|branch)|expanding|second location|newly opened)\b/i,
  Booking:
    /\b(?:booking|appointments?|book online|schedule a|reservations?)\b/i,
};
const uncertain =
  /\b(?:no|not|never|without|may|could|might|cannot|closed|unavailable|stop|stopped|if|former|previously|paused|cancelled|clients?|customers?)\b|n['’]t\b|\?/i;
export function observations(lines: string[]) {
  const records = lines.flatMap((text, i) => {
    if (text.length > 400 || text.length < 4) return [];
    try {
      screenNote(text);
    } catch {
      return [];
    }
    return [{ line: i + 1, text }];
  });
  return topics.map((topic) => ({
    topic,
    quotes: records
      .filter((x) => patterns[topic].test(x.text))
      .slice(0, 6)
      .map((x) => ({
        ...x,
        confidence: uncertain.test(x.text) ? "Ambiguous" : "Phrase match",
      })),
  }));
}
const exampleSites = new Map([
  [
    "https://juniper-dental.example/services",
    Buffer.from(
      "<h1>Juniper Dental</h1><p>We offer family dentistry and orthodontic services.</p><p>Our second location opens in Vancouver this spring.</p><p>We are not hiring at this time.</p><p>Practice manager: Jamie Lane.</p>",
    ),
  ],
  [
    "https://cedar.invalid/",
    Buffer.from(
      "<h1>Cedar Dental</h1><p>Book online for an initial visit.</p><p>We are hiring a dental assistant.</p>",
    ),
  ],
]);
const id = z.string().uuid();
const pinned = { id, revision: z.union([id, z.literal("")]) };
const schema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("view"), id }),
  z.strictObject({
    kind: z.literal("preview"),
    ...pinned,
    url: z.string().max(320),
    office: z.string().optional(),
    confirm: z.literal(true),
  }),
  z.strictObject({
    kind: z.literal("save"),
    id,
    token: id,
    confirm: z.literal(true),
    choices: z
      .array(
        z.strictObject({
          topic: z.enum(topics),
          line: z.number().int().positive(),
        }),
      )
      .min(1)
      .max(4),
  }),
  z.strictObject({ kind: z.literal("discard"), id, token: id }),
  z.strictObject({
    kind: z.literal("remove"),
    id,
    revision: id,
    confirm: z.literal(true),
  }),
]);
type Evidence = {
  source: PageSource;
  signals: ReturnType<typeof observations>;
  at: number;
};
type Entry = Staged & { evidence?: Evidence; evidenceRevision?: string };
type Preview = {
  token: string;
  expires: number;
  source: PageSource;
  signals: ReturnType<typeof observations>;
};
export class WebsiteEvidence {
  private pages: PageReader;
  private pending = new Map<
    Office,
    {
      draft: Preview;
      id: string;
      body: string;
      epoch: number;
      timer: NodeJS.Timeout;
    }
  >();
  private generation = new Map<string, number>();
  private global = 0;
  constructor(
    private r: Runner,
    private now = Date.now,
    reader?: PageReader,
  ) {
    this.pages =
      reader ??
      new PageReader(
        r.lab.examples,
        (o) => r.holds.state(o),
        undefined,
        undefined,
        exampleSites,
      );
  }
  clear(scope = "*") {
    this.pages.clear(scope);
    if (scope === "*") this.global++;
    else this.generation.set(scope, (this.generation.get(scope) ?? 0) + 1);
    for (const [office, p] of this.pending)
      if (scope === "*" || office === scope) {
        clearTimeout(p.timer);
        this.pending.delete(office);
      }
  }
  private entry(o: Office, id: string) {
    const db = this.r.db;
    const row = db
      .prepare(
        "SELECT t.body FROM research_tray t JOIN sales_grant g ON t.office=g.office WHERE t.office=? AND t.id=?",
      )
      .get(o, id);
    if (!row) throw Error();
    const body = String(row.body),
      entry: Entry = JSON.parse(body);
    if (
      entry.origin.sample !== this.r.lab.examples ||
      db
        .prepare("SELECT domain FROM prospects WHERE office=?")
        .all(o)
        .some((x) => canonical(String(x.domain)) === entry.domain)
    )
      throw Error();
    return { entry, body };
  }
  async run(
    o: Office,
    input: unknown,
    check: () => void,
    signal: AbortSignal,
    confirm?: (info: string) => Promise<boolean>,
  ) {
    const cmd = schema.parse(input);
    const { entry, body } = this.entry(o, cmd.id);
    const h = this.r.holds.state(o),
      g = this.global,
      local = this.generation.get(o);
    const guard = () => {
      check();
      const state = this.r.holds.state(o);
      if (
        signal.aborted ||
        h.held ||
        state.held ||
        state.revision !== h.revision ||
        g !== this.global ||
        local !== this.generation.get(o) ||
        this.entry(o, cmd.id).body !== body
      )
        throw Error();
    };
    guard();
    const { sample, urls } = this.pages.choices(o);
    const allowed = urls.filter(
      (url) => canonical(new URL(url).hostname) === entry.domain,
    );
    let preview: Preview | null = null;
    const revision = entry.evidenceRevision ?? "";
    if ("revision" in cmd && cmd.revision !== revision) throw Error();
    if (cmd.kind === "preview") {
      if (!allowed.includes(cmd.url) || (!sample && cmd.office !== o))
        throw Error();
      if (
        !sample &&
        (!confirm ||
          !(await confirm(
            o +
              " · " +
              entry.name +
              " · Read this prospect page once: " +
              cmd.url,
          )))
      )
        throw Error();
      guard();
      const result = await this.pages.preview(
        o,
        {
          kind: "readPage",
          url: cmd.url,
          confirm: true,
          employee: "owner-research",
        },
        guard,
        signal,
      );
      try {
        guard();
        if (!this.pages.choices(o).urls.includes(cmd.url)) throw Error();
      } finally {
        this.pages.consume(result.token);
      }
      preview = {
        token: randomUUID(),
        source: result.source,
        expires: this.now() + 600000,
        signals: observations(result.lines),
      };
      clearTimeout(this.pending.get(o)?.timer);
      const timer = setTimeout(() => this.pending.delete(o), 600000).unref();
      this.pending.set(o, {
        id: cmd.id,
        body,
        epoch: h.revision,
        draft: preview,
        timer,
      });
    }
    if (cmd.kind === "discard" || cmd.kind === "save") {
      const p = this.pending.get(o);
      if (
        !p ||
        p.id !== cmd.id ||
        p.draft.token !== cmd.token ||
        p.epoch !== h.revision ||
        p.body !== body ||
        p.draft.expires <= this.now() ||
        !allowed.includes(p.draft.source.url)
      )
        throw Error();
      if (cmd.kind === "discard") this.clear(o);
      else {
        if (
          new Set(cmd.choices.map((x) => x.topic)).size !== cmd.choices.length
        )
          throw Error();
        const signals = p.draft.signals.map((s) => {
          const choice = cmd.choices.find((c) => c.topic === s.topic);
          const quotes = s.quotes.filter((x) => x.line === choice?.line);
          if (choice && !quotes.length) throw Error();
          return { topic: s.topic, quotes };
        });
        entry.evidence = { source: p.draft.source, signals, at: this.now() };
      }
    }
    if (cmd.kind === "remove" || cmd.kind === "save") {
      guard();
      if (cmd.kind === "remove") delete entry.evidence;
      entry.evidenceRevision = randomUUID();
      if (
        !this.r.db
          .prepare(
            "UPDATE research_tray SET body=? WHERE office=? AND id=? AND body=?",
          )
          .run(JSON.stringify(entry), o, cmd.id, body).changes
      )
        throw Error();
      this.clear(o);
    }
    return {
      sample,
      allowed,
      revision: entry.evidenceRevision ?? "",
      saved:
        entry.evidence && allowed.includes(entry.evidence.source.url)
          ? entry.evidence
          : null,
      unavailable:
        !!entry.evidence && !allowed.includes(entry.evidence.source.url),
      stale:
        !!entry.evidence && this.now() - entry.evidence.at >= 30 * 86400000,
      preview,
    };
  }
}
