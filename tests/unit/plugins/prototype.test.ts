import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { prototype } from "../../../plugins/pilots/prototype.ts";
const idea = {
  kind: "idea",
  rate: "90",
  decision: "Build",
  signal: "Client request",
  contrary: "Low demand",
};
const proof = {
  build: "a".repeat(64),
  desktop: "Sample PC",
  phone: "Sample phone",
  target: "Internal",
  notes: "Rate estimator",
};
function fixture() {
  const db = new DatabaseSync(":memory:");
  const read = () => prototype(db, "studio", { kind: "read" });
  const apply = (change: object) =>
    prototype(db, "studio", { revision: read().revision, ...change });
  return { db, read, apply };
}
test("only build with distinct evidence and valid price opens a prototype", () => {
  const { db, apply } = fixture();
  for (const rate of ["0", "501", "-1", "NaN"])
    assert.throws(() => apply({ ...idea, rate }));
  assert.throws(() => apply({ ...idea, contrary: "Client Request" }));
  for (const decision of ["Validate", "Pass"])
    assert.equal(apply({ ...idea, decision }).prototype, undefined);
  assert.ok(apply(idea).prototype);
  assert.equal(prototype(db, "cloud", { kind: "read" }).idea, undefined);
  db.close();
});
test("scope and staged evidence require independent one-use decisions", () => {
  const { db, apply } = fixture();
  const v = apply(idea);
  const stage = { kind: "evidence", scope: v.prototype, proof };
  assert.throws(() => apply(stage));
  const accept = { kind: "prototype", digest: v.prototype };
  apply(accept);
  assert.throws(() => apply(accept));
  assert.throws(() =>
    apply({ ...stage, proof: { ...proof, phone: proof.desktop } }),
  );
  assert.throws(() => apply({ ...stage, revision: v.revision }));
  const release = { kind: "release", digest: apply(stage).candidate };
  assert.ok(apply(release).approved);
  assert.throws(() => apply(release));
  for (const change of [
    { target: "Public" },
    { build: "b".repeat(64) },
    { notes: "New notes" },
    { phone: "Phone v2" },
  ]) {
    const before = apply(stage);
    apply({ ...release, digest: before.candidate });
    assert.equal(
      apply({ ...stage, proof: { ...proof, ...change } }).approved,
      undefined,
    );
    assert.throws(() => apply({ ...release, digest: before.candidate }));
  }
  const next = apply({ ...idea, rate: "150" });
  assert.equal(next.implementation, undefined);
  assert.equal(next.candidate, undefined);
  assert.throws(() => apply(accept));
  assert.throws(() => apply(stage));
  db.close();
});
