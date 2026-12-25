import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Setup } from "../../../server/workspace/setup.ts";

test("remembered browser requires password enrollment and fresh proof, and revokes every derived session", async (t) => {
  const lab = new Lab(":memory:", false),
    r = new Runner(lab),
    s = new Setup(r);
  t.after(() => lab.db.close());
  const password = "fixture-sign-in-only",
    origin = "http://127.0.0.1:4398";
  await s.act("owner", { name: "Fixture owner", password });
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const spki = publicKey
    .export({ type: "spki", format: "der" })
    .toString("base64");
  await assert.rejects(s.login("wrong-password", spki, origin));
  assert.equal(
    lab.db.prepare("SELECT COUNT(*) n FROM trusted_browsers").get()?.n,
    0,
  );
  const temporary = await s.login(password);
  const first = await s.login(password, spki, origin);
  const id = first.device!;
  const fresh = new Setup(r);
  assert.throws(() => fresh.browsers.challenge(id, origin + "0"));
  const proof = (nonce: string) =>
    sign(
      "sha256",
      Buffer.from(
        JSON.stringify(["Agents Upstairs sign-in", origin, id, nonce]),
      ),
      { key: privateKey, dsaEncoding: "ieee-p1363" },
    ).toString("base64");
  const bad = fresh.browsers.challenge(id, origin).nonce;
  assert.throws(() => fresh.renew(origin, id, bad, "invalid"));
  assert.throws(() => fresh.renew(origin, id, bad, proof(bad)));
  const nonce = fresh.browsers.challenge(id, origin).nonce;
  const renewed = fresh.renew(origin, id, nonce, proof(nonce));
  assert.throws(() => fresh.renew(origin, id, nonce, proof(nonce)));
  const late = fresh.browsers.challenge(id, origin).nonce;
  fresh.logout("Bearer " + renewed.session);
  assert.throws(() => fresh.renew(origin, id, late, proof(late)));
  assert.throws(() => fresh.browsers.challenge(id, origin));
  assert(!s.valid("Bearer " + first.session));
  assert(!s.valid("Bearer " + renewed.session));
  assert(s.valid("Bearer " + temporary.session));
});
