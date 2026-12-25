import { z } from "zod";
import { Runner, type Request } from "../runtime/runner.ts";
import { Lab } from "../lab.ts";
import {
  profileDigest,
  scopeDigest,
  type RouteContract,
  type DraftEngine,
} from "../reports/draftRoutes.ts";

const input = z
  .object({
    primary: z.enum(["codex", "antigravity"]),
    scenario: z.enum([
      "quota",
      "partial",
      "shared",
      "revoked",
      "budget",
      "denied",
      "exhausted",
      "unknown",
    ]),
  })
  .strict();

export function exampleContract(primary: DraftEngine = "codex"): RouteContract {
  const scope: RouteContract["scope"] = {
    office: "studio",
    employee: "studio-researcher",
    event: "practice",
    revision: "v1",
    facts: ["The fictional bakery has six overdue inquiries."],
    references: ["bakery-v1"],
    step: "Write one internal sentence summarizing the backlog.",
    effect: "none",
    portable: true,
  };
  const make = (engine: DraftEngine) =>
    ({
      engine,
      account: engine + "-test",
      pool: engine,
      model: "default",
      effort: "low",
      destination: engine + "-fixture",
      version: "test-v1",
      proof: "verified-test-v1",
      verifiedUntil: Date.now() + 60000,
      billing: "subscription",
      operation: "internal-draft",
      tools: [],
      data: "fictional",
      evidence: "short-text",
    }) as const;
  const profiles: RouteContract["profiles"] = [
    { ...make(primary), tools: [] },
    { ...make(primary === "codex" ? "antigravity" : "codex"), tools: [] },
  ];
  return {
    scope,
    profiles,
    approval: {
      scopeDigest: scopeDigest(scope),
      profileDigests: [profileDigest(profiles[0]), profileDigest(profiles[1])],
      destinations: profiles.map((p) => p.destination),
      grant: "test-grant",
      expires: Date.now() + 60000,
      attempts: 2,
      tokens: 48000,
    },
  };
}
export async function rehearseHandoff(raw: unknown) {
  const { primary, scenario } = input.parse(raw);
  const c = exampleContract(primary);
  if (scenario === "shared") {
    c.profiles[1].pool = c.profiles[0].pool;
    c.approval.profileDigests[1] = profileDigest(c.profiles[1]);
  }
  if (scenario === "budget") c.approval.tokens = 24000;
  const lab = new Lab(":memory:");
  try {
    const runner = new Runner(
      lab,
      async () => {
        throw Error("Unrouted call");
      },
      2,
      48000,
      {
        current: () => c,
        execute: async (engine, packet) => {
          if (scenario === "partial") return { status: "quota", tokens: 18, text: "Unfinished bakery reply" };
          if (scenario === "denied") return { status: "unsafe", tokens: 0 };
          if (scenario === "revoked") c.approval.grant = "revoked";
          if (engine === primary || scenario === "exhausted")
            return {
              status: "quota",
              tokens: scenario === "unknown" ? undefined : 18,
            };
          return {
            status: "ok",
            tokens: 42,
            text: JSON.parse(packet).facts[0].includes("six overdue inquiries")
              ? "Six inquiries need follow-up before the next sales review."
              : "Missing evidence.",
          };
        },
      },
    );
    const request: Request = {
      employee: c.scope.employee,
      event: c.scope.event,
      chain: c.profiles.map((p) => p.engine),
    };
    const job = await runner.run("studio", request);
    return {
      scenario,
      primary,
      state: job.state,
      output: job.output,
      step: c.scope.step,
      evidence: c.scope.facts[0],
      attempts: job.attempts.map((a) => ({
        provider: a.engine,
        status: a.status,
        tokens: a.tokens,
      })),
      reserved: runner.usage().reserved,
      reported: runner.usage().reported,
    };
  } finally {
    lab.db.close();
  }
}
