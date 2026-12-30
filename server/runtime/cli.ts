import { quotaEvidence, type QuotaReview } from "../projects/quotaEvidence.ts";
import { hostPath } from "../extensions/discover.ts";
import {
  agyInferenceArgs,
  isAgyModel,
  parseAgyOutcome,
  resolveAgyTarget,
} from "./agyCli.ts";
import type { Choices } from "./runSettings.ts";
import { isLocalModel } from "./lmStudio.ts";
import type { RunnerFailure } from "./runnerFailures.ts";
import { transformSync } from "esbuild";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
export const engines = ["codex"] as const;
export const DELIVERABLE_MAX_CHARS = 24000;
export const CODE_DELIVERABLE_MAX_CHARS = 60000;
export const PUBLIC_RESEARCH_MAX_CHARS = 6000;
export const PUBLIC_RESEARCH_STRUCTURED_MAX_CHARS = 12000;
export const SOURCE_MODULE_MAX_CHARS = 36000;
export function hasCodeFileBlocks(text: unknown): boolean {
  return typeof text === "string" && /(?:^|\n)```file:[^\n]+\n/.test(text);
}
export function hasStructuredOutreachJson(text: unknown): boolean {
  return (
    typeof text === "string" &&
    /```(?:json)?[ \t]*\r?\n[\s\S]*?"(?:outreachDrafts|outreach_drafts|leads)"[\s\S]*?```/i.test(
      text,
    )
  );
}
export type Engine = (typeof engines)[number];
export type Usage = {
  input: number;
  output: number;
  cachedInput?: number;
  cacheRead: number;
  cacheCreation: number;
};
export type Outcome = {
  reportedModel?: string;
  webSearchCount?: number;
  usage?: Usage;
  status:
    | "ok"
    | "quota"
    | "auth"
    | "incompatible"
    | "unsafe"
    | "error"
    | "timeout"
    | "canceled"
    | "unavailable";
  text?: string;
  tokens?: number;
  reset?: number;
  quotaReview?: QuotaReview;
  failure?: RunnerFailure;
  failureDetail?: string;
};
type Raw = {
  code: number | null;
  out: string;
  err: string;
  stop?: Outcome["status"];
  failure?: RunnerFailure;
  failureDetail?: string;
};
export type Invoke = (
  engine: Engine,
  prompt: string,
  signal: AbortSignal,
  settings?: Choices,
  authorized?: () => boolean,
  publicResearch?: boolean,
  sourceModule?: boolean,
) => Promise<Outcome>;
export function cleanEnv() {
  const e: NodeJS.ProcessEnv = {
    HOME: homedir(),
    PATH: hostPath(process.env.PATH ?? ""),
    LANG: "en_US.UTF-8",
    NO_COLOR: "1",
    DISABLE_AUTOUPDATER: "1",
  };
  return e;
}
export function child(
  command: string,
  args: string[],
  input: string,
  signal: AbortSignal,
  ms = 60000,
  jsonLines: boolean | ((event:unknown)=>boolean) = false,
): Promise<Raw> {
  if (signal.aborted)
    return Promise.resolve({ code: null, out: "", err: "", stop: "canceled" });
  const cwd = mkdtempSync(join(tmpdir(), "companyos-runtime-"));
  return new Promise<Raw>((resolve) => {
    const proc = spawn(command, args, {
      cwd,
      env: cleanEnv(),
      shell: false,
      detached: true,
      stdio: "pipe",
    });
    let out = "",
      err = "",
      stop: Outcome["status"] | undefined;
    let failure: RunnerFailure | undefined;
    let failureDetail: string | undefined;
    const kill = (
      reason: Outcome["status"],
      category?: RunnerFailure,
      detail?: string,
    ) => {
      if (stop) return;
      stop = reason;
      failure = category;
      failureDetail = detail;
      if (proc.pid)
        try {
          process.kill(-proc.pid, "SIGKILL");
        } catch {
          proc.kill("SIGKILL");
        }
    };
    const cancel = () => kill("canceled");
    const timeout = setTimeout(() => kill("timeout"), ms);
    signal.addEventListener("abort", cancel, { once: true });
    proc.on("error", () => {
      stop = "unavailable";
    });
    proc.stdin.on("error", () => {});
    let pending = "";
    proc.stdout.setEncoding("utf8").on("data", (chunk) => {
      if (!stop) out += chunk;
      if (out.length > 1048576) return kill("error", "malformed-output", "stdout-limit");
      if (jsonLines && !stop) {
        const lines = (pending + chunk).split("\n");
        pending = lines.pop()!;
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const event = JSON.parse(line);
            if (typeof jsonLines === "function" ? !jsonLines(event) : unsafeItem(event))
              return kill("unsafe");
          } catch {
            return kill("error", "malformed-output", "invalid-jsonl-stream");
          }
        }
      }
    });
    proc.stderr.setEncoding("utf8").on("data", (chunk) => {
      if (!stop) err += chunk;
      if (err.length > 64000) kill("error", "malformed-output", "stderr-limit");
    });
    proc.on("close", (code) => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      rmSync(cwd, { recursive: true, force: true });
      resolve({ code, out, err, stop, failure, failureDetail });
    });
    proc.stdin.end(input);
  });
}
export function subscribed(engine: Engine, r: Raw) {
  if (r.code !== 0 || r.stop) return false;
  if (engine === "codex")
    return /^Logged in using ChatGPT\s*$/.test((r.out + r.err).trim());
  return false;
}
function unsafeItem(evt: { type?: string; item?: { type?: string } }, publicResearch = false) {
  return (
    evt.type?.startsWith("item.") &&
    !["agent_message", "reasoning", ...(publicResearch ? ["web_search"] : [])].includes(evt.item?.type ?? "")
  );
}
const disabledFeatures = [
  "shell_tool",
  "hooks",
  "apps",
  "multi_agent",
  "plugins",
  "skill_search",
  "skill_mcp_dependency_install",
];
function contextFlags() {
  return disabledFeatures.flatMap((feature) => ["--disable", feature]);
}
function supportsPolicy(raw: Raw) {
  if (raw.code !== 0 || raw.stop) return false;
  const rows = raw.out.split(/\r?\n/).map((s) => s.trim().split(/\s+/));
  return disabledFeatures.every((feature) => {
    const found = rows.filter((r) => r[0] === feature);
    if (found.length !== 1 || found[0].at(-1) !== "false") return false;
    return [
      "stable",
      "experimental",
      "under development",
      "deprecated",
      "beta",
    ].includes(found[0].slice(1, -1).join(" "));
  });
}
export async function probe(e: Engine, signal: AbortSignal, run = child, progress?:(phase:"login"|"version",version?:string)=>void) {
  if (e !== "codex" || process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY)
    return "unsafe";
  if (signal.aborted) return "canceled";
  const r = await run("codex", ["login", "status"], "", signal, 10000);
  if (signal.aborted || r.stop) return r.stop ?? "canceled";
  if (!subscribed(e, r)) return "auth";
  progress?.("login");
  // The confirmed baseline for strict settings and automatic catalog controls.
  const version = await run("codex", ["--version"], "", signal, 5000);
  if (signal.aborted || version.stop) return version.stop ?? "canceled";
  const match = /^codex-cli (\d+)\.(\d+)\.\d+$/.exec(version.out.trim());
  if (
    version.code !== 0 ||
    !match ||
    (Number(match[1]) === 0 && Number(match[2]) < 169)
  )
    return "incompatible";
  progress?.("version",version.out.trim().slice(0,50));
  const features = await run(
    "codex",
    ["features", "list", ...contextFlags()],
    "",
    signal,
    10000,
  );
  if (signal.aborted || features.stop) return features.stop ?? "canceled";
  return supportsPolicy(features) ? "ok" : "incompatible";
}
export function parse(engine: Engine, r: Raw, publicResearch = false, sourceModule = false): Outcome {
  if (engine !== "codex") return { status: "unsafe" };
  if (r.stop)
    return {
      status: r.stop,
      ...(r.failure ? { failure: r.failure } : {}),
      ...(r.failureDetail ? { failureDetail: r.failureDetail } : {}),
    };
  let text = "",
    usage: Usage | undefined,
    tokens: number | undefined,
    complete = false,
    failed = false;
  let webSearchCount = 0;
  let invalidUsage = false;
  let onlyTransient = true;
  const evidence = quotaEvidence();
  // Attribute only consistent completion metadata. Never parse model names
  // from assistant text, requested arguments or diagnostic output.
  let observed: string | undefined, missingOrMixed = false;
  try {
    const events = r.out
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    for (const evt of events) {
      if (!evt || typeof evt !== "object" || Array.isArray(evt))
        return {
          status: "error",
          failure: "malformed-output",
          failureDetail: "invalid-jsonl",
        };
      evidence.observe(evt);
      const u = evt.usage;
      if (u != null && !invalidUsage) {
        const values = [
          u.input_tokens,
          u.output_tokens,
          u.cache_read_input_tokens ?? 0,
          u.cache_creation_input_tokens ?? 0,
        ];
        const cached = u.cached_input_tokens;
        const valid = values.every((n) => Number.isSafeInteger(n) && n >= 0);
        const total: number = valid ? values.reduce((sum, n) => sum + n, tokens ?? 0) : NaN;
        if (!Number.isSafeInteger(total) ||
            (cached !== undefined &&
              (!Number.isSafeInteger(cached) || cached < 0 || cached > values[0]))) {
          if (unsafeItem(evt, publicResearch)) return { status: "unsafe" };
          // Continue collecting typed cooldowns, but never retain a partial count.
          invalidUsage = true;
          continue;
        }
        usage = {
          input: (usage?.input ?? 0) + values[0],
          output: (usage?.output ?? 0) + values[1],
          cacheRead: (usage?.cacheRead ?? 0) + values[2],
          cacheCreation: (usage?.cacheCreation ?? 0) + values[3],
          cachedInput:
            cached === undefined || (usage && usage.cachedInput === undefined)
              ? undefined
              : (usage?.cachedInput ?? 0) + cached,
        };
        tokens = total;
      }
      if (unsafeItem(evt, publicResearch)) return { status: "unsafe", tokens: invalidUsage ? undefined : tokens };
      if (publicResearch && evt.type === "item.completed" && evt.item?.type === "web_search") webSearchCount++;
      if (evt.type === "item.completed" && evt.item?.type === "agent_message")
        text = evt.item.text;
      if (evt.type === "turn.completed") {
        complete = true;
        if (typeof evt.model !== "string" ||
            !/^[a-z0-9][a-z0-9.-]{0,79}$/.test(evt.model) ||
            (observed !== undefined && observed !== evt.model))
          missingOrMixed = true;
        else observed = evt.model;
      }
      if (evt.type === "error" || evt.type === "turn.failed" || evt.is_error) {
        failed = true;
        const code = evt.error?.code ?? evt.code;
        const status = evt.error?.status_code ?? evt.status_code;
        onlyTransient &&= status === 502 || status === 503 || status === 504 ||
          code === "service_unavailable" || code === "server_overloaded";
      }
    }
  } catch {
    return {
      status: "error",
      failure: "malformed-output",
      failureDetail: "invalid-jsonl",
    };
  }
  const quota = evidence.result(r.code);
  if (invalidUsage)
    return quota ? { status: "quota", reset: quota.reset, quotaReview: "invalid-usage" }
      : { status: "error", failure: "malformed-output", failureDetail: "invalid-usage" };
  if (quota) return { status: "quota", tokens, usage, ...quota };
  // Keep complete source modules within the existing envelope. Never truncate code.
  if(sourceModule && !publicResearch && !failed && r.code===0 && complete &&
      typeof text==="string" && text.length>18000 && text.length<=SOURCE_MODULE_MAX_CHARS && /^\s*(?:import |export )/.test(text)){
    try {
      text=transformSync(text,{loader:"jsx",jsx:"preserve",minifyWhitespace:true,
        legalComments:"inline",target:"esnext",charset:"utf8",logLevel:"silent"}).code;
    } catch { return {status:"error",tokens,usage,failure:"malformed-output",failureDetail:"invalid-source-module"}; }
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
  if (
    !failed &&
    r.code === 0 &&
    complete &&
    typeof text === "string" &&
    text.trim() &&
    text.length > maxChars
  )
    return {
      status: "error",
      tokens,
      usage,
      failure: "output-too-long",
      failureDetail: `Response was ${text.length} chars (limit ${maxChars})`,
    };
  if (
    failed ||
    r.code !== 0 ||
    !complete ||
    typeof text !== "string" ||
    !text.trim()
  ) {
    const failure: RunnerFailure =
      r.code === null || (!failed && r.code !== 0)
        ? "process-exit"
        : failed
          ? onlyTransient && r.code !== 0 && !text && !complete
            ? "provider-transient"
            : "provider-error"
          : "malformed-output";
    const failureDetail =
      failure === "malformed-output"
        ? !complete
          ? "incomplete-turn"
          : "empty-output"
        : undefined;
    return {
      status: "error",
      tokens,
      usage,
      failure,
      ...(failureDetail ? { failureDetail } : {}),
    };
  }
  return { status: "ok", text: text.trim(), tokens, usage, ...(publicResearch ? { webSearchCount } : {}),
    ...(observed && !missingOrMixed ? {reportedModel: observed} : {}) };
}
export function inferenceArgs(settings?: Choices, publicResearch = false) {
  return [
    "exec",
    ...(settings?.model && settings.model !== "default"
      ? ["--model", settings.model]
      : []),
    "--ephemeral",
    "--ignore-user-config",
    "--skip-git-repo-check",
    "--sandbox",
    "read-only",
    "--json",
    ...contextFlags(),
    "--strict-config",
    "-c",
    "skills.include_instructions=false",
    "-c",
    "skills.max_context_tokens=1",
    "-c",
    "skills.bundled.enabled=false",
    "-c",
    publicResearch ? 'web_search="live"' : 'web_search="disabled"',
    "-c",
    "model_reasoning_effort=" + JSON.stringify(settings?.effort || "low"),
    "-",
  ];
}
export function invokeWith(run: typeof child): Invoke {
  return async (e, prompt, signal, settings, authorized, publicResearch = false, sourceModule = false) => {
    // Only LocalDesk can authorize a loopback draft. Never probe a cloud CLI.
    if (isLocalModel(settings?.model)) return { status: "unsafe", tokens: 0 };
    if (isAgyModel(settings?.model)) {
      if (
        process.env.GEMINI_API_KEY ||
        process.env.GOOGLE_API_KEY ||
        process.env.GOOGLE_APPLICATION_CREDENTIALS ||
        process.env.GOOGLE_GENAI_USE_VERTEXAI
      )
        return { status: "unsafe", tokens: 0 };
      const version = await run("agy", ["--version"], "", signal, 5000);
      if (signal.aborted || version.stop)
        return { status: signal.aborted ? "canceled" : version.stop ?? "unavailable", tokens: 0 };
      if (version.code !== 0 || !/^\d+\.\d+\.\d+/.test(version.out.trim()))
        return { status: "unavailable", tokens: 0 };
      if (signal.aborted || (authorized && !authorized()))
        return { status: "canceled", tokens: 0 };
      const codeDeliverable =
        !publicResearch &&
        (sourceModule ||
          prompt.includes("```file:") ||
          prompt.includes("IS your writable build channel"));
      const timeoutMs = codeDeliverable ? 180000 : 120000;
      const target = resolveAgyTarget(settings);
      const args = agyInferenceArgs(
        settings,
        publicResearch,
        prompt,
        Math.floor(timeoutMs / 1000) - 5,
      );
      return parseAgyOutcome(
        await run("agy", args, "", signal, timeoutMs),
        publicResearch,
        sourceModule,
        target.agent ? `${target.modelId} (${target.agent})` : target.modelId,
      );
    }
    const status = await probe(e, signal, run);
    if (status !== "ok") return { status, tokens: 0 };
    if (signal.aborted || (authorized && !authorized())) return {status:"canceled",tokens:0};
    const args = inferenceArgs(settings, publicResearch);
    const codeDeliverable =
      !publicResearch &&
      (sourceModule ||
        prompt.includes("```file:") ||
        prompt.includes("IS your writable build channel"));
    return parse(
      "codex",
      await run("codex", args, prompt, signal, codeDeliverable ? 180000 : 120000, (event) => !unsafeItem(event as {type?: string; item?: {type?: string}}, publicResearch)),
      publicResearch, sourceModule,
    );
  };
}
export const invoke = invokeWith(child);
