import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { DirectoryPilot } from "../../../plugins/pilots/directoryPilot.ts";
const rights = { totals: true, publish: true, contact: true };
const evidence = "https://claims.invalid/proof";
test("competing first-contact reservations and grants are isolated by office and niche", async () => {
  const db = new DatabaseSync(":memory:");
  const p = new DirectoryPilot(db, "local");
  const q = new DirectoryPilot(db, "local");
  for (const n of ["paint", "clean"]) {
    p.configure(n, rights);
    assert.throws(() => p.claim(n, "one", ""));
    p.claim(n, "one", evidence);
    assert.throws(() => p.reserve(n, "one"));
    assert.throws(() => p.verify(n, "one", evidence + "a"));
    p.verify(n, "one", evidence);
  }
  assert.equal(p.totals(["paint", "Paint", "clean"]), 2);
  assert.throws(() => new DirectoryPilot(db, "studio").totals(["paint"]));
  const pair = await Promise.all(
    [p, q].map(async (x) => x.reserve("paint", "One")),
  );
  assert.equal(pair.filter((x) => x.state === "Draft only").length, 1);
  q.suppress("paint", "one");
  assert.throws(() => p.record("paint", "one", pair[0].receipt!));
  const other = p.reserve("clean", "one");
  q.record("clean", "one", other.receipt!);
  assert.equal(p.reserve("clean", "one").state, "History only");
  q.configure("clean", { ...rights, totals: false });
  assert.throws(() => p.totals(["paint", "clean"]));
  db.close();
});
test("failed publication retains the previous revision, rejects stale and underperforming previews", () => {
  const db = new DatabaseSync(":memory:");
  const p = new DirectoryPilot(db, "local");
  p.configure("lab", rights);
  const a = p.claim("lab", "one", evidence);
  p.verify("lab", "one", evidence);
  const stage = (s: string, n: number, revision: string) =>
    p.preview("lab", "one", s, n, revision);
  const publish = (preview: string) =>
    p.decide("lab", "one", preview, true, "success");
  const b = stage("first", 94, a.revision);
  assert.equal(publish(b.preview!), "first");
  assert.throws(() => publish(b.preview!));
  const c = stage("second", 42, b.revision);
  assert.throws(() => publish(c.preview!));
  const d = stage("third", 97, c.revision);
  assert.throws(() => publish(c.preview!));
  assert.equal(p.decide("lab", "one", d.preview!, true, "failure"), "first");
  const e = stage("fourth", 97, d.revision);
  p.configure("lab", rights);
  assert.throws(() => publish(e.preview!));
  db.close();
});
