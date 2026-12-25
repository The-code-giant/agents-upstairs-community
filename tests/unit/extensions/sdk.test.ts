import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import assert from "node:assert/strict";
import { pack, validate } from "../../../server/extensions/publish.ts";
import { catalog } from "../../../server/extensions/extensions.ts";
test("verify pinned publisher, prohibit drift and reserved ID collisions", () => {
  const a = generateKeyPairSync("ed25519"),
    b = generateKeyPairSync("ed25519");
  const spec = { ...catalog[0], id: "office-note" };
  const bundle = pack(spec, a.privateKey);
  assert.deepEqual(validate(bundle, a.publicKey), spec);
  assert.throws(() => validate(bundle, b.publicKey));
  assert.throws(() =>
    validate({ ...bundle, spec: { ...spec, version: "2.0.0" } }, a.publicKey),
  );
  assert.throws(() => pack(catalog[0], a.privateKey));
});
