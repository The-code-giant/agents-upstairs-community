import { backupText, type BackupStatus } from "../recovery/backupStatus.ts";
export type QuotaWait = {
  attempts: number;
  estimated: boolean;
  backup?: BackupStatus;
};
type QuotaWaitProject = {
  quotaWait?: QuotaWait;
  used: number;
  limit: number;
  state?: string;
  tickets?: readonly { output?: string; accepted?: boolean }[];
  reads?: readonly { result?: unknown }[];
};
function savedDraftWaitingReview(p: QuotaWaitProject) {
  if (p.state !== "Review") return false;
  if (
    p.reads?.some((t) =>
      typeof t.result === "string" ? !t.result.trim() : !t.result,
    )
  )
    return false;
  const last = p.tickets?.[p.tickets.length - 1];
  return Boolean(last && !last.accepted && last.output?.trim());
}
export function quotaWaitText(
  p: QuotaWaitProject,
  budget: { nextCheck?: number; reason: string },
  now = Date.now(),
) {
  if (!p.quotaWait) return "";
  const { attempts, estimated, backup } = p.quotaWait;
  const remaining = Math.max(0, p.limit - p.used - attempts);
  const when =
    budget.nextCheck && budget.nextCheck > now
      ? (estimated ? "Estimated next check" : "Next capacity check") +
        " · " +
        new Date(budget.nextCheck).toLocaleString() +
        "."
      : budget.reason
        ? "No retry time confirmed."
        : "Waiting for the host to check capacity.";
  return [
    backup
      ? "Codex reached its limit. " + backupText[backup]
      : "Codex reached its limit. No work was sent to another provider.",
    ...(savedDraftWaitingReview(p) ? ["Draft saved. Review is waiting."] : []),
    attempts +
      " " +
      (attempts === 1 ? "attempt counts" : "attempts count") +
      " toward this project’s limit.",
    remaining
      ? remaining +
        " " +
        (remaining === 1 ? "run" : "runs") +
        " left. " +
        when +
        " Pause in Work to prevent a retry."
      : "No runs left. Review the allowance in Work.",
  ].join(" ");
}
