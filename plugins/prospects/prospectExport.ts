import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { ContactDirectory } from "./contactEvidence.ts";
import { prospects } from "./prospects.ts";
import type { Office } from "../../src/contracts.ts";
import type { Runner } from "../../server/runtime/runner.ts";
const field = z.enum([
  "domain",
  "name",
  "role",
  "email",
  "source",
  "observed",
  "provider",
  "result",
  "checked",
]);
const unique = (a: string[]) => new Set(a).size === a.length;
const preview = z.strictObject({
  kind: z.literal("preview"),
  fields: z.array(field).min(1).max(9).refine(unique),
  ids: z.array(z.string().uuid()).min(1).max(50).refine(unique),
  format: z.enum(["csv", "json"]),
});
const schema = z.discriminatedUnion("kind", [
  preview,
  z.strictObject({ kind: z.literal("discard"), ticket: z.string().uuid() }),
  z.strictObject({
    kind: z.literal("download"),
    ticket: z.string().uuid(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    confirm: z.literal(true),
  }),
]);
type Selection = z.infer<typeof preview>;
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
function cell(s: string) {
  const safe =
    /^[\s\p{Cf}\p{Cc}]*[=+@\-＝＋－＠|−]/u.test(s) || /^[\t\r\n]/.test(s)
      ? "'" + s
      : s;
  return '"' + safe.replaceAll('"', '""') + '"';
}
export class ProspectExport {
  private pending = new Map<
    Office,
    {
      ticket: string;
      session: string;
      selection: Selection;
      digest: string;
      expires: number;
      epoch: number;
      timer: NodeJS.Timeout;
    }
  >();
  constructor(
    private runner: Runner,
    private now = Date.now,
    private directory = (o: Office) =>
      new ContactDirectory(runner.lab.examples, undefined, o),
  ) {
    runner.db.exec(
      "CREATE TABLE IF NOT EXISTS prospect_previews(office TEXT,at INTEGER,digest TEXT,quantity INTEGER,format TEXT);CREATE TABLE IF NOT EXISTS prospect_exports(office TEXT,at INTEGER,digest TEXT,quantity INTEGER,format TEXT)",
    );
  }
  clear(scope = "*") {
    for (const [office, p] of this.pending)
      if (scope === "*" || scope === office) {
        clearTimeout(p.timer);
        this.pending.delete(office);
      }
  }
  private render(o: Office, s: Selection) {
    const rows = prospects(
      this.runner.db,
      o,
      { kind: "read" },
      this.directory(o),
    ).rows;
    const selected = s.ids.map((id) => {
      const row = rows.find((r) => r.contacts.revision === id);
      const person = row?.contacts.choices.find(
        (p) => p.token && p.token === row.contacts.approved,
      );
      if (
        !row ||
        !person ||
        !person.check ||
        !person.email ||
        !person.observed ||
        !person.source
      )
        throw Error();
      const data = {
        domain: row.domain,
        name: person.name,
        role: person.role,
        email: person.email,
        source: person.source,
        observed: person.observed,
        provider: person.check.provider,
        result: person.check.result,
        checked: person.check.date,
      };
      return Object.fromEntries(s.fields.map((f) => [f, data[f]]));
    });
    const text =
      s.format === "json"
        ? JSON.stringify(selected, null, 2)
        : [s.fields, ...selected.map((x) => s.fields.map((f) => x[f]))]
            .map((r) => r.map(cell).join(","))
            .join("\r\n") + "\r\n";
    return { text, digest: hash(text), format: s.format };
  }
  run(o: Office, input: unknown, owner: string) {
    if (!owner) throw Error();
    const session = hash(owner);
    const c = schema.parse(input),
      h = this.runner.holds.state(o);
    if (h.held) throw Error();
    if (c.kind === "preview") {
      this.clear(o);
      const result = this.render(o, c);
      this.runner.db
        .prepare("INSERT INTO prospect_previews VALUES(?,?,?,?,?)")
        .run(o, this.now(), result.digest, c.ids.length, result.format);
      const ticket = randomUUID(),
        expires = this.now() + 300000;
      const timer = setTimeout(() => this.clear(o), 300000).unref();
      this.pending.set(o, {
        ticket,
        session,
        expires,
        selection: c,
        epoch: h.revision,
        digest: result.digest,
        timer,
      });
      return { ...result, ticket, ttl: expires - this.now() };
    }
    const p = this.pending.get(o);
    if (!p || p.ticket !== c.ticket || p.session !== session) throw Error();
    this.clear(o);
    if (c.kind === "discard") return null;
    if (
      h.revision !== p.epoch ||
      this.now() >= p.expires ||
      p.digest !== c.digest
    )
      throw Error();
    const result = this.render(o, p.selection);
    if (result.digest !== p.digest) throw Error();
    this.runner.db
      .prepare("INSERT INTO prospect_exports VALUES(?,?,?,?,?)")
      .run(o, this.now(), result.digest, p.selection.ids.length, result.format);
    return result;
  }
}
