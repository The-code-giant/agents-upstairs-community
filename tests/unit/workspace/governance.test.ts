import { Runner } from "../../../server/runtime/runner.ts";
import { Hub } from "../../../plugins/pilots/hub.ts";
import { Lab } from "../../../server/lab.ts";
import { audit } from "../../../server/research/audit.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("expired and deferred approvals blocked, refreshed decision invalidates old hash, audit is redacted", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const r = new Runner(new Lab(":memory:")),
    h = new Hub(r);
  audit(r.db);
  r.team.apply("studio", { kind: "policy", allowHiring: true });
  const event = "private-contact";
  h.handle("studio", {
    kind: "assess",
    input: {
      identity: true,
      current: true,
      event,
      suppressed: false,
      duplicate: false,
    },
  });
  const first = h.list("studio")[0];
  const decision = { kind: "decide", accept: true, event, hash: first.hash };
  h.handle("studio", { kind: "defer", event, hash: first.hash });
  assert.throws(() => h.handle("studio", decision));
  t.mock.timers.tick(86400001);
  const next = h.list("studio")[0];
  assert.throws(() => h.handle("studio", decision));
  t.mock.timers.tick(7 * 86400000);
  assert.throws(() => h.handle("studio", { ...decision, hash: next.hash }));
  assert.throws(() => r.db.exec("DELETE FROM journal"));
  assert.doesNotMatch(
    JSON.stringify(r.db.prepare("SELECT * FROM journal").all()),
    /private-contact/,
  );
});
