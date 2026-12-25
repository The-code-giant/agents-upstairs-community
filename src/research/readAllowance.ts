// Parallel readers consume separate attempts even when they finish together.
export function readAllowance(pending: number, route?: readonly string[]) {
  return pending + 1 + Math.max(1, route?.length ?? 0);
}
export function checkPeerAllowance(
  used: number,
  reviewers: number,
  limit: number,
) {
  if (
    ![used, reviewers, limit].every(Number.isInteger) ||
    used < 0 ||
    reviewers < 1 ||
    limit < 1 ||
    limit > 20
  )
    return { ok: false, reason: "invalid_bounds" } as const;
  const needed = used + 1 + 1 + reviewers; // peer+write+review
  return needed <= limit
    ? ({ ok: true, needed } as const)
    : ({ ok: false, reason: "limit_exceeded", needed } as const);
}
