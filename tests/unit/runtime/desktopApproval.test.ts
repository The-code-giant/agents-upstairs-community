import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { formatApprovalDialog } = require("../../../desktop.cjs") as {
  formatApprovalDialog: (
    detail: string,
    provider?: string,
  ) => {
    type: string;
    buttons: string[];
    defaultId: number;
    cancelId: number;
    message: string;
    detail: string;
  };
};

test("formatApprovalDialog defaults to provider-neutral copy when no provider is specified", () => {
  const opts = formatApprovalDialog("Draft launch plan");
  assert.equal(opts.message, "Run this task with your configured AI provider?");
  assert.match(opts.detail, /^Draft launch plan\n\n/);
  assert.match(opts.detail, /reviewed content/i);
  assert.match(opts.detail, /quota limit pauses the task/i);
  assert.match(opts.detail, /No silent paid fallback/i);
  assert.doesNotMatch(opts.message + opts.detail, /Codex|ChatGPT/i);
  assert.equal(opts.defaultId, 0);
  assert.equal(opts.cancelId, 0);
});

test("formatApprovalDialog formats Codex CLI, Antigravity CLI, and custom providers", () => {
  const codex = formatApprovalDialog("Review PR", "codex");
  assert.equal(codex.message, "Run this task with Codex CLI?");
  assert.match(codex.detail, /Codex CLI/);
  assert.doesNotMatch(codex.detail, /ChatGPT login/);

  const agy = formatApprovalDialog("Review PR", "Antigravity");
  assert.equal(agy.message, "Run this task with Antigravity CLI?");
  assert.match(agy.detail, /Antigravity CLI/);

  const ollama = formatApprovalDialog("Review PR", "Ollama (local)");
  assert.equal(ollama.message, "Run this task with Ollama (local)?");
  assert.match(ollama.detail, /Ollama \(local\)/);
});
