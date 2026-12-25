import type { WorkProject } from "../projects/taskHandoff";

export function monthlyCounts(text: string) {
  if (text.length > 3000) return;
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 3 || lines.length > 14) return;
  const markdown = lines[0].trim().startsWith("|");
  const divider = markdown ? "|" : lines[0].includes("\t") ? "\t" : ",";
  const rows = lines.map((line) => {
    const trimmed = line.trim();
    if (markdown && !(trimmed.startsWith("|") && trimmed.endsWith("|")))
      return [];
    return (markdown ? trimmed.slice(1, -1) : trimmed)
      .split(divider)
      .map((s) => s.trim());
  });
  if (rows.some((cells) => cells.length !== 2)) return;
  const [date, metric] = rows.shift()!;
  if (!/^month$/i.test(date) || !/^\p{L}[\p{L}\p{M} 0-9-]{0,39}$/u.test(metric))
    return;
  if (markdown && !rows.shift()!.every((cell) => /^:?-{3,}:?$/.test(cell)))
    return;
  if (rows.length < 2 || rows.length > 12) return;
  const values: { month: string; count: number }[] = [];
  let last: number | undefined;
  for (const [month, raw] of rows) {
    if (
      !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month) ||
      !/^(0|[1-9]\d{0,11})$/.test(raw)
    )
      return;
    const serial = Number(month.slice(0, 4)) * 12 + Number(month.slice(5));
    if (last !== undefined && serial !== last + 1) return;
    last = serial;
    values.push({ month, count: Number(raw) });
  }
  const first = values[0].count;
  const delta = values.at(-1)!.count - first;
  return { metric, values, delta, ratio: first === 0 ? null : delta / first };
}

export function reviewedCounts(p: WorkProject, i: number) {
  const proof = p.comparisons[i];
  const last = proof?.versions.at(-1);
  if (
    !last ||
    !proof.current ||
    !proof.bound ||
    !proof.valid ||
    !proof.chainCurrent ||
    p.memory.stale ||
    p.state === "Canceled" ||
    (p.state === "Complete" && !p.acceptedInternally) ||
    (p.state === "Ready" && !p.reviewDigest)
  )
    return;
  let text = p.attachment;
  let source = "Shared project reference";
  if (p.document) {
    const entry = p.log[last.entry];
    if (
      p.document.state !== "Released" ||
      last.hash !== p.document.releasedHash ||
      entry?.person !== "Owner" ||
      entry.kind !== "draft" ||
      entry.ticket !== p.tickets[i].id ||
      entry.digest !== last.hash ||
      entry.text !== p.tickets[i].output
    )
      return;
    text = entry.text;
    source = "Text released by you";
  }
  if (!text) return;
  const series = monthlyCounts(text);
  return series && { ...series, source };
}
