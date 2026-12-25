export function excerpts(markdown: string) {
  const pieces: string[] = [];
  let i = 0;
  while (i < markdown.length) {
    let end = Math.min(i + 1250, markdown.length);
    if (end < markdown.length) {
      const line = markdown.lastIndexOf("\n", end - 1);
      if (line > i + 600) end = line + 1;
      if (/[\uD800-\uDBFF]/.test(markdown.charAt(end - 1))) end--;
    }
    pieces.push(markdown.slice(i, end));
    i = end;
  }
  return pieces;
}

// Only the editable text block is imported. No YAML execution, embedded HTML or plugins.
export function editedNote(markdown: string) {
  const lines = markdown
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n");
  const fence = lines[10]?.match(/^(~{3,})text$/)?.[1];
  if (
    lines[0] !== "---" ||
    lines[1] !== "companyos: 1" ||
    !/^office: [a-z0-9]+$/.test(lines[2]) ||
    !/^root: [a-f0-9]{64}$/.test(lines[3]) ||
    !/^revision: [a-f0-9]{64}$/.test(lines[4]) ||
    !lines[5]?.startsWith("recorded: ") ||
    lines[6] !== "---" ||
    lines[7] !== "" ||
    !lines[8]?.startsWith("# ") ||
    lines[9] !== "" ||
    !fence ||
    lines.at(-1) !== fence
  )
    throw Error(
      "Choose one exported note. Keep its header and edit only the text block.",
    );
  const text = lines.slice(11, -1).join("\n").trim();
  if (!text || text.length > 1250) throw Error("Use 1 to 1,250 characters.");
  return {
    office: lines[2].slice(8),
    root: lines[3].slice(6),
    revision: lines[4].slice(10),
    text,
  };
}
