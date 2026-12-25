import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { scaffold, pack, inspect } from "../../../sdk/workflows/workflow.ts";
test("author SDK signs a portable workflow and denies operations outside its declared capabilities", () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const w = scaffold("daily-brief");
  const signed = pack(w, privateKey);
  assert.equal(inspect(signed).slug, "local.daily-brief");
  for (const change of [
    { title: "New title" },
    { network: ["example.org"] },
    { permissions: ["mail.send"] },
    { script: "run" },
  ])
    assert.throws(() => inspect({ ...signed, spec: { ...w, ...change } }));
});

import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Host } from "../../../server/operations/workflows.ts";

test("desktop workflow reviews describe triggers, recipients and deliverables before authority", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let calls = 0;
  const prompts: string[] = [];
  const host = new Host(
    new Runner(lab, async () => {
      calls++;
      throw Error("unexpected inference");
    }),
    () => false,
    async (info) => {
      prompts.push(info);
      return false;
    },
  );
  const office = "studio";
  const { privateKey } = generateKeyPairSync("ed25519");
  const spec = scaffold("weekly-brief");
  const employee = host.view(office).people[0];
  const bundle = pack({ ...spec, trigger: "pipeline.changed" }, privateKey);
  await assert.rejects(
    host.handle(office, {
      kind: "install",
      bundle,
      pin: inspect(bundle).publisherKey,
      employees: [employee.id],
      confirm: true,
    }),
  );
  assert.equal(host.view(office).grants.length, 0);
  assert.match(prompts[0], /Future changes to pipeline totals/);
  assert(prompts[0].includes(employee.name));
  assert(prompts[0].includes(spec.steps[0].instruction));
  const manual = pack(spec, privateKey);
  const grant = host.manager.install(
    office,
    manual,
    inspect(manual).publisherKey,
    [employee.id],
  );
  const request = {
    generation: grant.generation,
    objective: "Prepare a weekly decision brief",
  };
  const plan = host.manager.plan(office, grant.generation, request.objective);
  await assert.rejects(
    host.handle(office, {
      ...request,
      kind: "queue",
      digest: plan.id,
      confirm: true,
    }),
  );
  assert.equal(prompts.length, 2);
  assert(prompts[1].includes(request.objective));
  assert(prompts[1].includes(employee.name));
  assert.match(prompts[1], /Evidence, Options/);
  for (const p of prompts)
    assert.doesNotMatch(p, /"grant"|"generation"|\[object|undefined/);
  assert.equal(host.view(office).missions.length, 0);
  assert.equal(calls, 0);
});
