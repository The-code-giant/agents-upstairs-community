// Candidate IDs only. The host supplies already authorized, current records.
const noise = new Set(
  "a an and are as at be been but by can could did do does for from had has have he her here how i if in into is it its like me my of on or our please she should so tell than that the their them then there these they this to us was we were what when where which who why will with would you your about any give help check need want show".split(
    " ",
  ),
);
const terms = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
const fold = (value: string) =>
  value.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();

// null means an incomplete constraint. Never broaden it into a keyword search.
export function notePhrases(query: string): RegExp[] | null {
  const patterns: RegExp[] = [];
  let start = -1;
  let close = "";
  for (const match of query.matchAll(/["“”]/gu)) {
    if (start === -1) {
      if (match[0] === "”") return null;
      close = match[0] === "“" ? "”" : '"';
      start = match.index + 1;
    } else {
      if (match[0] !== close) return null;
      const phrase = fold(query.slice(start, match.index));
      if (!phrase) return null;
      const literal = phrase.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
      patterns.push(
        new RegExp(
          "(?<![\\p{L}\\p{M}\\p{N}_])" + literal + "(?![\\p{L}\\p{M}\\p{N}_])",
          "u",
        ),
      );
      start = -1;
    }
  }
  return start === -1 ? patterns : null;
}

export function candidates(
  query: string,
  rows: readonly { id: string; text: string }[],
) {
  const wanted = [
    ...new Set(terms(query).filter((t) => !noise.has(t) && t.length >= 2)),
  ].slice(0, 12);
  const phrases = notePhrases(query);
  if (!phrases || (!wanted.length && !phrases.length)) return [];
  const hits: { id: string; score: number }[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const excerpt = row.text.slice(0, 480);
    if (phrases.length) {
      const visible = fold(excerpt);
      if (!phrases.every((pattern) => pattern.test(visible))) continue;
    }
    const words = new Set(terms(excerpt));
    const score = phrases.length + wanted.filter((t) => words.has(t)).length;
    const key = excerpt.trim().toLowerCase();
    if (!score || seen.has(key)) continue;
    seen.add(key);
    hits.push({ id: row.id, score });
  }
  return hits
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((h) => h.id);
}

export type CitationEdge = {
  from: string;
  to: string;
  via: string;
  kind: "co-cited";
};
export function adjacent(
  direct: readonly string[],
  edges: readonly CitationEdge[],
) {
  const seen = new Set(direct);
  const result: CitationEdge[] = [];
  for (const edge of edges) {
    if (
      edge.kind !== "co-cited" ||
      !direct.includes(edge.from) ||
      seen.has(edge.to)
    )
      continue;
    seen.add(edge.to);
    result.push(edge);
    if (result.length === 3) break;
  }
  return result;
}
