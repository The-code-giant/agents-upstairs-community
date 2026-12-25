import test from "node:test";
import assert from "node:assert/strict";
import { Vault } from "../../../server/workspace/vault.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { excerpts } from "../../../sdk/extensions/markdown.ts";
test("review excerpts and export current knowledge only", () => {
  const lab = new Lab(":memory:"),
    r = new Runner(lab),
    v = new Vault(lab);
  const sections = excerpts("A".repeat(2000) + "\n## Safe\nFollow up");
  assert(sections.length >= 2);
  assert.equal(sections.join(""), "A".repeat(2000) + "\n## Safe\nFollow up");
  const a = v.handle("studio", {
    kind: "save",
    draft: { source: "Notes.md", text: "First content" },
  })[0];
  v.handle("studio", {
    kind: "save",
    previous: a.id,
    draft: { source: "Notes.md", text: "Current content" },
  });
  v.handle("cloud", {
    kind: "save",
    draft: { source: "Other.md", text: "Other company" },
  });
  assert.match(v.exportNotes("studio"), /Current content/);
  assert.doesNotMatch(v.exportNotes("studio"), /First content|Other company/);
  assert.equal(r.usage().used, 0);
});
