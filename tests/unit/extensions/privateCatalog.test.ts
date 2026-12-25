import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { inspectCatalog, signCatalog, pack } from "../../../server/extensions/publish.ts";

test("private collections bind membership, order, publisher and package contents", () => {
  const a = generateKeyPairSync("ed25519"),
    b = generateKeyPairSync("ed25519");
  const specs = ["verify-one", "verify-two"].map((id) => ({
    id,
    version: "1.0.0",
    title: "Review",
    skill: "Check evidence",
    tool: "local_checklist" as const,
    permission: "sample.read" as const,
  }));
  const c = signCatalog(specs, a.privateKey);
  assert.deepEqual(
    inspectCatalog(JSON.parse(JSON.stringify(c)), a.publicKey).map(
      (x) => x.spec,
    ),
    specs,
  );
  assert.throws(() => inspectCatalog(c, b.publicKey));
  assert.throws(() => signCatalog([], a.privateKey));
  assert.throws(() => signCatalog([specs[0], specs[0]], a.privateKey));
  assert.throws(() =>
    signCatalog(
      Array.from({ length: 12 }, (_, i) => ({
        ...specs[0],
        id: "verify-" + i,
        skill: "a".repeat(800),
      })),
      a.privateKey,
    ),
  );
  for (const items of [
    c.items.slice(1),
    [...c.items].reverse(),
    [c.items[0], pack(specs[1], b.privateKey)],
    [c.items[0], { ...c.items[1], spec: { ...specs[1], skill: "Changed" } }],
  ])
    assert.throws(() => inspectCatalog({ ...c, items }));
  assert.throws(() => inspectCatalog({ ...c, extra: "untrusted" }));
});
