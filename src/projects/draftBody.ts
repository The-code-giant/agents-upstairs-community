// Match exactly two string fields, in either order. A general JSON.parse
// would silently drop a duplicate key and hide part of the submitted work.
const field = /"(action|returnedDraft)"\s*:\s*("(?:[^"\\]|\\.)*")/;
const delivery = new RegExp(
  "^\\s*\\{\\s*" + field.source + "\\s*,\\s*" + field.source + "\\s*\\}\\s*$",
);

/** Display only. The saved response is still the source for evidence and approval. */
export function draftBody(raw: string): string {
  const fields = delivery.exec(raw);
  if (!fields || fields[1] === fields[3]) return raw;
  const [, first, a, , b] = fields;
  const [action, body] = first === "action" ? [a, b] : [b, a];
  if (action !== '"deliver"') return raw;
  try {
    // Some older drafts mix JSON escapes with literal line breaks and tabs.
    // Repair only inside this quoted value, then decode exactly once.
    const text: string = JSON.parse(
      body.replaceAll("\r", "\\r").replaceAll("\n", "\\n").replaceAll("\t", "\\t"),
    );
    return text.trim() ? text : raw;
  } catch {
    return raw;
  }
}
