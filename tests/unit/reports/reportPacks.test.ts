import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { starter, signReport, inspectReport } from "../../../sdk/reports/report.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Registry, catalog } from "../../../server/extensions/extensions.ts";
import { ToolReads } from "../../../server/extensions/toolReads.ts";
import { ReportPacks } from "../../../server/reports/reportPacks.ts";
const employee = "studio-researcher";
const install = (file: unknown = "starter") => {
  const { digest, publisher } = inspectReport(file);
  return { op: "install", employee, file, digest, publisher };
};
function setup() {
  const lab = new Lab(":memory:"),
    db = lab.db,
    r = new Runner(lab),
    registry = new Registry(db, r.team),
    reads = new ToolReads(db, registry);
  const c = {
    origin: "https://fixture.invalid",
    key: "a".repeat(43),
    business: "Demo",
    employee,
    nonce: "",
  };
  let calls = 0;
  const make = (sample = false, hook = () => {}) =>
    new ReportPacks(
      db,
      registry,
      reads,
      r.holds,
      sample,
      () => c,
      async (url, req) => {
        calls++;
        assert.equal(url, c.origin + "/api/business-agent");
        assert.deepEqual(JSON.parse(String(req?.body)), {
          task: "leads",
          offset: 0,
        });
        hook();
        return Response.json({
          business: "Demo",
          leads: [{ name: "Hidden", nextActionAt: "2000-01-01" }, {}],
        });
      },
    );
  const packs = make(),
    view = () => packs.view("studio")!,
    change = (op: string) =>
      packs.act("studio", { op, revision: view().revision });
  const connect = () => {
    c.nonce = registry.apply("studio", {
      kind: "install",
      spec: catalog[1],
      employee,
    }).installed[0].hash;
  };
  return {
    db,
    packs,
    make,
    view,
    change,
    connect,
    c,
    registry,
    calls: () => calls,
    reads,
    r,
  };
}
test("strict signed report, office isolation, rollback and publisher pin", () => {
  const f = setup();
  try {
    const key = generateKeyPairSync("ed25519").privateKey;
    const custom = { ...starter, id: "my-report" };
    for (const edit of [
      { routine: { weekday: "Friday", enabled: true } },
      { dependency: { ...starter.dependency, version: "*" } },
      { permission: "send" },
      { columns: ["due", "due"] },
      { example: [{ name: "private" }] },
    ])
      assert.throws(() => signReport({ ...custom, ...edit }, key));
    const file = signReport(custom, key);
    assert.throws(() =>
      inspectReport({ ...file, spec: { ...file.spec, title: "Changed" } }),
    );
    assert.deepEqual(inspectReport(file).trial, {
      records: 6,
      due: 2,
      missing: 1,
    });
    f.packs.act("studio", install(file));
    assert.equal(f.view().enabled, false);
    assert.throws(() => f.packs.act("cloud", install(file)));
    f.packs.act("cloud", { ...install(file), employee: "cloud-researcher" });
    f.change("enable");
    assert.equal(f.packs.view("cloud")?.enabled, false);
    assert.equal(f.registry.list("studio").installed.length, 0);
    const revision = f.view().revision;
    f.packs.act("studio", {
      ...install(signReport({ ...custom, version: "1.1.0" }, key)),
      revision,
    });
    assert.equal(f.view().enabled, false);
    assert.throws(() => f.packs.act("studio", { op: "enable", revision }));
    f.change("rollback");
    assert.equal(f.view().info.spec.version, "1.0.0");
    assert.equal(f.view().enabled, false);
    f.change("remove");
    assert.throws(
      () =>
        f.packs.act(
          "studio",
          install(
            signReport(custom, generateKeyPairSync("ed25519").privateKey),
          ),
        ),
      /Publisher/,
    );
    assert.equal(f.view(), null);
    assert.equal(f.calls(), 0);
  } finally {
    f.db.close();
  }
});
test("single read approvals fail on stale scope, new instance, pause, revoke or late disable", async () => {
  const f = setup();
  try {
    f.packs.act("studio", install());
    f.change("enable");
    const review = (packs = f.packs) =>
      packs.review("studio", f.view().revision).ticket;
    const read = (ticket: string, packs = f.packs) =>
      packs.read("studio", ticket, new AbortController().signal);
    assert.throws(() => review());
    f.connect();
    assert.throws(() => review(f.make(true)));
    const old = review();
    await assert.rejects(read(old, f.make()));
    await assert.rejects(
      f.packs.read("cloud", old, new AbortController().signal),
    );
    f.c.business = "Different";
    await assert.rejects(read(old));
    f.c.business = "Demo";
    const stale = review();
    f.r.holds.change("studio", true, 0);
    assert.match(f.view().status, /Company paused/);
    f.r.holds.change("studio", false, f.r.holds.current("studio").revision);
    await assert.rejects(read(stale));
    assert.equal(f.calls(), 0);
    const one = review();
    const result = await read(one);
    assert.deepEqual(result.counts, { records: 2, due: 1, missing: 1 });
    assert.doesNotMatch(JSON.stringify(result), /Hidden/);
    await assert.rejects(read(one));
    const late = f.make(false, () => f.change("disable"));
    await assert.rejects(read(review(late), late));
    assert.equal(
      f.reads.recent("studio").filter((r) => r.state === "Completed").length,
      1,
    );
    f.change("enable");
    const revoked = review();
    f.registry.apply("studio", {
      kind: "remove",
      id: "pipeline-summary",
      hash: f.c.nonce,
    });
    f.connect();
    await assert.rejects(read(revoked));
    assert.equal(f.calls(), 2);
    f.change("remove");
    assert.equal(f.registry.list("studio").installed.length, 1);
  } finally {
    f.db.close();
  }
});
test("the next step distinguishes setup, holds and departure", () => {
  const f = setup();
  try {
    f.packs.act("studio", install());
    f.connect();
    assert.match(f.view().status, /Report off/);
    f.change("enable");
    assert.match(f.view().status, /configured/);
    const scope = f.r.holds.employee("studio", employee).scope;
    f.r.holds.change(scope, true, 0);
    assert.match(f.view().status, /Specialist paused/);
    f.r.holds.change(scope, false, f.r.holds.current(scope).revision);
    f.c.nonce = "expired";
    assert.match(f.view().status, /host setup/);
    f.r.team.apply("studio", { kind: "retire", employee });
    assert.match(f.view().status, /reinstall/);
    assert.equal(f.view().resource, undefined);
    f.change("remove");
  } finally {
    f.db.close();
  }
});
