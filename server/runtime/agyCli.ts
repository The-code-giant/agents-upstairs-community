import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { transformSync } from "esbuild";
import type { Choices } from "./runSettings.ts";
import type { Outcome, Usage } from "./cli.ts";
import {
  CODE_DELIVERABLE_MAX_CHARS,
  DELIVERABLE_MAX_CHARS,
  hasCodeFileBlocks,
  hasStructuredOutreachJson,
  PUBLIC_RESEARCH_MAX_CHARS,
  PUBLIC_RESEARCH_STRUCTURED_MAX_CHARS,
} from "./cli.ts";

export type AgyRaw = {
  code: number | null;
  out: string;
  err: string;
  stop?: Outcome["status"];
  failure?: Outcome["failure"];
  failureDetail?: string;
};

type AgyModelDef = {
  slug: string;
  base: string;
  efforts: readonly ("low" | "medium" | "high" | "xhigh")[];
};

export const AGY_MODEL_DEFS: readonly AgyModelDef[] = [
  {
    slug: "agy-gemini-helium",
    base: "gemini-helium",
    efforts: ["low", "medium", "high", "xhigh"],
  },
  {
    slug: "agy-gemini-4-neon",
    base: "gemini-4-neon",
    efforts: ["low", "medium", "high", "xhigh"],
  },
  {
    slug: "agy-gemini-4-carbon",
    base: "gemini-4-carbon",
    efforts: ["low", "medium", "high"],
  },
  {
    slug: "agy-gemini-4-hydrogen",
    base: "gemini-4-hydrogen",
    efforts: ["low", "medium", "high", "xhigh"],
  },
  {
    slug: "agy-claude-sonnet-5-5",
    base: "claude-sonnet-5-5",
    efforts: ["low", "medium", "high"],
  },
  {
    slug: "agy-claude-opus-5-5",
    base: "claude-opus-5-5",
    efforts: ["low", "medium", "high"],
  },
];

const AGENT_SLUG = /^[a-z0-9][a-z0-9-]{1,50}$/;

function scanAgentDir(dir: string, out: Set<string>) {
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const slug = entry.name.slice(0, -3).toLowerCase();
      if (AGENT_SLUG.test(slug) && slug.length <= 68) out.add(slug);
    }
  } catch {
    // Missing or unreadable directory
  }
}

export function discoverAgyAgents(home = homedir()): string[] {
  const found = new Set<string>();
  scanAgentDir(join(home, ".gemini", "antigravity", "agents"), found);
  scanAgentDir(join(home, ".gemini", "agents"), found);
  const pluginsRoot = join(home, ".gemini", "config", "plugins");
  try {
    for (const entry of readdirSync(pluginsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      scanAgentDir(join(pluginsRoot, entry.name, "agents"), found);
    }
  } catch {
    // No plugins dir
  }
  return [...found].sort();
}

export function agyCatalog(home = homedir()): { model: string; efforts: string[] }[] {
  const entries: { model: string; efforts: string[] }[] = AGY_MODEL_DEFS.map(
    (m) => ({
      model: m.slug,
      efforts: [...m.efforts],
    }),
  );
  for (const agent of discoverAgyAgents(home)) {
    entries.push({
      model: "agy-agent-" + agent,
      efforts: ["low", "medium", "high", "xhigh"],
    });
  }
  return entries;
}

export function isAgyModel(model?: string): boolean {
  return typeof model === "string" && model.startsWith("agy-");
}

export function resolveAgyTarget(settings?: Choices): {
  modelId: string;
  agent?: string;
} {
  const slug = settings?.model || "agy-gemini-helium";
  const requestedEffort = settings?.effort || "low";
  if (slug.startsWith("agy-agent-")) {
    const agent = slug.slice("agy-agent-".length);
    const effort = ["low", "medium", "high", "xhigh"].includes(requestedEffort)
      ? requestedEffort
      : "low";
    return {
      modelId: "gemini-helium-" + effort,
      agent,
    };
  }
  const def =
    AGY_MODEL_DEFS.find((m) => m.slug === slug) ?? AGY_MODEL_DEFS[0];
  const effort = (def.efforts as readonly string[]).includes(requestedEffort)
    ? requestedEffort
    : def.efforts[0];
  return { modelId: def.base + "-" + effort };
}

export function agyInferenceArgs(
  settings: Choices | undefined,
  publicResearch: boolean,
  prompt: string,
  timeoutSeconds = 115,
): string[] {
  const target = resolveAgyTarget(settings);
  const deny = [
    "read_file",
    "write_file",
    "command",
    "mcp",
    ...(publicResearch ? [] : ["read_url", "execute_url"]),
  ].map((x) => x + "(*)");

  return [
    "--model",
    target.modelId,
    ...(target.agent ? ["--agent", target.agent] : []),
    "--mode",
    "plan",
    "--sandbox",
    "--disable-slash-commands",
    "--settings",
    JSON.stringify({ permissions: { deny } }),
    "--output-format",
    "json",
    "--print-timeout",
    `${timeoutSeconds}s`,
    "-p",
    prompt,
  ];
}

export function parseAgyOutcome(
  r: AgyRaw,
  publicResearch = false,
  sourceModule = false,
  requestedModel?: string,
): Outcome {
  if (r.stop) {
    return {
      status: r.stop,
      ...(r.failure ? { failure: r.failure } : {}),
      ...(r.failureDetail ? { failureDetail: r.failureDetail } : {}),
    };
  }

  const combined = (r.err + "\n" + r.out).toLowerCase();
  if (
    r.code !== 0 &&
    /(not logged in|sign in|authenticate|unauthorized|login required|session expired)/.test(
      combined,
    )
  ) {
    return { status: "auth", tokens: 0 };
  }
  if (
    r.code !== 0 &&
    /(quota|rate limit|resource exhausted|too many requests|429)/.test(combined)
  ) {
    return { status: "quota", tokens: 0 };
  }

  let parsed: Record<string, unknown> | undefined;
  const lines = r.out
    .trim()
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith("{")) continue;
    try {
      const candidate = JSON.parse(lines[i]);
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        parsed = candidate as Record<string, unknown>;
        break;
      }
    } catch {
      // Keep scanning upward for the JSON payload
    }
  }

  if (!parsed) {
    const failure =
      r.code === null || r.code !== 0 ? "process-exit" : "malformed-output";
    return {
      status: "error",
      failure,
      failureDetail: failure === "malformed-output" ? "invalid-json" : undefined,
    };
  }

  const rawUsage = parsed.usage as Record<string, unknown> | undefined;
  let usage: Usage | undefined;
  let tokens: number | undefined;
  if (rawUsage && typeof rawUsage === "object") {
    const input = Number(rawUsage.input_tokens ?? 0);
    const output = Number(rawUsage.output_tokens ?? 0);
    const cacheRead = Number(rawUsage.cache_read_tokens ?? 0);
    const total = Number(rawUsage.total_tokens ?? input + output);
    if (
      Number.isFinite(input) &&
      Number.isFinite(output) &&
      input >= 0 &&
      output >= 0
    ) {
      usage = {
        input,
        output,
        cacheRead: Number.isFinite(cacheRead) && cacheRead >= 0 ? cacheRead : 0,
        cacheCreation: 0,
      };
      tokens = Number.isFinite(total) && total > 0 ? total : input + output;
    }
  }

  const statusText = String(parsed.status ?? "").toUpperCase();
  let text = typeof parsed.response === "string" ? parsed.response.trim() : "";

  if (r.code !== 0 || statusText !== "SUCCESS" || !text) {
    const errMsg = String(parsed.error ?? parsed.message ?? r.err ?? "").toLowerCase();
    if (/(quota|rate limit|resource exhausted|429)/.test(errMsg)) {
      return { status: "quota", tokens, usage };
    }
    if (/(not logged in|unauthorized|auth|sign in)/.test(errMsg)) {
      return { status: "auth", tokens, usage };
    }
    return {
      status: "error",
      tokens,
      usage,
      failure: r.code === null || r.code !== 0 ? "process-exit" : "malformed-output",
      failureDetail: !text ? "empty-output" : statusText || undefined,
    };
  }

  if (sourceModule) {
    try {
      text = transformSync(text, {
        loader: "jsx",
        jsx: "preserve",
        minifyWhitespace: true,
        legalComments: "inline",
        target: "esnext",
        charset: "utf8",
        logLevel: "silent",
      }).code;
    } catch {
      return {
        status: "error",
        tokens,
        usage,
        failure: "malformed-output",
        failureDetail: "invalid-source-module",
      };
    }
  }

  const maxChars = publicResearch
    ? hasStructuredOutreachJson(text)
      ? PUBLIC_RESEARCH_STRUCTURED_MAX_CHARS
      : PUBLIC_RESEARCH_MAX_CHARS
    : sourceModule
      ? 18000
      : hasCodeFileBlocks(text)
        ? CODE_DELIVERABLE_MAX_CHARS
        : DELIVERABLE_MAX_CHARS;

  if (text.length > maxChars) {
    return {
      status: "error",
      tokens,
      usage,
      failure: "output-too-long",
      failureDetail: `Response was ${text.length} chars (limit ${maxChars})`,
    };
  }

  return {
    status: "ok",
    text,
    tokens,
    usage,
    ...(requestedModel ? { reportedModel: requestedModel } : {}),
  };
}
