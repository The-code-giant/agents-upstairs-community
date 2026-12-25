import test from "node:test";
import assert from "node:assert/strict";
import { Host } from "../../../server/operations/workflows.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Lab } from "../../../server/lab.ts";
import { inspect, pack, scaffold } from "../../../sdk/workflows/workflow.ts";
import { generateKeyPairSync } from "node:crypto";
test("manager hires approved specialists atomically and reuses them", async () => {
  const h = new Host(new Runner(new Lab(":memory:")), () => false);
  const spec = scaffold("review");
  const key = generateKeyPairSync("ed25519").privateKey;
  const install = (id: string, titles: string[]) => {
    const bundle = pack(
      {
        ...spec,
        id,
        steps: titles.map((title) => ({ ...spec.steps[0], title })),
      },
      key,
    );
    return h.handle("studio", {
      kind: "install",
      bundle,
      pin: inspect(bundle).publisherKey,
      employees: titles.map(() => "@specialist"),
      confirm: true,
    });
  };
  await assert.rejects(install("research", ["Analyst"]));
  h.runner.team.apply("studio", { kind: "policy", allowHiring: true });
  await assert.rejects(install("overflow", ["Analyst", "Designer", "Editor"]));
  assert.equal(h.view("studio").people.length, 1);
  await install("research", ["Analyst"]);
  await install("inspect", ["Analyst"]);
  const v = h.view("studio");
  assert.equal(v.people.length, 2);
  assert.equal(v.grants[0].employees[0], v.grants[1].employees[0]);
  assert.equal(h.view("cloud").people.length, 1);
  await assert.rejects(install("research", ["Designer"]));
  assert.equal(h.view("studio").people.length, 2);
});
