import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { practice } from "../../../plugins/sales/agency.ts";
import { prospects } from "../../../plugins/prospects/prospects.ts";
test("practice isolates synthetic candidates, rejects stale decisions and tracks unknown estimates", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const start = { kind: "practice", action: "start" };
    const run = (cmd: object) => practice(db, "studio", cmd);
    prospects(db, "studio", { kind: "enable" });
    prospects(db, "cloud", { kind: "enable" });
    let data = run(start);
    assert.equal(data.rows.length, 10);
    assert.equal(
      data.rows.filter((r) => r.options.includes("Inquiry")).length,
      2,
    );
    assert.equal(prospects(db, "studio", { kind: "read" }).rows.length, 0);
    assert.equal(
      practice(db, "cloud", { kind: "practice", action: "open" }).rows.length,
      0,
    );
    const first = data.rows[0].evidence;
    const initial = data.revision;
    const move = (i: number, next: string, fields: object = {}) => {
      data = run({
        kind: "practice",
        action: "move",
        revision: data.revision,
        domain: data.rows[i].evidence.domain,
        next,
        ...fields,
      });
    };
    for (let i = 2; i < 10; i++) assert.throws(() => move(i, "Inquiry"));
    move(0, "Inquiry");
    assert.throws(() => move(0, "Discovery", { revision: initial }));
    assert.throws(() => move(0, "Delivery"));
    move(0, "Discovery");
    move(0, "Proposal");
    assert.equal(data.value, null);
    assert.equal(data.unknown, 1);
    move(1, "Inquiry");
    move(1, "Discovery");
    move(1, "Proposal", { estimate: 4000 });
    assert.equal(data.meetings, 2);
    assert.equal(data.value, 4000);
    assert.equal(data.shortlisted, 2);
    move(1, "Lost");
    assert.equal(data.value, null);
    move(0, "Contract");
    move(0, "Won");
    move(0, "Delivery");
    assert.deepEqual(run(start).rows[0].evidence, first);
    prospects(db, "studio", { kind: "disable" });
    assert.throws(() => move(2, "Pass"));
  } finally {
    db.close();
  }
});
