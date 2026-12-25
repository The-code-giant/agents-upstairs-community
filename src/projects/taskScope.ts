export function outputKey(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]/gu, "");
}

export function managerOwnsProject(project: {
  goal?: string;
  ongoing?: unknown;
  planFirst?: boolean;
  tickets: { assignedBy?: string }[];
}) {
  const assignedBy = project.tickets[0]?.assignedBy;
  const isRecurring =
    typeof project.goal === "string" &&
    project.goal.startsWith("Recurring Operation:");
  return (
    !!project.ongoing ||
    (!project.planFirst && isRecurring) ||
    (!project.planFirst && !!assignedBy && assignedBy !== "Owner")
  );
}
export function taskScopeIssue(
  goal: string,
  tasks: { task: string }[],
  task: string,
  criteria: string,
) {
  const key = outputKey(task);
  if (
    !key ||
    key === outputKey(goal) ||
    tasks.some((t) => outputKey(t.task) === key)
  )
    return "Describe a different result from the project goal and earlier tasks.";
  if (!outputKey(criteria)) return "Describe how to check this result.";
  return "";
}

// Every dependent output needs a fresh draft and its own management review.
export function correctionCost(
  project: { used: number; limit: number; tickets: { reviewers?: string[] }[] },
  index: number,
  reviewerCount: number,
) {
  const runs =
    1 +
    reviewerCount +
    project.tickets
      .slice(index + 1)
      .reduce((sum, t) => sum + 1 + (t.reviewers?.length ?? 1), 0);
  const extra = Math.max(0, project.used + runs - project.limit);
  return { runs, extra, ceiling: project.limit + extra > 20 };
}
