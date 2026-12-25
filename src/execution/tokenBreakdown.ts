import type { Usage } from "../../server/runtime/cli";

type Attempt = { tokens?: number; usage?: Usage; simulated: boolean };
const valid = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const fmt = (n: bigint) => n.toLocaleString("en-US");

// Cached input is already inside input. The two standalone cache counters are not.
export function tokenBreakdown(group: readonly Attempt[]) {
  let input = 0n, output = 0n, cached = 0n, read = 0n, created = 0n;
  let detailed = 0, knownCache = 0;
  for (const { tokens, usage: u } of group) {
    if (!valid(tokens) || !u ||
        ![u.input, u.output, u.cacheRead, u.cacheCreation].every(valid) ||
        u.input + u.output + u.cacheRead + u.cacheCreation !== tokens ||
        (u.cachedInput !== undefined && (!valid(u.cachedInput) || u.cachedInput > u.input))) continue;
    detailed++;
    input += BigInt(u.input);
    output += BigInt(u.output);
    read += BigInt(u.cacheRead);
    created += BigInt(u.cacheCreation);
    if (u.cachedInput !== undefined) {
      knownCache++;
      cached += BigInt(u.cachedInput);
    }
  }
  if (!detailed) return "Input and output breakdown unavailable.";
  const parts = [
    detailed < group.length ? "Breakdown for " + detailed + " of " + group.length + " attempts only" : "",
    fmt(input) + " input" + (knownCache === detailed
      ? " (includes " + fmt(cached) + " cached)" : " (cache count incomplete)"),
    fmt(output) + " output",
    read ? fmt(read) + " additional cache read token" + (read === 1n ? "" : "s") : "",
    created ? fmt(created) + " additional cache write token" + (created === 1n ? "" : "s") : "",
  ];
  return parts.filter(Boolean).join(" · ");
}

export function usageGroups(items: readonly Attempt[]) {
  return [false, true].flatMap(simulated => {
    const group = items.filter(a => a.simulated === simulated);
    if (!group.length) return [];
    const known = group.flatMap(a => valid(a.tokens) ? [BigInt(a.tokens)] : []);
    const missing = group.length - known.length;
    const total = known.reduce((a,b) => a+b, 0n);
    return [{
      label: (simulated ? "Simulation" : "Provider") + " · " +
        (known.length ? fmt(total) + " reported tokens" : "Token use unknown") +
        (missing ? " · " + missing + " unreported" : ""),
      detail: tokenBreakdown(group),
    }];
  });
}
