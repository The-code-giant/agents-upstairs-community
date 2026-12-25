import { z } from "zod";
import {
  hashLocal,
  loopback,
  identify,
  LocalError,
  normalize,
  packet,
  type Transport,
  type configured,
} from "./lmStudio.ts";
type Target = NonNullable<ReturnType<typeof configured>>;
const endpoint = "127.0.0.1:11434";
const invalid =
  "Check Ollama on " +
  endpoint +
  ". Idle models may unload. Load the exact pinned offline model with at least 2,048 context tokens and check again.";
const item = z.object({
  name: z.string(),
  model: z.string(),
  digest: z.string(),
  context_length: z.number().int().min(2048),
  size: z.number().int().positive(),
  details: z.object({ format: z.literal("gguf") }),
  remote_model: z.never().optional(),
  remote_host: z.never().optional(),
});
const entry = z.object({ name: z.string(), model: z.string() }).passthrough();
async function snapshot(
  send: Transport,
  target: Target & { digest: string },
  signal: AbortSignal,
) {
  try {
    const { models } = z
      .object({ models: z.array(entry).max(1024) })
      .parse(await send(null, signal));
    const found = models.filter(
      (m) => m.name === target.model || m.model === target.model,
    );
    const m = item.parse(found[0]);
    if (
      found.length === 1 &&
      m.name === target.model &&
      m.model === target.model &&
      m.digest === target.digest
    )
      return hashLocal(["ollama-v1", endpoint, m]);
  } catch {}
  throw new LocalError(invalid);
}
function chat(model: string, brief?: string) {
  const { messages, max_tokens, response_format } = packet(model, brief);
  return {
    model,
    stream: false,
    think: false,
    messages,
    format: response_format.json_schema.schema,
    options: { temperature: 0, num_predict: max_tokens },
  };
}
const count = z.number().int().positive().max(100000000);
const counts = z.object({ prompt_eval_count: count, eval_count: count });
function answer(raw: unknown, model: string, draft: boolean) {
  const usage = counts.safeParse(raw);
  const tokens = usage.success
    ? usage.data.prompt_eval_count + usage.data.eval_count
    : undefined;
  const result = counts
    .extend({
      model: z.literal(model),
      done: z.literal(true),
      done_reason: z.literal("stop"),
      message: z
        .object({
          role: z.literal("assistant"),
          content: z.string().max(5000),
          thinking: z.literal("").optional(),
          tool_calls: z.tuple([]).optional(),
        })
        .strict(),
      created_at: z.string().optional(),
      total_duration: z.number().nonnegative().optional(),
      load_duration: z.number().nonnegative().optional(),
      prompt_eval_duration: z.number().nonnegative().optional(),
      eval_duration: z.number().nonnegative().optional(),
    })
    .strict()
    .safeParse(raw);
  if (!result.success) return { tokens, output: undefined };
  const data = result.data;
  return normalize(
    {
      model,
      object: "chat.completion",
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: { role: "assistant", content: data.message.content },
        },
      ],
      usage: {
        prompt_tokens: data.prompt_eval_count,
        completion_tokens: data.eval_count,
        total_tokens: tokens,
      },
    },
    model,
    draft,
  );
}
export function adapter(target: Target, fixture?: Transport) {
  const ollama = "digest" in target;
  const send = fixture ?? (ollama ? loopback(11434, true) : loopback());
  return {
    engine: ollama ? ("ollama" as const) : ("lmstudio" as const),
    label: ollama ? "Ollama" : "LM Studio",
    address: ollama ? endpoint : "127.0.0.1:1234",
    digest: ollama ? target.digest : undefined,
    inspect: (signal: AbortSignal) =>
      ollama
        ? snapshot(send, target, signal)
        : identify(send, target.model, signal),
    generate: async (brief: string | undefined, signal: AbortSignal) => {
      const raw = await send(
        (ollama ? chat : packet)(target.model, brief),
        signal,
      );
      return (ollama ? answer : normalize)(
        raw,
        target.model,
        brief !== undefined,
      );
    },
  };
}
