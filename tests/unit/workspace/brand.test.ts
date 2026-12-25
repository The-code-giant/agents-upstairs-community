import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (file: string) => readFileSync(file, "utf8");

test("the offline brand shares one local mark and preserves existing office storage", () => {
  const welcome = read("src/app/Welcome.tsx");
  assert.match(welcome, /import brandMark from "\.\.\/brand\.png"/);
  assert.match(welcome, /Send it upstairs\./);
  assert.match(read("index.html"), /Agents Upstairs · Operations/);
  assert.match(read("src/brand.svg"), /viewBox="0 0 40 40"/);
  // The host only permits same-origin assets. Smaller images become blocked data URLs.
  assert.ok(readFileSync("src/brand.png").length > 4096);
  const desktop = read("desktop.cjs");
  assert.match(desktop, /app\.setName\("Agents Upstairs(?: Community)?"\)/);
  assert.match(desktop, /app\.getPath\("appData"\), "CompanyOS(?: Community)?"/);
  assert.match(desktop, /app\.setPath\("userData", profile\)/);
});
