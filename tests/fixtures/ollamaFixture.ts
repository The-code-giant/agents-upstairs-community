import type { Transport } from "../../server/runtime/lmStudio.ts";
import { target, answer } from "./lmFixture.ts";
export const ollama = {
  ...target,
  model: "example:3b",
  digest: "a".repeat(64),
};
export const loaded = () => ({
  models: [
    {
      model: ollama.model,
      name: ollama.model,
      digest: ollama.digest,
      size: 1234,
      context_length: 4096,
      details: { format: "gguf" },
      expires_at: new Date().toISOString(),
    },
  ],
});
export const reply = (draft = false) => ({
  model: ollama.model,
  done: true,
  done_reason: "stop",
  message: answer(draft).choices[0].message,
  prompt_eval_count: 25,
  eval_count: 9,
  total_duration: 2400000000,
});
export const serveOllama: Transport = async (body) =>
  body ? reply(JSON.stringify(body).includes("uncertainty")) : loaded();
