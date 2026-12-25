import { generateKeyPairSync } from "node:crypto";
import { pack, inspect, scaffold } from "../../../sdk/workflows/workflow.ts";
import { publish } from "../../../sdk/workflows/event.ts";
import { accept } from "../../../server/operations/events.ts";
import { Director } from "../../../server/operations/director.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Lab } from "../../../server/lab.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("connector is independent from publisher, scoped, deduplicated and revocable", () => {
  const d = new Director(new Runner(new Lab(":memory:")));
  const pub = generateKeyPairSync("ed25519"),
    source = generateKeyPairSync("ed25519");
  const bundle = pack(
    {
      ...scaffold("restock"),
      trigger: "event",
      event: { topic: "stock.low", fields: ["remaining"] },
    },
    pub.privateKey,
  );
  const g = d.install(
    "studio",
    bundle,
    inspect(bundle).publisherKey,
    ["studio-researcher"],
    String(source.publicKey.export({ type: "spki", format: "pem" })),
  );
  const e = {
    office: "studio",
    topic: "stock.low",
    installation: g.generation,
    id: "batch1",
    at: Date.now(),
    values: [10],
  };
  const deliver = (patch: object = {}) =>
    accept(d, publish({ ...e, ...patch }, source.privateKey));
  assert.throws(() => accept(d, publish(e, pub.privateKey)));
  for (const patch of [
    { office: "cloud" },
    { at: 0 },
    { topic: "stock.high" },
    { values: [1, 2] },
  ])
    assert.throws(() => deliver(patch));
  assert.equal(deliver(), "Queued");
  for (let n = 0; n < 100; n++) assert.equal(deliver(), "Duplicate");
  assert.equal(d.list("studio").missions.length, 1);
  assert.throws(() => deliver({ values: [11] }));
  d.remove("studio", g.generation);
  assert.throws(() => deliver());
});
