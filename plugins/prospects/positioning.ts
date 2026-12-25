import { randomUUID } from "node:crypto";
import { z } from "zod";
import { PageReader, type PageSource } from "../../server/research/publicPage.ts";
import { screenNote } from "../../server/workspace/vault.ts";
import type { Office } from "../../src/contracts.ts";
import type { Runner } from "../../server/runtime/runner.ts";

const revision = z.union([z.literal(""), z.string().uuid()]);
const statement = z.strictObject({
  line: z.number().int().positive(),
  text: z
    .string()
    .trim()
    .min(2)
    .max(160)
    .regex(/^[^\p{C}]+$/u),
});
const command = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("view") }),
  z.strictObject({
    kind: z.literal("preview"),
    url: z.string().max(320),
    revision,
    confirm: z.literal(true),
  }),
  z.strictObject({
    kind: z.literal("save"),
    token: z.string().uuid(),
    offer: statement,
    audience: statement.nullable(),
    confirm: z.literal(true),
  }),
  z.strictObject({ kind: z.literal("discard"), token: z.string().uuid() }),
  z.strictObject({ kind: z.literal("remove"), revision: z.string().uuid() }),
  z.strictObject({ kind: z.literal("copy"), revision: z.string().uuid() }),
]);
type Field = z.infer<typeof statement>;
type Quote = Field & { original: string };
type Profile = {
  offer: Quote;
  audience: Quote | null;
  source: PageSource;
  at: number;
};
type Draft = {
  lines: { line: number; text: string }[];
  offer: Field;
  audience: Field | null;
  token: string;
  expires: number;
  source: PageSource;
};
type Pending = {
  timer: NodeJS.Timeout;
  draft: Draft;
  revision: string;
  epoch: number;
};
export function suggest(lines: string[]) {
  const choices = lines.flatMap((text, i) => {
    if (
      text.length < 3 ||
      text.length > 500 ||
      /^(home|menu|sign in|cookies?|privacy|contact us|learn more|terms|book now|our services)$/i.test(
        text,
      )
    )
      return [];
    try {
      screenNote(text);
    } catch {
      return [];
    }
    return [{ line: i + 1, text }];
  });
  const audiencePattern = /\b(?:for|helps?|serves?)\s+([^.!?]{3,160})/i;
  const match = choices.find(
    (x) =>
      audiencePattern.test(x.text) &&
      !/(?:\bfor free\b|\bfor more\b)/i.test(x.text),
  );
  const main = match ?? choices.find((x) => x.text.length >= 18) ?? choices[0];
  if (!main) throw Error();
  const audience = match?.text
    .match(audiencePattern)?.[1]
    .split(/\s+(?:to|with|who)\s+/i)[0]
    .trim();
  return {
    lines: choices,
    offer: { line: main.line, text: main.text.slice(0, 160) },
    audience:
      match && audience && audience.length >= 2
        ? { line: match.line, text: audience }
        : null,
  };
}
export class Positioning {
  private pending = new Map<Office, Pending>();
  private generations = new Map<string, number>();
  private version = 0;
  private pages: PageReader;
  constructor(
    private r: Runner,
    private now = Date.now,
    reader?: PageReader,
  ) {
    this.pages =
      reader ?? new PageReader(r.lab.examples, (o) => r.holds.state(o));
    r.db.exec(
      "CREATE TABLE IF NOT EXISTS sales_profile(office TEXT PRIMARY KEY, revision TEXT NOT NULL, body TEXT)",
    );
  }
  clear(scope = "*") {
    this.pages.clear(scope);
    if (scope === "*") {
      for (const p of this.pending.values()) clearTimeout(p.timer);
      this.pending.clear();
      this.version++;
    } else {
      clearTimeout(this.pending.get(scope as Office)?.timer);
      this.pending.delete(scope as Office);
      this.generations.set(scope, (this.generations.get(scope) ?? 0) + 1);
    }
  }
  private current(o: Office) {
    const row = this.r.db
      .prepare("SELECT revision,body FROM sales_profile WHERE office=?")
      .get(o);
    return {
      revision: String(row?.revision ?? ""),
      profile: row?.body ? (JSON.parse(String(row.body)) as Profile) : null,
    };
  }
  private write(o: Office, prior: string, profile: Profile | null) {
    const value = profile ? JSON.stringify(profile) : null;
    const id = randomUUID();
    const result = prior
      ? this.r.db
          .prepare(
            "UPDATE sales_profile SET revision=?,body=? WHERE office=? AND revision=?",
          )
          .run(id, value, o, prior)
      : this.r.db
          .prepare("INSERT OR IGNORE INTO sales_profile VALUES(?,?,?)")
          .run(o, id, value);
    if (!result.changes) throw Error();
    this.clear(o);
  }
  async run(
    o: Office,
    input: unknown,
    check: () => void,
    signal: AbortSignal,
    confirm?: (info: string) => Promise<boolean>,
  ) {
    const cmd = command.parse(input);
    const enabled = () =>
      !!this.r.db.prepare("SELECT 1 FROM sales_grant WHERE office=?").get(o);
    check();
    if (!enabled()) throw Error();
    const current = this.current(o),
      choices = this.pages.choices(o);
    const h = this.r.holds.state(o),
      version = this.version,
      generation = this.generations.get(o);
    const guard = () => {
      check();
      const state = this.r.holds.state(o);
      if (
        signal.aborted ||
        h.held ||
        state.held ||
        state.revision !== h.revision ||
        version !== this.version ||
        generation !== this.generations.get(o) ||
        !enabled() ||
        this.current(o).revision !== current.revision
      )
        throw Error();
    };
    let preview: Draft | null = null;
    let copy: string | null = null;
    if (cmd.kind === "preview") {
      guard();
      if (cmd.revision !== current.revision || !choices.urls.includes(cmd.url))
        throw Error();
      if (
        !choices.sample &&
        confirm &&
        !(await confirm("Read sales page once: " + cmd.url))
      )
        throw Error();
      guard();
      const result = await this.pages.preview(
        o,
        {
          kind: "readPage",
          employee: "sales-owner",
          url: cmd.url,
          confirm: true,
        },
        guard,
        signal,
      );
      guard();
      this.pages.consume(result.token);
      preview = {
        ...suggest(result.lines),
        source: result.source,
        token: randomUUID(),
        expires: this.now() + 600000,
      };
      clearTimeout(this.pending.get(o)?.timer);
      this.pending.set(o, {
        timer: setTimeout(() => this.pending.delete(o), 600000).unref(),
        draft: preview,
        revision: current.revision,
        epoch: h.revision,
      });
    }
    if (cmd.kind === "save" || cmd.kind === "discard") {
      const p = this.pending.get(o);
      if (cmd.kind === "discard") {
        if (p?.draft.token === cmd.token) {
          clearTimeout(p.timer);
          this.pending.delete(o);
        }
      } else {
        if (!p || p.draft.token !== cmd.token) throw Error();
        guard();
        if (
          p.revision !== current.revision ||
          p.epoch !== h.revision ||
          p.draft.expires <= this.now() ||
          !choices.urls.includes(p.draft.source.url)
        )
          throw Error();
        const quote = (f: Field) => {
          const original = p.draft.lines.find((x) => x.line === f.line)?.text;
          if (!original) throw Error();
          screenNote(f.text);
          return { ...f, original };
        };
        this.write(o, p.revision, {
          offer: quote(cmd.offer),
          audience: cmd.audience ? quote(cmd.audience) : null,
          source: p.draft.source,
          at: this.now(),
        });
      }
    }
    if (cmd.kind === "remove") this.write(o, cmd.revision, null);
    if (cmd.kind === "copy") {
      guard();
      if (cmd.revision !== current.revision || !current.profile?.audience)
        throw Error();
      copy = current.profile.audience.text;
    }
    return { ...this.current(o), ...choices, held: h.held, preview, copy };
  }
}
