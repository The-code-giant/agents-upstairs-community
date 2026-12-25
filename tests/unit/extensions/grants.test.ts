import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Staff } from "../../../server/team/staff.ts";
import {
  analytics,
  catalog,
  Registry,
  summary,
  digest,
  readSkill,
} from "../../../server/extensions/extensions.ts";
import { pack } from "../../../server/extensions/publish.ts";
import { boundedJson } from "../../../server/runtime/bounded.ts";
const employee = "studio-researcher";
const spec = { ...catalog[0], id: "check-traffic" };
const { id } = spec;
const key = generateKeyPairSync("ed25519").privateKey;
const bundle = pack(spec, key);
const next = pack(
  {
    ...spec,
    version: "2.0.0",
    permission: "analytics.summary",
    tool: "analytics_report",
  },
  key,
);
function setup() {
  const db = new Lab(":memory:").db;
  const registry = new Registry(db, new Staff(db));
  const act = (data: object) =>
    registry.apply("studio", { id, employee, ...data }).installed[0];
  return { registry, act, check: () => registry.check("studio", id, employee) };
}
test("signed lifecycle pins issuer across removal, requires approval for new rights and rotates receipts", async () => {
  const { registry, act, check } = setup();
  const install = { kind: "install", bundle, trusted: bundle.publisher };
  assert.throws(() => act({ ...install, trusted: "wrong" }));
  const first = act(install);
  assert.equal(first.enabled, true);
  const upgrade = {
    kind: "upgrade",
    hash: first.hash,
    bundle: next,
    property: "122",
  };
  assert.throws(() =>
    act({
      ...upgrade,
      bundle: pack(next.spec, generateKeyPairSync("ed25519").privateKey),
    }),
  );
  assert.throws(() => act({ ...upgrade, property: "0" }));
  assert.throws(() => act({ ...upgrade, bundle: undefined, spec: next.spec }));
  assert.equal(first.hash, check().nonce);
  const pending = act(upgrade);
  assert.equal(pending.enabled, false);
  assert.throws(check);
  assert.throws(() => act({ kind: "approve", hash: first.hash }));
  const approved = act({ kind: "approve", hash: pending.hash });
  assert.equal(approved.enabled, true);
  const read = (property: string, office: string, fn = () => {}) =>
    analytics(
      registry,
      "studio",
      id,
      employee,
      () => ({ property, office, key: "fixture" }),
      async () => {
        fn();
        return Response.json({
          rows: [
            { metricValues: [1, 2, 3, 4].map((n) => ({ value: String(n) })) },
          ],
        });
      },
    );
  await assert.rejects(read("123", "studio"));
  await assert.rejects(read("122", "cloud"));
  assert.deepEqual(await read("122", "studio"), ["1", "2", "3", "4"]);
  await assert.rejects(
    read("122", "studio", () => {
      act({ kind: "rollback", hash: approved.hash });
    }),
  );
  assert.throws(check);
  act({ kind: "approve", hash: registry.list("studio").installed[0].hash });
  assert.equal(check().version, "1.0.0");
  assert.notEqual(first.hash, check().nonce);
  act({ kind: "remove", hash: check().nonce });
  assert.throws(() => act({ kind: "rollback", hash: approved.hash }));
  assert.throws(() => act({ kind: "install", spec }));
  assert.equal(act(install).enabled, true);
});
test("same CRM connector reinstalled cannot complete prior request", async () => {
  const { registry, act } = setup();
  const install = { kind: "install", spec: catalog[1] };
  const a = act(install);
  await assert.rejects(
    summary(registry, "studio", employee, "Example", async () => {
      act({ kind: "remove", id: a.spec.id, hash: a.hash });
      act(install);
      return { business: "Example", leads: [] };
    }),
    /Grant changed/,
  );
});
test("field reordering preserves digest, malformed skills and excessive responses fail", async () => {
  assert.equal(
    digest(spec),
    digest(Object.fromEntries(Object.entries(spec).reverse()) as typeof spec),
  );
  for (const body of ["---", "x\u0000x", "a\u202eb"])
    assert.throws(() =>
      readSkill("---\nname: bad\ndescription: Test\n---\n" + body),
    );
  await assert.rejects(
    boundedJson(new Response(" ".repeat(513) + "{}"), 512),
    /too large/,
  );
});

import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("CLI accepts a regular skill but refuses links and traversal", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cos-skill-")));
  try {
    const file = join(dir, "SKILL.md");
    writeFileSync(
      file,
      "---\nname: example\ndescription: Check evidence\n---\nReview the results.",
    );
    symlinkSync(file, join(dir, "alias.md"));
    const run = (p: string) =>
      spawnSync(
        process.execPath,
        ["--import", "tsx", "server/sdk.ts", "check", p],
        { encoding: "utf8" },
      );
    assert.equal(run(file).status, 0);
    const huge = join(dir, "huge.md");
    writeFileSync(huge, "a".repeat(8193));
    assert.match(run(huge).stderr, /small regular file/);
    for (const p of [join(dir, "alias.md"), dir + "/sub/../SKILL.md"])
      assert.match(run(p).stderr, /without links or traversal/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { saveReport, lastReport } from "../../../plugins/analytics/analytics.ts";
import { validate } from "../../../server/extensions/publish.ts";
import { createPublicKey } from "node:crypto";
test("Analytics storage isolates properties and pinned CLI verification rejects ambiguous envelopes", () => {
  const db = new Lab(":memory:").db;
  const values = ["1", "2", "3", "4"];
  saveReport(db, "cloud", "11", values, "API");
  assert.equal(lastReport(db, "studio"), undefined);
  assert.equal(lastReport(db, "cloud")?.property, "11");
  assert.throws(() => saveReport(db, "cloud", "12", values, "API"));
  assert.throws(() => saveReport(db, "studio", "00", values, "API"));
  const other = pack(spec, generateKeyPairSync("ed25519").privateKey);
  assert.throws(() =>
    validate({ ...bundle, publicKey: other.publicKey }, createPublicKey(key)),
  );
  const extra = { ...bundle, command: "bad" };
  assert.throws(() => validate(extra, createPublicKey(key)));
});

import { serve } from "../../../server/http.ts";
import { simulate } from "../../../sdk/extensions/extensions.ts";
test("offline descriptor, pause, rollback, export-only retention and deletion stay scoped", () => {
  const { registry, act, check } = setup();
  const result = simulate({ bundle });
  assert.deepEqual(result.steps, [
    "installed",
    "suspended",
    "resumed",
    "removed",
  ]);
  const expectedChecks = {
    authorized: true,
    wrongCoworkerDenied: true,
    otherOfficeDenied: true,
    suspendedDenied: true,
    resumedFreshNonce: true,
    removedDenied: true,
  };
  assert.deepEqual(result.checks, expectedChecks);
  assert.deepEqual(Object.keys(result).sort(), [
    "checks",
    "descriptor",
    "simulation",
    "steps",
    "trust",
  ]);
  const descriptor = result.descriptor;
  for (const extra of [simulate({ spec }), simulate({ bundle: next })]) {
    assert.deepEqual(extra.steps, result.steps);
    assert.deepEqual(extra.checks, expectedChecks);
    assert.deepEqual(Object.keys(extra).sort(), [
      "checks",
      "descriptor",
      "simulation",
      "steps",
      "trust",
    ]);
    assert.notDeepEqual(extra.descriptor, descriptor);
  }
  const install = {
    kind: "install",
    bundle,
    trusted: bundle.publisher,
    descriptor,
  };
  for (const bad of [
    { entrypointType: "script" },
    { hostCompatibility: 9 },
    ...["uiSlots", "events", "dependencies", "network"].map((key) => ({
      [key]: ["extra"],
    })),
  ])
    assert.throws(() =>
      act({ ...install, descriptor: { ...descriptor, ...bad } }),
    );
  const first = act(install);
  const update = {
    kind: "upgrade",
    hash: first.hash,
    bundle: next,
    property: "11",
  };
  assert.throws(() => act({ ...update, descriptor }));
  const upgraded = act(update);
  const allowed = act({ kind: "approve", hash: upgraded.hash });
  const off = act({ kind: "suspend", hash: allowed.hash });
  assert.throws(check);
  const back = act({ kind: "rollback", hash: off.hash });
  assert.ok(back.suspended && back.paused);
  const ok = act({ kind: "approve", hash: back.hash });
  assert.throws(check);
  assert.throws(() => act({ ...update, hash: ok.hash }));
  const resumed = act({ kind: "resume", hash: ok.hash });
  assert.notEqual(check().nonce, first.hash);
  act({ kind: "remove", hash: resumed.hash, retain: true });
  assert.throws(check);
  const copy = registry.list("studio").archived[0];
  assert.deepEqual(JSON.parse(copy.body), bundle);
  assert.equal(registry.list("cloud").archived.length, 0);
  assert.throws(() => act({ kind: "purge", receipt: "old" }));
  act({ kind: "purge", receipt: copy.receipt });
  assert.equal(registry.list("studio").archived.length, 0);
});
test("ownerless extension POST is denied even with same origin", async () => {
  const lab = new Lab(":memory:");
  const server = serve(lab);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error();
    const origin = "http://127.0.0.1:" + addr.port;
    const res = await fetch(origin + "/api/studio/extensions", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ kind: "install", spec, employee }),
    });
    assert.equal(res.status, 403);
    assert.equal(await res.text(), "Owner required");
  } finally {
    server.close();
    lab.db.close();
  }
});

test("same-version property changes revoke access until separately approved, including rollback", () => {
  const { act, check } = setup();
  const first = act({
    kind: "install",
    bundle: next,
    trusted: next.publisher,
    property: "123",
  });
  const change = {
    kind: "configure",
    hash: first.hash,
    property: "456",
    confirm: true,
  };
  for (const invalid of [
    { property: "123" },
    { property: "0" },
    { confirm: false },
    { hash: "old" },
  ])
    assert.throws(() => act({ ...change, ...invalid }));
  assert.equal(check().property, "123");
  const before = check().nonce;
  assert.equal(before, first.hash);
  const paused = act(change);
  assert.equal(paused.previousProperty, "123");
  assert.throws(check);
  assert.throws(() => act({ ...change, hash: paused.hash, property: "789" }));
  const active = act({ kind: "approve", hash: paused.hash });
  assert.equal(check().property, "456");
  const updated = check().nonce;
  assert.notEqual(updated, before);
  const restored = act({ kind: "rollback", hash: active.hash });
  assert.throws(check);
  assert.equal(restored.property, "123");
  act({ kind: "approve", hash: restored.hash });
  assert.equal(check().property, "123");
  assert.notEqual(check().nonce, before);
  assert.notEqual(check().nonce, updated);
});
