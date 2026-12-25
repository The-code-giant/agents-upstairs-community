import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Hub } from "../../../plugins/pilots/hub.ts";
import type { Office } from "../../../src/contracts.ts";
function pilot(o: Office) {
  const r = new Runner(new Lab(":memory:"));
  const h = new Hub(r);
  r.team.apply(o, { kind: "policy", allowHiring: true });
  const assess = (args: object) =>
    h.handle(o, {
      kind: "assess",
      input: {
        event: "demo",
        identity: true,
        current: true,
        duplicate: false,
        suppressed: false,
        ...args,
      },
    });
  return { h, assess };
}
test("agency suppression and previous contact prevent discovery", () => {
  const { h, assess } = pilot("studio");
  assess({ suppressed: true });
  assess({ event: "two", duplicate: true });
  assert.ok(h.list("studio").every((t) => t.result === "Hold"));
});
test("historic accounts never trigger onboarding, duplicate signup has one receipt", () => {
  const { h, assess } = pilot("cloud");
  assess({ milestone: "historical" });
  assert.throws(() => assess({ milestone: "signup" }));
  for (let i = 0; i < 10; i++) assess({ milestone: "signup", event: "new" });
  assert.deepEqual(
    h.list("cloud").map((t) => t.result),
    ["Onboarding review", "Archive only · historical import"],
  );
});
test("niches scope repeated listings", () => {
  const { h, assess } = pilot("local");
  assess({ scope: "painting" });
  assess({ scope: "cleaning" });
  assert.equal(h.list("local").length, 2);
  assert.throws(() => assess({ scope: "Painting", suppressed: true }));
});
test("release requires prototype and independent digest-bound decisions", () => {
  const { h, assess } = pilot("apps");
  const release = { milestone: "release", artifact: "b".repeat(64) };
  assert.throws(() => assess(release));
  assess({
    milestone: "prototype",
    artifact: "https://example.invalid/preview",
  });
  assert.throws(() => assess(release));
  const p = h.list("apps")[0];
  h.handle("apps", {
    kind: "decide",
    hash: p.hash,
    event: p.key,
    accept: true,
  });
  assess(release);
  const first = h.list("apps")[0];
  assert.equal(first.state, "Review");
  assess({ ...release, artifact: "c".repeat(64) });
  const second = h.list("apps")[0];
  assert.throws(() =>
    h.handle("apps", {
      kind: "decide",
      hash: first.hash,
      event: second.key,
      accept: true,
    }),
  );
});
