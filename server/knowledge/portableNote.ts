import { quotaDisposition } from "../projects/quotaEvidence.ts";
import { z } from "zod";
import type { Job, Runner } from "../runtime/runner.ts";
import type { Office } from "../../src/contracts.ts";
import type { Outcome } from "../runtime/cli.ts";
import { hashLocal, instruction } from "../runtime/lmStudio.ts";
import { validate } from "../runtime/runSettings.ts";
import { perAttempt } from "../runtime/officeUsage.ts";

export const notePrompt = (brief: string) =>
  [
    instruction,
    'Return only JSON with two non-empty string fields "draft" (up to 2400 characters) and "uncertainty" (up to 400 characters). No other fields.',
    JSON.stringify({ brief }),
  ].join("\n");
export function offerNote(
  r: Runner,
  o: Office,
  employee: string,
  pin: string,
  snapshot: string,
  proof: string,
) {
  try {
    const settings = r.settings.get(o, employee);
    validate(settings);
    if (
      !r.notePath() ||
      !r.connectionCurrent() ||
      r.settings.policy(o, employee).locked
    )
      return;
    const { used, ...limits } = r.capacity(o);
    const scope = r.scope(),
      connection = r.connection;
    const seal = hashLocal([
      "note-v1",
      notePrompt(""),
      pin,
      snapshot,
      proof,
      scope,
      connection,
      settings,
      limits,
      r.tokenCap,
      perAttempt,
    ]);
    return { seal, scope, connection, settings };
  } catch {
    return;
  }
}
export function noteAttempt(
  r: Runner,
  start: number,
  settings: Job["settings"],
): Job["attempts"][number] {
  return {
    engine: "codex",
    quotaPool: "codex",
    path: r.notePath(),
    accountRef: r.connection,
    requested: settings,
    status: "running",
    at: start,
  };
}
export function finishPrimary(
  r: Runner,
  attempt: Job["attempts"][number],
  result: Outcome,
) {
  const now = Date.now();
  attempt.elapsedMs = Math.max(0, now - attempt.at);
  attempt.status = result.status;
  const invalid =
    result.tokens !== undefined &&
    (!Number.isSafeInteger(result.tokens) || result.tokens < 0);
  if (!invalid) attempt.tokens = result.tokens;
  if (result.usage) attempt.usage = result.usage;
  if (attempt.path === "codex-cli" && result.status === "ok" && result.reportedModel)
    attempt.reportedModel = result.reportedModel;
  if (result.status === "quota") {
    const { review, until, estimated } = quotaDisposition(result, now);
    if (review) attempt.status = "quota-" + review;
    if (review === "invalid-usage") {
      delete attempt.tokens;
      delete attempt.usage;
    }
    attempt.resetAt = until;
    attempt.estimatedReset = estimated;
    r.db
      .prepare(
        "INSERT INTO holds VALUES('codex',?) ON CONFLICT(engine) DO UPDATE SET until_ms=max(until_ms,excluded.until_ms)",
      )
      .run(attempt.resetAt);
    if (review)
      return {
        reason:
          "Codex reported a limit with incomplete or conflicting evidence. Review activity. Nothing went to the local model.",
      };
    if (invalid || (attempt.tokens ?? perAttempt) > perAttempt)
      return {
        reason:
          "The approved allowance cannot cover a second attempt. Check usage.",
      };
    return {
      transfer: true,
      reason:
        "Codex reached its limit. The local draft did not start. Check capacity and model access.",
    };
  }
  if (invalid) {
    attempt.status = "invalid usage";
    return { reason: "Check Codex usage. The local model was not used." };
  }
  if (result.status !== "ok")
    return {
      reason:
        result.status === "auth"
          ? "Sign in to Codex and check the connection. No local retry."
          : "Codex stopped (" +
            result.status +
            "). Only a confirmed quota limit permits a local retry.",
    };
  try {
    const value = z
      .object({
        draft: z.string().trim().min(1).max(2400),
        uncertainty: z.string().trim().min(1).max(400),
      })
      .strict()
      .parse(JSON.parse(result.text ?? ""));
    return {
      output: value.draft + "\n\nUncertainty · " + value.uncertainty,
      reason: "",
    };
  } catch {
    attempt.status = "invalid output";
    return {
      reason:
        "Codex did not return the required note and uncertainty. No local retry.",
    };
  }
}
