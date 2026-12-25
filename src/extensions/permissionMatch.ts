import { words } from "./checklistMatch.ts";
import type { Permission } from "../../server/extensions/managerSkills.ts";
export function matches(p: Pick<Permission, "title">, ...texts: string[]) {
  const queries = texts.map(words);
  const shared = [...words(p.title)].filter((term) =>
    queries.every((q) => q.has(term)),
  );
  return shared.length ? "Matched " + shared.slice(0, 3).join(", ") : undefined;
}
