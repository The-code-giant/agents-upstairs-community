import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("providers --json reports local availability without running tools or exposing paths", (t) => {
  const path = mkdtempSync(join(tmpdir(), "providers-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const tools = join(path, "bin");
  mkdirSync(tools);
  const bin = join(tools, "codex");
  const manifest = join(path, "package.json");
  const metadata = { bin: { codex: "bin/codex" }, version: "1.2.3" };
  writeFileSync(manifest, JSON.stringify(metadata));
  writeFileSync(bin, "#!/bin/sh\necho private-output\n");
  chmodSync(bin, 0o755);
  const run = (...args: string[]) => execFileSync(process.execPath, [
    "--import", "tsx", "server/runtime/providers.ts", ...args,
  ], {
    encoding: "utf8",
    env: { PATH: tools, TEST_TOKEN: "private-token" },
  });
  const stdout = run("--json");
  assert.ok(!stdout.includes(path));
  assert.doesNotMatch(stdout, /private-token|private-output/);
  const providers = JSON.parse(stdout);
  assert.deepEqual(providers.find((p: { name: string }) => p.name === "Codex"), {
    name: "Codex", installed: true, enabled: false, version: "1.2.3",
  });
  assert.deepEqual(providers.map((p: { name: string }) => p.name), [
    "Codex", "Antigravity", "Claude Code", "Gemini CLI", "Ollama", "LM Studio",
  ]);
  writeFileSync(manifest, JSON.stringify({ ...metadata, version: "private-token" }));
  const invalid = run("--json");
  assert.doesNotMatch(invalid, /private-token/);
  assert.equal(JSON.parse(invalid)[0].version, null);
  const table = run();
  assert.match(table, /Local executable discovery only/);
  assert.doesNotMatch(table, /LM Studio|version/);
  assert.ok(providers.some((p: { name: string; installed: boolean }) =>
    p.name === "Ollama" && !p.installed));
});
