import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Staff } from "../../../server/team/staff.ts";
import { Registry, catalog } from "../../../server/extensions/extensions.ts";
import { RunSettings } from "../../../server/runtime/runSettings.ts";
import { ExtensionTrials } from "../../../server/extensions/extensionTrials.ts";
import { pack } from "../../../server/extensions/publish.ts";
const employee = "studio-researcher";
const install = {
  kind: "install",
  employee,
  id: catalog[0].id,
  spec: catalog[0],
};
function setup(t: import("node:test").TestContext) {
  const lab = new Lab(":memory:", true);
  t.after(() => lab.db.close());
  const registry = new Registry(lab.db, new Staff(lab.db));
  let now = 1,
    scope = "example";
  const settings = new RunSettings(lab.db);
  const trials = new ExtensionTrials(
    registry,
    { settings, scope: () => scope },
    () => now,
  );
  return {
    lab,
    registry,
    trials,
    settings,
    expire: () => (now += 600000),
    replace: () => (scope = "changed"),
  };
}
test("offline trials do not grant access and expire or consume once", async (t) => {
  const { registry, trials, expire } = setup(t);
  for (const token of [undefined, "fake"])
    assert.throws(
      () => trials.consume("studio", install, token),
      /Test offline/,
    );
  const a = await trials.test("studio", install);
  expire();
  assert.throws(() => trials.consume("studio", install, a.ticket), /expired/);
  const b = await trials.test("studio", install);
  trials.consume("studio", install, b.ticket);
  assert.throws(
    () => trials.consume("studio", install, b.ticket),
    /Test offline/,
  );
  assert.deepEqual(registry.list("studio").installed, []);
});
test("different employee, scope, settings, package, office and competing install invalidate a trial", async (t) => {
  const { registry, trials, settings, replace } = setup(t);
  const ticket = async () => (await trials.test("studio", install)).ticket;
  const a = await ticket();
  assert.throws(() => trials.consume("cloud", install, a));
  const b = await ticket();
  assert.throws(() =>
    trials.consume("studio", { ...install, employee: "studio-manager" }, b),
  );
  const c = await ticket();
  assert.throws(() =>
    trials.consume(
      "studio",
      { ...install, id: catalog[1].id, spec: catalog[1] },
      c,
    ),
  );
  const d = await ticket();
  settings.set("studio", employee, { effort: "medium" });
  assert.throws(() => trials.consume("studio", install, d));
  const e = await ticket();
  replace();
  assert.throws(() => trials.consume("studio", install, e));
  const f = await ticket();
  registry.apply("studio", install);
  assert.throws(() => trials.consume("studio", install, f));
});
test("signed upgrade checks signature and binds exact property while preserving the existing version", async (t) => {
  const { registry, trials } = setup(t);
  const key = generateKeyPairSync("ed25519").privateKey;
  const spec = { ...catalog[0], id: "audit-example" };
  const bundle = pack(spec, key);
  const current = registry.apply("studio", {
    kind: "install",
    employee,
    bundle,
    trusted: bundle.publisher,
  }).installed[0];
  const upgrade = {
    kind: "upgrade",
    employee,
    id: spec.id,
    hash: current.hash,
    shareDigest: current.shareDigest,
    bundle: pack(
      {
        ...spec,
        permission: "analytics.summary",
        tool: "analytics_report",
        version: "2.0.0",
      },
      key,
    ),
    property: "123",
  };
  await assert.rejects(
    trials.test("studio", {
      ...upgrade,
      bundle: { ...upgrade.bundle, signature: "invalid" },
    }),
  );
  const check = await trials.test("studio", upgrade);
  assert.match(check.result, /4 fictional/);
  assert.throws(() =>
    trials.consume("studio", { ...upgrade, property: "456" }, check.ticket),
  );
  assert.equal(registry.list("studio").installed[0].hash, current.hash);
});

test("one signed checklist survives a failed update and has independent office lifecycles", async (t) => {
  const { lab, registry, trials } = setup(t);
  const key = generateKeyPairSync("ed25519").privateKey;
  const id = "release-check";
  const spec = { ...catalog[0], id, skill: "Check release notes." };
  const bundle = pack(spec, key);
  const create = {
    kind: "install",
    employee,
    id,
    bundle,
    trusted: bundle.publisher,
  };
  const other = { ...create, employee: "cloud-researcher" };
  const apply = async (
    office: "studio" | "cloud",
    change: Record<string, unknown>,
  ) => {
    const { ticket } = await trials.test(office, change);
    trials.consume(office, change, ticket);
    return registry.apply(office, change).installed[0];
  };
  const first = await apply("studio", create);
  assert.deepEqual(registry.list("cloud").installed, []);
  const second = await apply("cloud", other);
  const independent = () => {
    assert.deepEqual(registry.list("cloud").installed, [second]);
    assert.equal(registry.check("cloud", id, other.employee).skill, spec.skill);
    assert.throws(() => registry.check("cloud", id, employee));
  };
  assert.notEqual(first.hash, second.hash);
  const assistant = new Staff(lab.db)
    .apply("studio", {
      kind: "ownerHire",
      name: "Jay",
      role: "Researcher",
      specialty: "Writing",
    })
    .employees.at(-1)!.id;
  const shared = registry.apply("studio", {
    kind: "share",
    id,
    employee: assistant,
    hash: first.hash,
    confirm: true,
  }).installed[0];
  const grant = registry.check("studio", id, assistant);
  const next = {
    ...spec,
    version: "2.0.0",
    skill: "Compare release notes to verified changes.",
  };
  const upgrade = {
    kind: "upgrade",
    employee,
    id,
    hash: shared.hash,
    shareDigest: shared.shareDigest,
    bundle: pack(next, key),
  };
  const trial = await trials.test("studio", upgrade);
  trials.consume("studio", upgrade, trial.ticket);
  // Fail the actual replacement after the old assignments have been cleared.
  lab.db.exec(
    "CREATE TEMP TRIGGER interrupt_install BEFORE INSERT ON extensions WHEN NEW.office='studio' BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  assert.throws(() => registry.apply("studio", upgrade), /interrupted/);
  lab.db.exec("DROP TRIGGER interrupt_install");
  assert.deepEqual(registry.list("studio").installed, [shared]);
  assert.equal(registry.check("studio", id, employee).skill, spec.skill);
  assert.deepEqual(registry.check("studio", id, assistant), grant);
  assert.throws(() => trials.consume("studio", upgrade, trial.ticket));
  independent();
  const updated = await apply("studio", upgrade);
  assert.equal(registry.check("studio", id, employee).skill, next.skill);
  assert.throws(() => registry.check("studio", id, assistant));
  const change = (kind: string, app: typeof first) =>
    registry.apply("studio", {
      kind,
      id,
      hash: app.hash,
      shareDigest: app.shareDigest,
    }).installed;
  const [prior] = change("rollback", updated);
  assert.equal(registry.check("studio", id, employee).skill, spec.skill);
  assert.notEqual(prior.hash, first.hash);
  assert.throws(() => registry.check("studio", id, assistant));
  const [paused] = change("suspend", prior);
  assert.throws(() => registry.check("studio", id, employee));
  independent();
  assert.deepEqual(change("remove", paused), []);
  assert.deepEqual(registry.list("studio").archived, []);
  assert.throws(() => registry.check("studio", id, employee));
  independent();
});
