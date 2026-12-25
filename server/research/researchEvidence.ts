export function researchEvidence(
  lines: string[],
  question: string,
): { line: number; text: string }[] {
  const MAX_LINES = 36,
    MAX_CHARS = 4600,
    MAX_ITEM = 360;
  if (!lines.length) return [];
  const CJK = /[\u3040-\u30ff\u3400-\u9fff]/g,
    CJK_START = /^[\u3040-\u30ff\u3400-\u9fff]/;
  const TOK = /[\u3040-\u30ff\u3400-\u9fff]+|[\p{L}\p{N}]{2,}/gu;
  const JUNK =
    /\b(?:cookies?|consent|gdpr|ccpa|privacy policy|terms of (?:service|use)|all rights reserved|accept all|reject all|manage preferences|opt[- ]?out|do not sell|skip to (?:main|content)|sign (?:in|up)|log ?in|back to top|toggle navigation|subscribe|follow us|enable javascript|datenschutz|impressum)\b|mentions l[ée]gales|politique de confidentialit[ée]|pol[íi]tica de privacidad|©|プライバシーポリシー|利用規約|クッキー|隐私政策/i;
  const NAV =
    /^(?:home|about|menu|close|search|log ?in|sign (?:in|up)|register|contact|careers|blog|press|help|faq|legal|privacy|terms|sitemap|share|next|prev(?:ious)?|more|learn more|read more|get started|accueil|kontakt|über uns|ホーム|ログイン|メニュー|首页|登录)$/i;
  const CUE =
    /\b(?:platform|product|features?|solutions?|workflows?|pricing|plans?|enterprise|api|sdk|integrat\w*|automat\w*|secur\w*|real-?time|analytic\w*|dashboard|built for|designed for|how it works|step \d|helps?|enables?|supports?|customers?|teams?|founded|mission|trusted by|soc ?2|iso|funktion\w*|preise)\b|fonctionnalit[ée]s?|caracter[íi]sticas|特徴|機能|仕組み|料金|導入|特点|功能|原理|定价/i;
  const SPEC =
    /(?:\d+(?:[.,]\d+)?\s*(?:%|\+|(?:ms|x|k|m|b|gb|tb|usd|eur|days?|hours?|minutes?|users?|teams?|customers?|countries)\b|[円元分秒日時社万])|[$€£¥]\s*\d)/i;
  const STOP = new Set([
    "what",
    "how",
    "why",
    "who",
    "when",
    "where",
    "which",
    "the",
    "and",
    "for",
    "with",
    "that",
    "this",
    "from",
    "are",
    "was",
    "were",
    "does",
    "did",
    "can",
    "will",
    "about",
    "into",
    "your",
    "their",
    "our",
    "its",
    "has",
    "have",
    "been",
  ]);
  const clamp = (s: string) => {
    if (s.length <= MAX_ITEM) return s;
    const c = s.slice(0, MAX_ITEM - 1),
      sp = c.lastIndexOf(" ");
    return (sp > 216 ? c.slice(0, sp) : c).trimEnd() + "…";
  };
  const tokenize = (s: string): string[] => {
    const out: string[] = [];
    for (const m of s.toLowerCase().match(TOK) ?? []) {
      if (CJK_START.test(m)) {
        if (m.length === 1) out.push(m);
        else
          for (let i = 0; i < m.length - 1 && i < 40; i++)
            out.push(m.slice(i, i + 2));
      } else if (!STOP.has(m)) out.push(m);
    }
    return out;
  };
  type Item = {
    idx: number;
    line: number;
    text: string;
    key: string;
    eff: number;
    toks: string[];
    sent: boolean;
    short: boolean;
    score: number;
  };
  const qToks = new Set(tokenize(question)),
    items: Item[] = [],
    df = new Map<string, number>();
  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? "")
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!raw) continue;
    const text = clamp(raw),
      key = text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
    if (!key) continue;
    const eff = text.length + (text.match(CJK) ?? []).length * 1.5,
      toks = tokenize(text);
    const sent = /[.!?。！？;:]/.test(text) && eff >= 28,
      short = eff < 26 && !sent && !/\d/.test(text);
    for (const t of new Set(toks)) df.set(t, (df.get(t) ?? 0) + 1);
    items.push({
      idx: items.length,
      line: i + 1,
      text,
      key,
      eff,
      toks,
      sent,
      short,
      score: 0,
    });
  }
  const n = items.length;
  if (!n) return [];
  for (let i = 0; i < n; i++) {
    const it = items[i],
      pos = n > 1 ? i / (n - 1) : 0,
      uniq = new Set(it.toks);
    const prevS = i > 0 && items[i - 1].short,
      nextS = i + 1 < n && items[i + 1].short;
    const nextL =
      i + 1 < n && items[i + 1].eff >= 45 && !JUNK.test(items[i + 1].text);
    const letters = (it.text.match(/[\p{L}\p{N}]/gu) ?? []).length;
    const isJunk = JUNK.test(it.text),
      isNav = NAV.test(it.text);
    const isHead =
      !isJunk &&
      !isNav &&
      !it.sent &&
      it.eff >= 5 &&
      it.eff <= 95 &&
      !/[,;]$/.test(it.text) &&
      (nextL || /^#{1,4}\s/.test(it.text) || (i === 0 && it.eff >= 10));
    let s = 0,
      qHits = 0,
      qScore = 0;
    for (const t of uniq)
      if (qToks.has(t)) {
        qHits++;
        qScore += Math.log(1 + n / (1 + (df.get(t) ?? 1)));
      }
    s +=
      Math.min(8, qScore * 1.4) +
      Math.min(3, qHits * 0.6) +
      (it.sent ? 3.2 : 0) +
      (it.eff >= 40
        ? 2.2
        : it.eff >= 22
          ? 0.8
          : !isHead && it.eff < 14
            ? -1.2
            : 0);
    if (uniq.size >= 4)
      s += Math.min(2, (uniq.size / Math.max(1, it.toks.length)) * 2);
    if (isHead) s += 2.6;
    if (CUE.test(it.text)) s += 2.0;
    if (SPEC.test(it.text)) s += 1.8;
    if (/[:—–-] /.test(it.text) && it.eff >= 26) s += 0.8;
    if (pos <= 0.18 && (isHead || it.sent)) s += 1.0;
    if (isJunk) s -= 14;
    if (isNav) s -= 8;
    if (/^https?:\/\/\S+$/i.test(it.text)) s -= 7;
    if ((it.text.match(/[|•·›»]/g) ?? []).length >= 3) s -= 6;
    if (letters < 3 || letters / it.text.length < 0.45) s -= 7;
    if (it.short && (prevS || nextS)) s -= 4.5;
    if ((pos < 0.08 || pos > 0.88) && it.short) s -= 2.5;
    it.score = s;
  }
  const best = new Map<string, Item>();
  for (const it of items) {
    if (it.score <= 0) continue;
    const cur = best.get(it.key);
    if (
      !cur ||
      it.score > cur.score ||
      (it.score === cur.score && it.line < cur.line)
    )
      best.set(it.key, it);
  }
  const pool = [...best.values()],
    cmp = (a: Item, b: Item) => b.score - a.score || a.line - b.line;
  const bands = Math.min(6, Math.max(1, Math.ceil(n / 8)));
  const buckets: Item[][] = Array.from({ length: bands }, () => []);
  for (const it of pool)
    buckets[Math.min(bands - 1, Math.floor((it.idx * bands) / n))].push(it);
  for (const b of buckets) b.sort(cmp);
  const picked: Item[] = [],
    used = new Set<number>();
  let chars = 0;
  const take = (it: Item) => {
    if (
      used.has(it.line) ||
      picked.length >= MAX_LINES ||
      chars + it.text.length > MAX_CHARS
    )
      return;
    used.add(it.line);
    picked.push(it);
    chars += it.text.length;
  };
  for (let r = 0; r < 2; r++) for (const b of buckets) if (b[r]) take(b[r]);
  for (const it of pool.sort(cmp)) {
    if (picked.length >= MAX_LINES) break;
    take(it);
  }
  return picked
    .sort((a, b) => a.line - b.line)
    .map(({ line, text }) => ({ line, text }));
}
