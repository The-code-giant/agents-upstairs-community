import { usageGroups } from "../../src/execution/tokenBreakdown.ts";
import { z } from "zod";
import type { Runner, Job } from "../runtime/runner.ts";
import type { Project } from "./projects.ts";
import type { Office } from "../../src/contracts.ts";

const request = z.strictObject({
  kind: z.literal("projectAttempts"),
  project: z.string().uuid(),
  revision: z.number().int().nonnegative(),
});
const outcomes: Record<string, string> = {
  ok: "Response received",
  quota: "Usage limit reached",
  auth: "Sign-in required",
  incompatible: "Unsupported settings",
  unsafe: "Stopped for safety",
  error: "Failed",
  timeout: "Timed out",
  canceled: "Canceled",
  unavailable: "Unavailable",
  running: "In progress",
  unknown: "Interrupted",
  "invalid usage": "Invalid usage report",
  "quota-invalid-usage": "Provider limit · verify token count",
  "quota-partial": "Check partial response",
  "quota-conflicting": "Conflicting usage signals",
  "quota-unconfirmed": "Limit unconfirmed",
};
const providers = {
  codex: "Codex",
  antigravity: "Antigravity",
  lmstudio: "LM Studio",
  ollama: "Ollama",
};
const count = (n: unknown) =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
export function summarizeAttempt(a: Job["attempts"][number]) {
  const u = a.usage;
  return {
    provider: Object.hasOwn(providers, a.engine)
      ? providers[a.engine]
      : "Unknown provider",
    simulated: a.path === "simulation" || a.delivery === "simulation",
    outcome: Object.hasOwn(outcomes, a.status)
      ? outcomes[a.status]
      : "Status unknown",
    at: count(a.at),
    duration: count(a.elapsedMs),
    tokens: count(a.tokens),
    verified: a.verifiedByOwner === true,
    usage:
      u && count(u.input) !== undefined && count(u.output) !== undefined &&
      count(u.cacheRead) !== undefined && count(u.cacheCreation) !== undefined &&
      (u.cachedInput === undefined || (count(u.cachedInput) !== undefined && u.cachedInput <= u.input)) &&
      u.input + u.output + u.cacheRead + u.cacheCreation === count(a.tokens)
        ? {
            input: u.input,
            output: u.output,
            cachedInput: count(u.cachedInput),
            cacheRead: count(u.cacheRead) ?? 0,
            cacheCreation: count(u.cacheCreation) ?? 0,
          }
        : undefined,
  };
}
export function projectAttempts(r: Runner, o: Office, input: unknown) {
  const q = request.parse(input);
  const row = r.db
    .prepare("SELECT body FROM projects WHERE office=? AND id=? AND revision=?")
    .get(o, q.project, q.revision);
  if (!row) throw Error("Refresh Work to inspect this project.");
  const p = JSON.parse(String(row.body)) as Project;
  const query = r.db.prepare(
    "SELECT json_extract(body,'$.attempts') attempts FROM work WHERE office=? AND event=? AND json_extract(body,'$.employee')=?",
  );
  const seen = new Set<string>();
  function details(event: string, actor: string) {
    seen.add(event);
    const attempts = query.get(o, event, actor)?.attempts;
    return attempts
      ? (JSON.parse(String(attempts)) as Job["attempts"]).map(summarizeAttempt)
      : [];
  }
  const steps = (p.receipts ?? []).map((x) => details(x.event, x.actor));
  const pending = [];
  for (const candidate of [
    ...(p.reads ?? []).map((x, i) => ({
      step: x.step,
      person: x.employee,
      title: "Independent read " + (i + 1),
    })),
    { step: p.step, person: p.actor, title: "Current step" },
  ]) {
    const event = "talk-" + candidate.step;
    if (seen.has(event)) continue;
    const attempts = details(event, candidate.person);
    if (attempts.length) pending.push({ title: candidate.title, attempts });
  }
  return { steps, pending };
}

// Aggregate only linked attempts. A receipt can represent several provider calls.
export function projectUsageReply(
  p: Pick<Project, "goal" | "used" | "limit" | "state">,
  report: ReturnType<typeof projectAttempts>,
) {
  const booked = report.steps.flat();
  const pending = report.pending.flatMap((x) => x.attempts);
  const attempts = [...booked, ...pending];
  const lines = [
    p.goal.slice(0, 120),
    p.used +
      " of " +
      p.limit +
      " runs recorded" +
      (pending.length
        ? " · " + pending.length + " awaiting reconciliation"
        : p.state === "Complete" || p.state === "Canceled"
          ? " · " + p.state
          : " · " +
            Math.max(0, p.limit - p.used) +
            " left in the project limit"),
  ];
  if (!attempts.length && !p.used && !report.steps.length)
    lines.push("No model attempts recorded yet.");
  for (const group of usageGroups(booked)) lines.push(group.label, group.detail);
  for (const group of usageGroups(pending))
    lines.push("Awaiting reconciliation · " + group.label, group.detail);
  if (booked.length !== p.used || report.steps.some((s) => !s.length))
    lines.push("Incomplete run history. Check attempts in Work.");
  return lines.join("\n");
}
