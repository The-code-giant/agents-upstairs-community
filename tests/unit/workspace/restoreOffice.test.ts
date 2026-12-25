import test from "node:test";
import assert from "node:assert/strict";
import { RestoreOffice } from "../../../server/workspace/restoreOffice.ts";
import { sourceFiles, destination } from "../../fixtures/restoreFixture.ts";
test("fresh recovery binds review, rolls back failure and keeps archives inert", async () => {
  const files = await sourceFiles(),
    { lab, r, close } = await destination();
  try {
    const restore = new RestoreOffice(r),
      now = Date.now(),
      db = lab.db;
    const empty = () =>
      assert.equal(db.prepare("select 1 from companies").get(), undefined);
    assert.throws(() =>
      restore.act({ ...files, fingerprint: "0".repeat(64) }, "a", now),
    );
    const plan = restore.act(files, "a", now);
    assert("name" in plan);
    assert(!JSON.stringify(plan).includes("private kept"));
    empty();
    const input = { ...files, approval: { id: plan.id, reconciled: true } };
    assert.throws(() => restore.act(input, "b", now));
    assert.throws(() => restore.act(input, "a", now + 600000));
    assert.throws(() =>
      restore.act(
        { ...input, approval: { id: plan.id, reconciled: false } },
        "a",
        now,
      ),
    );
    empty();
    db.exec(
      "CREATE TEMP TRIGGER fail BEFORE INSERT ON recovered_history BEGIN SELECT RAISE(ABORT,'Injected'); END",
    );
    assert.throws(() => restore.act(input, "a", now), /Injected/);
    empty();
    db.exec("DROP TRIGGER fail");
    const again = restore.act(files, "a", now);
    assert("name" in again);
    const result = restore.act(
      { ...input, approval: { id: again.id, reconciled: true } },
      "a",
      now,
    );
    assert("office" in result && result.office);
    const o = result.office;
    assert(r.holds.state(o).held);
    assert.throws(() => restore.act(files, "a"));
    assert.equal(db.prepare("select 1 from knowledge").get(), undefined);
    const reopened = new RestoreOffice(r);
    assert(reopened.status(o));
    const page = {
      op: "readRecovered",
      key: files.key,
      section: "notes",
      offset: 0,
    };
    assert.throws(() => reopened.read(o, { ...page, key: "a".repeat(44) }));
    assert.throws(() => reopened.read("studio", page));
    assert.throws(() => reopened.read(o, { ...page, section: "__proto__" }));
    const first = reopened.read(o, page),
      second = reopened.read(o, { ...page, offset: 5 });
    assert.equal(first.rows.length, 5);
    assert.equal(second.rows.length, 1);
    assert.doesNotMatch(JSON.stringify([first, second]), /withdrawn/);
    assert(
      !Buffer.from(
        db.prepare("select data from recovered_history").get()!
          .data as Uint8Array,
      ).includes("private kept"),
    );
  } finally {
    await close();
  }
});
