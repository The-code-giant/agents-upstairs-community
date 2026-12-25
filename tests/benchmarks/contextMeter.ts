import { createHash } from "node:crypto";
import type { Invoke } from "../../server/runtime/cli.ts";
import { preferences } from "../../server/runtime/runSettings.ts";

export const arms = ["baseline", "graphify", "economizer", "combined"];
const full = "df8dbf75cce18299f7b8b0a8abc9835492503bf6b035cce736be03ce1f6cd03d";
const scoped =
  "725abced72cc597a2a6b94602fbeb600d0c19be68270f99972150c4b4c67a0be";
const pins = [
  full,
  full,
  scoped,
  scoped,
  full,
  "3c30e95e526061a0c51db78238a1ad217bd9b58bc378ae8705a4279a6227751e",
  scoped,
  "a2a4aca83e4b486f93ea00449c3a7174f7d4bb1b2f2546d3e64c14040bc348ad",
];
const expected = [
  [154, "line_cost", "rebate"],
  [16, "in_stock", "safety_stock"],
  [454, "line_cost", "rebate"],
  [0, "in_stock", "safety_stock"],
  ["unittest"],
];
type Sample = {
  prompt: string;
  expected: unknown;
  arm: string;
  visit: string;
  contextBytes: number;
  verified: number;
};
export function checkPackets(rows: Sample[]) {
  if (
    rows.length !== 8 ||
    rows.some(
      (r, i) =>
        r.arm !== arms[Math.floor(i / 2)] ||
        r.visit !== (i % 2 ? "warm" : "cold") ||
        r.verified !== 4 ||
        JSON.stringify(r.expected) !== JSON.stringify(expected) ||
        Buffer.byteLength(r.prompt) !== r.contextBytes ||
        createHash("sha256").update(r.prompt).digest("hex") !== pins[i],
    )
  )
    throw Error(
      "The synthetic fixture or context changed. Review before comparison.",
    );
}
export function optIn(argv: string[]) {
  if (!argv.length) return null;
  const [consent, model, effort] = argv;
  if (
    argv.length !== 3 ||
    consent !== "--approve-eight-subscription-runs" ||
    !model ||
    model === "default" ||
    !effort
  )
    throw Error(
      "Specify approval for eight subscription attempts, an explicit Codex model and reasoning effort.",
    );
  return preferences.parse({ model, effort });
}
export async function measure(rows: Sample[], argv: string[], invoke: Invoke) {
  checkPackets(rows);
  const settings = optIn(argv);
  if (!settings) return null;
  const records: Array<{
    arm: string;
    visit: string;
    status: string;
    accepted: boolean;
    ms: number;
    usage: import("../../server/runtime/cli.ts").Usage | null;
    cachedInput: number | null;
    uncachedInput: number | null;
    tokens: number | null;
  }> = [];
  // Reverse the warm order to balance position. Provider cache hits remain observational.
  for (const i of [0, 2, 4, 6, 7, 5, 3, 1]) {
    const { arm, visit, prompt } = rows[i];
    const start = Date.now();
    const result = await invoke(
      "codex",
      prompt,
      new AbortController().signal,
      settings,
    );
    let accepted = false;
    if (result.status === "ok") {
      try {
        accepted =
          JSON.stringify(JSON.parse(result.text ?? "")) ===
          JSON.stringify(expected);
      } catch {}
    }
    const u = result.usage;
    const cached = u?.cachedInput;
    const accurate =
      u &&
      [
        u.input,
        u.output,
        u.cacheRead,
        u.cacheCreation,
        cached,
        result.tokens,
      ].every(
        (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0,
      ) &&
      cached !== undefined &&
      cached <= u.input &&
      result.tokens === u.input + u.output + u.cacheRead + u.cacheCreation;
    records.push({
      arm,
      visit,
      status: result.status,
      accepted,
      ms: Date.now() - start,
      usage: u ?? null,
      cachedInput: cached ?? null,
      uncachedInput:
        cached === undefined || !u || cached > u.input
          ? null
          : u.input - cached,
      tokens: accurate ? result.tokens! : null,
    });
    if (result.status !== "ok" || !accurate) break;
  }
  const accepted = records.filter((r) => r.accepted).length;
  const comparable =
    records.length === 8 &&
    accepted === 8 &&
    records.every((r) => r.uncachedInput !== null && r.tokens !== null);
  const cost = arms.flatMap((arm) =>
    ["cold", "warm"].map((visit) => {
      const subset = records.filter((r) => r.arm === arm && r.visit === visit);
      const n = subset.filter((r) => r.accepted).length;
      return {
        arm,
        visit,
        accepted: n,
        attempts: subset.length,
        tokensPerAcceptedBatch:
          n && subset.every((r) => r.tokens !== null)
            ? subset.reduce((s, r) => s + r.tokens!, 0) / n
            : null,
      };
    }),
  );
  return {
    settings,
    comparable,
    accepted,
    records,
    cost,
    retries: 0,
    helperModelCalls: 0,
    subscriptionCost: null,
    cacheControl: "observed only",
  };
}
