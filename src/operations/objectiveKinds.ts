export const kinds = ["short", "long", "referenced"] as const;
export type ObjectiveKind = (typeof kinds)[number];
export const kindNames = {
  short: "Short objectives",
  long: "Longer objectives",
  referenced: "Objectives with references",
};
export const kindHints = {
  short: "Up to 400 characters without extra references.",
  long: "401–1,500 characters without extra references.",
  referenced: "Up to 1,500 characters with added notes, checklists or reviewed lessons.",
};
export function classifyBrief(
  goal: string,
  sources: string[],
): ObjectiveKind | undefined {
  if (!goal || goal.length > 1500) return;
  if (sources.length) return "referenced";
  return goal.length <= 400 ? "short" : "long";
}
