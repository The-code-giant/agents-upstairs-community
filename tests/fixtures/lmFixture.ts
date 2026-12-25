import { Lab } from "../../server/lab.ts";
import { Runner } from "../../server/runtime/runner.ts";
import { LocalDesk } from "../../server/conversation/localDesk.ts";
import type { Transport } from "../../server/runtime/lmStudio.ts";
export const target = {
  employee: "studio-researcher",
  model: "fixture-model",
  trustedOffline: true as const,
};
export const models = (context_length = 4096) => ({
  models: [
    {
      type: "llm",
      key: "fixture",
      loaded_instances: [{ id: target.model, config: { context_length } }],
    },
  ],
});
export const answer = (draft = false) => ({
  model: target.model,
  object: "chat.completion",
  choices: [
    {
      index: 0,
      finish_reason: "stop",
      message: {
        role: "assistant",
        content: JSON.stringify(
          draft
            ? {
                draft: "Confirm the delivery date.",
                uncertainty: "The date is unknown.",
              }
            : { decision: "WAIT" },
        ),
      },
    },
  ],
  usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 },
});
export const respond: Transport = async (body) =>
  body ? answer(JSON.stringify(body).includes("internal_draft")) : models();
export function setup(transport = respond) {
  const lab = new Lab(":memory:");
  const r = new Runner(lab, async () => {
    throw Error("No Codex");
  });
  const calls: unknown[] = [];
  const desk = new LocalDesk(
    r,
    false,
    (b, s) => {
      calls.push(b);
      return transport(b, s);
    },
    (o) => (o === "studio" ? target : undefined),
  );
  const run = (input: unknown, signal = new AbortController().signal) =>
    desk.run("studio", input, signal, () => true);
  const check = () => run({ kind: "check" });
  const test = (ticket?: string) =>
    run({ kind: "trial", ticket, confirm: true });
  return { lab, r, calls, desk, run, check, test };
}
