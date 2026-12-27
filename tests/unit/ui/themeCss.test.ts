import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const themePath = join("src", "app", "style.css");

function readCss(path: string): string {
  return readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
}

test("the global theme defines its core :root custom properties", () => {
  const root = /(?:^|})\s*:root\s*\{([^{}]*)\}/.exec(readCss(themePath));
  assert.ok(root, `${themePath} must declare global theme tokens in :root`);

  for (const token of ["--line", "--muted", "--green"]) {
    assert.match(
      root[1],
      new RegExp(`(?:^|;)\\s*${token}\\s*:\\s*[^;\\s]`),
      `${token} must have a value in ${themePath}'s :root block`,
    );
  }
});

test("the global :focus-visible rule gives keyboard-focused controls an outline", () => {
  const rule = /(?:^|})\s*:focus-visible\s*(?:,[^{}]+)?\{([^{}]*)\}/.exec(readCss(themePath));
  assert.ok(rule, `${themePath} must define a global :focus-visible rule`);
  assert.match(
    rule[1],
    /(?:^|;)\s*outline\s*:\s*[1-9]\d*px\s+solid\s+[^;\s]/,
    `${themePath}'s :focus-visible rule must declare a visible outline`,
  );
});

test("source stylesheets contain no active SVG data URLs", () => {
  const stylesheets = readdirSync("src", { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".css"));
  const violations = stylesheets
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => /data:image\/svg\+xml/i.test(readCss(path)))
    .sort();

  assert.deepEqual(violations, [], "SVG data URLs are blocked by the app's CSP");
});
