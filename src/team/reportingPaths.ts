import type { Seat } from "../../server/team/organization.ts";

// Both the draft and the server use the same manager and trimmed seat names.
export function reportingPaths(seats: Seat[], boss: string) {
  const leads = new Map(seats.map((row) => [row.name.trim(), row.lead.trim()]));
  const paths = new Map<string, string[]>();
  const names = [boss, ...seats.map((row) => row.name.trim())].map((name) =>
    name.toLowerCase(),
  );
  if (names.includes("") || new Set(names).size !== names.length)
    return { paths, issue: "Give each person a unique name." };
  for (const name of leads.keys()) {
    const path = [name];
    while (path.at(-1) !== boss) {
      const next = leads.get(path.at(-1)!);
      if (!next || path.includes(next))
        return {
          paths,
          issue:
            "Check Reports to for " +
            name +
            ". Every reporting line must reach " +
            boss +
            " without a loop.",
        };
      path.push(next);
    }
    paths.set(name, path.slice(1));
  }
  return { paths, issue: "" };
}
