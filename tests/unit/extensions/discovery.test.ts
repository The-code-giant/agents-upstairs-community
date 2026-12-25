import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { Discovery } from "../../../plugins/prospects/discovery";
import { prospects } from "../../../plugins/prospects/prospects";
import { offices } from "../../../src/contracts";

const csv =
  '\uFEFFcategory,region,name,website\r\nDental clinic,"Vancouver, BC","Pine, West",https://www.pine.invalid/\r\nDental clinic,Vancouver,Pine,https://pine.invalid\r\nDental clinic,Vancouver,Cove,https://cove.invalid\r\nDental clinic,Vancouver,Hill,http://hill.invalid\r\nDental clinic,Ottawa,North,https://north.invalid';
function fixture(t: import("node:test").TestContext, sample = false) {
  const lab = new Lab(":memory:", sample);
  if (!sample) {
    lab.create("studio", offices.studio);
    lab.create("cloud", offices.cloud);
  }
  const runner = new Runner(lab);
  let now = 12345;
  const discovery = new Discovery(runner, () => now);
  t.after(() => {
    discovery.clear();
    lab.db.close();
  });
  for (const o of ["studio", "cloud"] as const)
    prospects(lab.db, o, { kind: "enable" });
  const run = (c: object) => discovery.run("studio", c)!;
  const quote = (value = csv) =>
    run({
      kind: "quote",
      category: "Dental",
      region: "Vancouver",
      file: sample
        ? null
        : {
            label: "Trade directory",
            hash: createHash("sha256").update(value).digest("hex"),
            bytes: Buffer.byteLength(value),
          },
    }).quote!;
  const search = (value = csv) => ({
    kind: "search",
    token: quote(value).token,
    confirm: true,
    cost: 0,
    ...(sample ? {} : { csv: value }),
  });
  return { lab, run, search, discovery, runner, expire: () => (now += 600001) };
}
test("no search without matching approval, scope and exact file bytes", (t) => {
  const { search, run, discovery, expire, runner, lab } = fixture(t);
  const q = search();
  for (const patch of [
    { confirm: false },
    { cost: 1 },
    { region: "Ottawa" },
    { provider: "paid" },
    { path: "file" },
  ])
    assert.throws(() => run({ ...q, ...patch }));
  assert.throws(() => discovery.run("cloud", q));
  assert.throws(() => run({ ...q, csv: csv + " " }), /changed/);
  assert.throws(() => run(q));
  const expired = search();
  expire();
  assert.throws(() => run(expired));
  const stale = search();
  runner.holds.change("studio", true, 0);
  runner.holds.change("studio", false, runner.holds.state("studio").revision);
  assert.throws(() => run(stale));
  assert.throws(
    () => run(search("name,email,region,category\nfoo,bar,here,thing")),
    /headings/,
  );
  assert.equal(run(search(csv + '\n"unterminated')).hits!.invalid, 2);
  assert.equal(run({ kind: "view" }).tray.length, 0);
  assert.equal(prospects(lab.db, "studio", { kind: "read" }).rows.length, 0);
});
test("quoted CSV, BOM, regional filter, deduplication, one-use staging and separate office", (t) => {
  const { run, search, discovery, runner } = fixture(t);
  const cmd = search(),
    h = run(cmd).hits!;
  assert.throws(() => run(cmd));
  assert.deepEqual(
    h.rows.map((x) => x.domain),
    ["pine.invalid", "cove.invalid"],
  );
  assert.equal(h.rows[0].name, "Pine, West");
  assert.equal(h.duplicates, 1);
  assert.equal(h.invalid, 1);
  const save = {
    kind: "stage",
    token: h.token,
    domains: ["pine.invalid"],
    confirm: true,
  };
  assert.throws(() => run({ ...save, domains: ["other.invalid"] }));
  assert.throws(() => discovery.run("cloud", save));
  const item = run(save).tray[0];
  assert.equal(item.line, 2);
  assert.throws(() => run(save));
  assert.deepEqual(
    run(search()).hits!.rows.map((x) => x.domain),
    ["cove.invalid"],
  );
  assert.equal(discovery.run("cloud", { kind: "view" })!.tray.length, 0);
  assert.throws(() =>
    discovery.run("cloud", { kind: "remove", id: item.id, confirm: true }),
  );
  const fresh = new Discovery(runner);
  assert.deepEqual(fresh.run("studio", { kind: "view" })!.tray, [item]);
  assert.equal(
    run({ kind: "remove", id: item.id, confirm: true }).tray.length,
    0,
  );
});
test("new suppression blocks the entire staged batch and is excluded from fresh results", (t) => {
  const { run, search, lab } = fixture(t);
  const h = run(search()).hits!;
  prospects(lab.db, "studio", {
    kind: "assess",
    candidate: {
      domain: "COVE.invalid",
      role: "Unknown",
      verified: false,
      matches: false,
      history: "suppressed",
      observed: "2026-01-01",
      signal: "Hold entry",
      profile: "Dental",
      source: "https://cove.invalid/",
    },
  });
  assert.throws(() =>
    run({
      kind: "stage",
      token: h.token,
      domains: h.rows.map((x) => x.domain),
      confirm: true,
    }),
  );
  assert.equal(run({ kind: "view" }).tray.length, 0);
  assert.deepEqual(
    run(search()).hits!.rows.map((x) => x.domain),
    ["pine.invalid"],
  );
});
test("sample is offline only, refresh omits results, capped at ten, no replay after expiry", (t) => {
  const { run, search, expire } = fixture(t, true);
  assert.throws(() => run({ ...search(), csv }));
  const h = run(search()).hits!;
  assert.equal(h.rows.length, 10);
  assert.equal(run({ kind: "view" }).hits, null);
  expire();
  assert.throws(() =>
    run({
      kind: "stage",
      token: h.token,
      domains: ["juniper-dental.example"],
      confirm: true,
    }),
  );
});
test("tray presentation and search agree on canonical holds, view revokes older approvals", (t) => {
  const { lab, run, search } = fixture(t);
  const cmd = search();
  run({ kind: "view" });
  assert.throws(() => run(cmd));
  const h = run(search()).hits!;
  const r = run({
    kind: "stage",
    token: h.token,
    domains: ["pine.invalid"],
    confirm: true,
  }).tray[0];
  lab.db
    .prepare("INSERT INTO prospects VALUES(?,?,?)")
    .run(
      "studio",
      "WWW.PINE.invalid.",
      JSON.stringify({ history: "suppressed" }),
    );
  assert.equal(run({ kind: "view" }).tray[0].existing, "suppressed");
  const stale = search();
  run({ kind: "remove", id: r.id, confirm: true });
  assert.throws(() => run(stale));
  assert.equal(run(search()).hits!.duplicates, 2);
});
