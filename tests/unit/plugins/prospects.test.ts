import { DatabaseSync } from "node:sqlite";
import { prospects } from "../../../plugins/prospects/prospects.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("research requires a grant, current evidence and a unique domain, with no sender", () => {
  const db = new DatabaseSync(":memory:");
  const add = {
    kind: "assess",
    candidate: {
      domain: "WWW.EXAMPLE.org",
      profile: "Independent shops",
      signal: "Second store",
      role: "Owner",
      observed: new Date().toISOString().slice(0, 10),
      source: "https://example.org/news",
      verified: true,
      matches: true,
      history: "clear",
    },
  };
  const run = (cmd: unknown) => prospects(db, "studio", cmd);
  assert.throws(() => run(add));
  run({ kind: "enable" });
  assert.equal(run(add).rows[0].state, "Ready for review");
  assert.throws(() =>
    run({ ...add, candidate: { ...add.candidate, domain: "example.org" } }),
  );
  assert.equal(
    run({ kind: "suppress", domain: "example.org" }).rows[0].state,
    "Hold · suppressed",
  );
  assert.equal(
    run({
      ...add,
      candidate: {
        ...add.candidate,
        domain: "old.example.org",
        observed: "2000-01-01",
      },
    }).rows[0].state,
    "Check signal date",
  );
  assert.equal(prospects(db, "cloud", { kind: "enable" }).rows.length, 0);
  assert.equal(run({ kind: "disable" }).rows.length, 0);
  assert.throws(() => run(add));
  db.close();
});
