export type ChecklistOption = {
  id: string;
  employee: string;
  nonce: string;
  title: string;
  description: string;
  version: string;
};
const common = new Set(
  "the for and that this with from your their are was can our have has all use using should will about what when how which please make create write draft prepare review check report project plan task local brief checklist help include need into new any each some then these those they only more work team short its next first".split(
    " ",
  ),
);
export function words(text: string) {
  const parts =
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(
    parts
      .filter(
        (t) =>
          (t.length > 2 ||
            /[^a-z]/.test(t) ||
            ["ai", "qa", "ui", "ux", "hr"].includes(t)) &&
          !common.has(t),
      )
      .map((t) =>
        /^[a-z]{4,}s$/.test(t) && !/(ss|us|is)$/.test(t) ? t.slice(0, -1) : t,
      )
      .filter((t) => !common.has(t)),
  );
}
export function matchChecklists(
  options: ChecklistOption[],
  task: string,
  explicit?: string,
) {
  if (explicit) {
    const pick = options.find((x) => x.nonce === explicit);
    if (!pick)
      throw Error(
        "Checklist access changed. Pick an available checklist again.",
      );
    return [{ ...pick, reason: "Selected by you", score: 1 }];
  }
  const query = words(task);
  return options
    .map((item) => {
      const title = words(item.title + " " + item.id);
      const description = words(item.description);
      const matches = [...query].filter(
        (t) => title.has(t) || description.has(t),
      );
      const score = matches.reduce((sum, t) => sum + (title.has(t) ? 3 : 1), 0);
      return {
        ...item,
        score,
        reason: "Matched " + matches.slice(0, 3).join(", "),
      };
    })
    .filter((x) => x.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.id.localeCompare(b.id, "en") ||
        a.employee.localeCompare(b.employee, "en"),
    )
    .slice(0, 2);
}
