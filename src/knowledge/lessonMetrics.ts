import type { OfficeService } from "../../server/operations/officeService";
type View = ReturnType<OfficeService["view"]>;
type Project = View["projects"][number];
type Lesson = Pick<View["lessons"][number], "id" | "employee" | "project">;

// Each version gets its own immutable lesson ID. A selection alone proves no use.
export function lessonOutcomes(lesson: Lesson, projects: Project[]) {
  return projects
    .flatMap((p) => {
      if (p.id === lesson.project || !p.lessonIds?.includes(lesson.id))
        return [];
      const receipts = (p.receipts ?? []).filter(
        (r) =>
          r.stage === "Assigned" &&
          r.actor === lesson.employee &&
          r.memory?.includes(lesson.id),
      );
      if (!receipts.length) return [];
      let drafts = 0,
        returned = 0,
        approved = 0,
        unverified = 0,
        unknown = 0,
        tokens = 0;
      const seen = new Set<string>();
      for (const r of receipts) {
        if (seen.has(r.event)) continue;
        seen.add(r.event);
        if (r.tokens === undefined) unknown++;
        else tokens += r.tokens;
        const matches = p.comparisons.flatMap((c) =>
          c.versions.flatMap((v, index) => {
            const entry = p.log[v.entry];
            return entry?.kind === "draft" &&
              entry.person === r.actor &&
              entry.event === r.event
              ? [{ c, v, index }]
              : [];
          }),
        );
        if (matches.length !== 1) {
          unverified++;
          continue;
        }
        drafts++;
        const { c, v, index } = matches[0];
        if (
          p.memory.stale ||
          p.state === "Canceled" ||
          !c.chainCurrent ||
          v.findings.some((i) => c.issues[i])
        ) {
          unverified++;
          continue;
        }
        if (v.findings.some((i) => p.log[i]?.returned)) returned++;
        else if (c.valid && index === c.versions.length - 1) approved++;
      }
      const state = p.memory.stale
        ? "Source changed"
        : p.state === "Canceled"
          ? "Canceled"
          : unverified
            ? "Check evidence"
            : p.acceptedInternally
              ? "Accepted internally"
              : p.state === "Ready"
                ? "Waiting for you"
                : p.state === "Complete"
                  ? "Check acceptance"
                  : p.state;
      return [
        {
          id: p.id,
          goal: p.goal,
          state,
          drafts,
          returned,
          approved,
          unverified,
          tokens,
          unknown,
          at: Math.max(...receipts.map((r) => r.at)),
        },
      ];
    })
    .sort((a, b) => b.at - a.at);
}
