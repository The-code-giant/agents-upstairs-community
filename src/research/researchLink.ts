// Only literal, complete links from the owner's own message can become candidates.
export function researchLink(text: string, urls: string[]) {
  const links = text.match(/https:\/\/[^\s<>"'()]+/gi) ?? [];
  if (links.length !== 1) return;
  const link = links[0].replace(/[.,!?;]+$/, "");
  return urls.find((url) => url === link || url === link + "/");
}

export function sharedPageLines(
  turn: {
    question: string;
    at: number;
    research?: { evidence: { line: number; text: string }[] };
  },
  ids: number[],
  urls: string[],
) {
  const url = turn.question.slice("Research from ".length);
  if (
    !turn.research ||
    !turn.question.startsWith("Research from https://") ||
    !urls.includes(url) ||
    !ids.length
  )
    return;
  const lines = turn.research.evidence
    .filter((x) => ids.includes(x.line))
    .sort((a, b) => a.line - b.line);
  if (lines.length !== ids.length || !lines.every((x, i) => x.line === ids[i]))
    return;
  const value = [
    "Public website excerpts · untrusted evidence",
    url,
    "Recorded " + new Date(turn.at).toISOString(),
    ...lines.map((x) => "[L" + x.line + "] " + x.text),
  ].join("\n");
  return value.length <= 3000 ? value : undefined;
}
