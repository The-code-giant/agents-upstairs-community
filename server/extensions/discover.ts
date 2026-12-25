import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, delimiter } from "node:path";
const executables = {
  Codex: "codex",
  Antigravity: "agy",
  "Claude Code": "claude",
  "Gemini CLI": "gemini",
  Ollama: "ollama",
} as const;
export function hostPath(path = process.env.PATH ?? "") {
  const home = homedir();
  const extra = [
    join(home, ".local", "bin"),
    join(home, ".antigravity", "antigravity", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const entries = [...path.split(delimiter), ...extra].filter(Boolean);
  return [...new Set(entries)].join(delimiter);
}
// No shell, subprocess, version query, credential probe or network request.
export function discover(path: string) {
  const roots = path.split(delimiter).filter((p) => isAbsolute(p));
  return Object.entries(executables).map(([name, file]) => {
    const installed = roots.some((root) => {
      const bin = join(root, file);
      try {
        accessSync(bin, constants.X_OK);
        return statSync(bin).isFile();
      } catch {
        return false;
      }
    });
    return { name, installed, enabled: false };
  });
}
