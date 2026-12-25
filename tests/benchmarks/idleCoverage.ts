export function classifyCoverage(
  elapsedMs: number,
  expectedIntervalMs: number,
  largestGapMs: number,
  targetMs = 259_200_000,
): "invalid" | "interrupted" | "partial" | "complete" {
  const v = [elapsedMs, expectedIntervalMs, largestGapMs, targetMs];
  if (
    v.some((n) => !Number.isFinite(n) || n < 0) ||
    !expectedIntervalMs ||
    !targetMs
  )
    return "invalid";
  if (elapsedMs > expectedIntervalMs && !largestGapMs) return "invalid";
  if (largestGapMs > expectedIntervalMs * 2) return "interrupted";
  return elapsedMs >= targetMs ? "complete" : "partial";
}
