import { Vault } from "../../../server/workspace/vault.ts";
import { Lab } from "../../../server/lab.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("reviewed Markdown has scoped identity, top three recall, dedup and removal", () => {
  const db = new Lab(":memory:");
  const vault = new Vault(db);
  const save = {
    kind: "save",
    draft: { source: "handoff.md", text: "Blue ledger" },
  };
  vault.handle("studio", save);
  vault.handle("studio", save);
  assert.equal(vault.read("studio").length, 1);
  assert.throws(() =>
    vault.handle("studio", {
      kind: "save",
      draft: { source: "a", text: "password=bad" },
    }),
  );
  for (let i = 0; i < 5; i++)
    vault.handle("studio", {
      kind: "save",
      draft: { source: "file" + i, text: "ledger" },
    });
  assert.equal(vault.read("studio", "blue ledger").length, 3);
  const item = new Vault(db).read("studio", "blue ledger")[0];
  assert.equal(item.source, "handoff.md");
  vault.handle("cloud", { kind: "forget", id: item.id });
  assert.equal(vault.read("cloud").length, 0);
  assert.equal(vault.read("studio", "blue").length, 1);
  vault.handle("studio", { kind: "forget", id: item.id });
  assert.equal(vault.read("studio", "blue").length, 0);
});
