import test from "node:test";
import assert from "node:assert/strict";
import { catalog, descriptor, manifest } from "../../../server/extensions/manifest.ts";
import { pack } from "../../../server/extensions/publish.ts";
import { generateKeyPairSync } from "node:crypto";
test("bundled guidance is distinct and does not grant a connector", () => {
  const added = catalog.slice(2);
  assert.equal(new Set(added.map((x) => x.skill)).size, 4);
  assert.equal(new Set(catalog.map((x) => x.id)).size, 6);
  const { privateKey } = generateKeyPairSync("ed25519");
  for (const x of added) {
    assert.equal(manifest(x).tool, "local_checklist");
    assert.deepEqual(descriptor(x).permissions, ["sample.read"]);
    assert.equal(descriptor(x).publisher, "builtin");
    assert.throws(() => pack(x, privateKey));
    const local = { ...x, skill: "Existing custom guidance." };
    assert.equal(descriptor(local).publisher, "local");
    assert.doesNotThrow(() => pack(local, privateKey));
  }
});
