import { test } from "node:test";
import assert from "node:assert/strict";
import { discover, hostPath } from "../../../server/extensions/discover";
import { mkdtempSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
test("probe checks executable files only and keeps all routes disabled", () => {
  const dir = mkdtempSync(join(tmpdir(), "os-probe-"));
  try {
    writeFileSync(join(dir, "codex"), "#!/bin/sh\nexit 1", { mode: 0o700 });
    writeFileSync(join(dir, "agy"), "no", { mode: 0o600 });
    const rows = discover(dir);
    assert.deepEqual(
      rows.filter((r) => r.installed),
      [{ name: "Codex", installed: true, enabled: false }],
    );
    assert.ok(rows.every((r) => !r.enabled));
    assert.equal(
      discover(".").some((r) => r.installed),
      false,
    );
    assert.equal(readdirSync(dir).length, 2);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("discover detects codex, agy, and claude executables and hostPath deduplicates standard dirs", () => {
  const dir = mkdtempSync(join(tmpdir(), "os-probe-multi-"));
  try {
    for (const bin of ["codex", "agy", "claude"]) {
      writeFileSync(join(dir, bin), "#!/bin/sh\nexit 0", { mode: 0o700 });
    }
    const rows = discover(dir);
    const byName = new Map(rows.map((r) => [r.name, r]));
    assert.deepEqual(byName.get("Codex"), {
      name: "Codex",
      installed: true,
      enabled: false,
    });
    assert.deepEqual(byName.get("Antigravity"), {
      name: "Antigravity",
      installed: true,
      enabled: false,
    });
    assert.deepEqual(byName.get("Claude Code"), {
      name: "Claude Code",
      installed: true,
      enabled: false,
    });
    assert.equal(byName.get("Gemini CLI")?.installed, false);
    assert.equal(byName.get("Ollama")?.installed, false);

    const localBin = join(homedir(), ".local", "bin");
    const agyBin = join(homedir(), ".antigravity", "antigravity", "bin");
    const expanded = hostPath(dir).split(delimiter);
    assert.equal(expanded[0], dir);
    assert.ok(expanded.includes(localBin));
    assert.ok(expanded.includes(agyBin));
    assert.ok(expanded.includes("/opt/homebrew/bin"));
    assert.ok(expanded.includes("/usr/local/bin"));

    const deduped = hostPath([localBin, dir, localBin].join(delimiter)).split(
      delimiter,
    );
    assert.equal(deduped[0], localBin);
    assert.equal(deduped[1], dir);
    assert.equal(deduped.filter((entry) => entry === localBin).length, 1);
    assert.equal(new Set(deduped).size, deduped.length);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
