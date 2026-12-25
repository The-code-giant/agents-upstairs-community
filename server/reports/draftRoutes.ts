import { createHash } from "node:crypto";
import { z } from "zod";
import type { Outcome } from "../runtime/cli.ts";
import type { Choices } from "../runtime/runSettings.ts";
import { perAttempt } from "../runtime/officeUsage.ts";

const name = z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/);
const engine = z.enum(["codex", "antigravity"]);
export type DraftEngine = z.infer<typeof engine>;
const profile = z
  .object({
    engine,
    account: name,
    pool: name,
    model: name,
    effort: name,
    destination: name,
    version: name,
    proof: name,
    verifiedUntil: z.number().int().safe(),
    billing: z.literal("subscription"),
    operation: z.literal("internal-draft"),
    tools: z.tuple([]),
    data: z.literal("fictional"),
    evidence: z.literal("short-text"),
  })
  .strict();
const scope = z
  .object({
    office: name,
    employee: name,
    event: name,
    revision: name,
    step: z.string().trim().min(1).max(360),
    facts: z.array(z.string().trim().min(1).max(240)).max(4),
    references: z.array(name).max(4),
    effect: z.literal("none"),
    portable: z.literal(true),
  })
  .strict();
const contract = z
  .object({
    scope,
    profiles: z.tuple([profile, profile]),
    approval: z
      .object({
        scopeDigest: name,
        profileDigests: z.tuple([name, name]),
        grant: name,
        expires: z.number().int().safe(),
        attempts: z.number().int().min(1).max(2),
        tokens: z.number().int().safe().nonnegative(),
        destinations: z.array(name).max(2),
      })
      .strict(),
  })
  .strict();
export type RouteContract = z.infer<typeof contract>;
export type DraftHost = {
  current: () => RouteContract;
  execute: (
    engine: DraftEngine,
    packet: string,
    signal: AbortSignal,
    settings: Choices,
  ) => Promise<Outcome>;
};
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const profileDigest = (p: unknown) => hash(profile.parse(p));
export const scopeDigest = (s: unknown) => hash(scope.parse(s));
export function bindDraft(
  host: DraftHost,
  office: string,
  employee: string,
  event: string,
  chain: DraftEngine[],
) {
  const frozen = contract.parse(host.current());
  const { scope: s, profiles, approval: a } = frozen;
  const digest = hash(frozen);
  if (
    s.office !== office ||
    s.employee !== employee ||
    s.event !== event ||
    scopeDigest(s) !== a.scopeDigest ||
    chain.length !== 2 ||
    profiles[0].engine === profiles[1].engine ||
    profiles.some(
      (p, i) =>
        p.engine !== chain[i] ||
        profileDigest(p) !== a.profileDigests[i] ||
        !a.destinations.includes(p.destination) ||
        p.effort !== profiles[0].effort,
    )
  )
    throw Error("The approved draft or route changed.");
  const valid = () => {
    try {
      return (
        a.expires > Date.now() &&
        profiles.every((p) => p.verifiedUntil > Date.now()) &&
        hash(contract.parse(host.current())) === digest
      );
    } catch {
      return false;
    }
  };
  const packet = JSON.stringify({
    facts: s.facts,
    references: s.references,
    step: s.step,
  });
  return {
    digest,
    valid,
    packet,
    profile: (engine: DraftEngine) =>
      profiles.find((p) => p.engine === engine)!,
    permits: (attempts: { tokens?: number }[]) =>
      attempts.length < a.attempts &&
      attempts.reduce((n, x) => n + (x.tokens ?? perAttempt), 0) + perAttempt <=
        a.tokens,
    matches: (settings: Choices) =>
      settings.model === profiles[0].model &&
      settings.effort === profiles[0].effort,
  };
}
