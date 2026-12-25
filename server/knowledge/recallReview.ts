import { staleNotes as stale } from "../../src/conversation/chatIntent.ts";
import { createHash } from "node:crypto";
import { z } from "zod";
import { adjacent, notePhrases, type CitationEdge } from "../../sdk/knowledge/recall.ts";
import type { Office } from "../../src/contracts.ts";
import type { Conversations } from "../conversation/conversations.ts";
import { Notebook } from "./notebook.ts";
import { resolver } from "./chatMemory.ts";
import { traceMemory } from "./workMemory.ts";

const selection = z
  .object({
    digest: z.string().length(64),
    ids: z.array(z.string().max(64)).max(3),
  })
  .strict();
export function reviewNotes(
  c: Conversations,
  o: Office,
  person: string,
  query: string,
) {
  const notes = new Notebook(c);
  const direct = notes.recall(o, person, query);
  const seeds = direct
    .filter((n) => n.scope === "company")
    .map((n) => n.reference);
  const edges: CitationEdge[] = [];
  const db = c.r.db;
  // Only this employee's accepted objective or workflow citations may supply a link.
  if (seeds.length && notePhrases(query)?.length === 0)
    for (const row of db
      .prepare(
        `SELECT w.event,json_extract(w.body,'$.memory') pins
 FROM work w WHERE w.office=? AND (w.event LIKE 'task-%' OR w.event LIKE 'flow-%')
 AND json_extract(w.body,'$.employee')=? AND json_extract(w.body,'$.state')='Accepted'
 AND json_extract(w.body,'$.event')=w.event
 AND NOT EXISTS (SELECT 1 FROM conflicts f WHERE f.office=w.office AND f.event=w.event)
 AND EXISTS(SELECT 1 FROM json_each(w.body,'$.memory.notes') WHERE value IN (SELECT value FROM json_each(?)))
 ORDER BY w.rowid DESC LIMIT 40`,
      )
      .all(o, person, JSON.stringify(seeds))) {
      const pins = JSON.parse(String(row.pins));
      if (
        !Array.isArray(pins?.notes) ||
        !Array.isArray(pins.lessons) ||
        pins.notes.length > 3 ||
        traceMemory(db, o, pins).stale
      )
        continue;
      for (const from of seeds.filter((id) => pins.notes.includes(id)))
        for (const to of pins.notes)
          edges.push({ from, to, via: String(row.event), kind: "co-cited" });
    }
  const related = adjacent(seeds, edges);
  const ids = [...direct.map((n) => n.reference), ...related.map((n) => n.to)];
  const evidence = resolver(c, o, person)(ids);
  const items = ids.map((reference, i) => {
    const n = evidence[i];
    if (n.status !== "Current" || n.revision !== reference) throw Error(stale);
    const edge = related.find((e) => e.to === reference);
    return {
      reference,
      scope: n.scope,
      text: n.excerpt,
      source: n.source,
      linkedFrom: edge?.from,
      via: edge?.via,
    };
  });
  const digest = createHash("sha256")
    .update(JSON.stringify([o, person, query, items]))
    .digest("hex");
  return { items, digest };
}
export function selectedNotes(
  c: Conversations,
  o: Office,
  person: string,
  query: string,
  raw: unknown,
) {
  const parsed = selection.safeParse(raw);
  if (!parsed.success) throw Error(stale);
  const current = reviewNotes(c, o, person, query);
  const { digest, ids } = parsed.data;
  const matches = current.items.filter((n) => ids.includes(n.reference));
  if (digest !== current.digest || matches.length !== ids.length)
    throw Error(stale);
  return matches.map(({ scope, reference, text }) => ({
    scope,
    reference,
    text,
  }));
}
