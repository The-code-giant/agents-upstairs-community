// Consume only parsed Codex JSON events. Never retain provider prose.
export type QuotaReview =
  "invalid-usage" | "partial" | "conflicting" | "unconfirmed";
const limits = new Set([
  "rate_limit",
  "rate_limit_error",
  "usage_limit_reached",
  "rate_limit_exceeded",
]);
const hint =
  /^(?:you.ve hit your usage limit|usage limit reached|rate limit exceeded)\b/i;
type Event = {
  type?: unknown;
  item?: { type?: unknown };
  error?: unknown;
  code?: unknown;
  message?: unknown;
  is_error?: unknown;
};
export function quotaEvidence() {
  let typed = false,
    prose = false,
    conflicting = false,
    partial = false,
    reset: number | undefined;
  function observe(event: Event) {
    const kind = event.type;
    if (
      event.item != null ||
      (typeof kind === "string" && kind.startsWith("item."))
    ) {
      if (event.item?.type === "agent_message") partial = true;
      else conflicting = true;
    }
    if (
      kind === "turn.completed" ||
      typeof kind !== "string" ||
      ![
        "thread.started",
        "turn.started",
        "item.started",
        "item.updated",
        "item.completed",
        "error",
        "turn.failed",
      ].includes(kind)
    )
      conflicting = true;
    if (kind !== "error" && kind !== "turn.failed") {
      if (event.is_error || event.error != null || event.code != null)
        conflicting = true;
      return;
    }
    const error = event.error;
    const detail =
      typeof error === "object" && error !== null
        ? (error as Record<string, unknown>)
        : {};
    const codes = [
      event.code,
      detail.code,
      detail.type,
      typeof error === "string" ? error : undefined,
    ].filter((x) => x !== undefined);
    const hasCode = codes.some((x) => typeof x === "string" && limits.has(x));
    const message = [detail.message, event.message].some(
      (x) => typeof x === "string" && hint.test(x),
    );
    if (hasCode) typed = true;
    else if (message) prose = true;
    else conflicting = true;
    if (codes.some((x) => typeof x !== "string" || !limits.has(x)))
      conflicting = true;
    const when = detail.resets_at;
    if (
      hasCode &&
      typeof when === "number" &&
      Number.isSafeInteger(when) &&
      when > 0 &&
      when <= 8640000000000
    )
      reset = Math.max(reset ?? 0, when * 1000);
  }
  function result(exitCode: number | null) {
    if (!typed && !prose) return;
    const quotaReview: QuotaReview | undefined =
      conflicting || exitCode === 0 || exitCode === null
        ? "conflicting"
        : partial
          ? "partial"
          : !typed
            ? "unconfirmed"
            : undefined;
    return { reset, quotaReview };
  }
  return { observe, result };
}

// Missing counts are reserved. Contradictory counts also prohibit handoff.
export function quotaDisposition(
  result: {
    quotaReview?: QuotaReview;
    text?: string;
    reset?: number;
    tokens?: number;
  },
  now: number,
) {
  const review: QuotaReview | undefined =
    result.tokens !== undefined &&
    (!Number.isSafeInteger(result.tokens) || result.tokens < 0)
      ? "invalid-usage"
      : (result.quotaReview ??
        (result.text !== undefined ? "partial" : undefined));
  const until =
    Number.isSafeInteger(result.reset) &&
    result.reset! > now &&
    result.reset! <= 8640000000000000
      ? result.reset!
      : now + 900000;
  return { review, until, estimated: until !== result.reset };
}
