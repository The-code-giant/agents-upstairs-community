import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { researchSetup, interruptedWrite } from "../../browser/research/researchRecovery.ts";
test("concurrent confirmations cannot duplicate reads and decline releases the pending claim", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const f = await researchSetup(lab);
  let release!: (accept: boolean) => void;
  const approval = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  const first = f.call(() => approval);
  await assert.rejects(f.call(), /in progress/);
  release(false);
  await assert.rejects(first, /Canceled/);
  assert.deepEqual(f.counts, { runs: 0, reads: 0 });
  await f.call();
  await f.call();
  await assert.rejects(
    f.call(undefined, f.history().at(-1)!.id),
    /approved public page/,
  );
  assert.deepEqual(f.counts, { runs: 1, reads: 1 });
});
test("hold followed by resume while awaiting approval prevents a stale read", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const f = await researchSetup(lab);
  await assert.rejects(
    f.call(async () => {
      f.c.r.holds.change("studio", true, 0);
      f.c.r.holds.change("studio", false, 1);
      return true;
    }),
    /permissions changed/,
  );
  assert.deepEqual(f.counts, { runs: 0, reads: 0 });
});
test("revoked URL prevents inference after fetch", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let revoke = () => {};
  const f = await researchSetup(lab, undefined, async () => revoke());
  revoke = () => {
    f.pages.choices = () => ({ sample: false, urls: [] });
  };
  await assert.rejects(f.call());
  assert.deepEqual(f.counts, { runs: 0, reads: 1 });
});
test("a hold discards late manager output even with reconciliation during inference", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let hold = () => {};
  const f = await researchSetup(lab, async () => hold());
  hold = () => {
    f.desk.reconcile();
    assert.equal(f.history().at(-1)?.state, "Thinking");
    f.c.r.holds.change("studio", true, 0);
  };
  await f.call();
  f.desk.reconcile();
  const last = f.history().at(-1)!;
  assert.equal(last.state, "Canceled");
  assert.equal(last.reply, null);
  assert.deepEqual(last.research?.evidence, []);
});
test("incomplete source transaction cannot surface raw provider output or automatically rerun", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const f = await interruptedWrite(lab);
  f.desk.reconcile();
  await f.call();
  const last = f.history().at(-1)!;
  assert.equal(last.state, "Interrupted");
  assert.equal(last.reply, null);
  assert.deepEqual(last.research?.evidence, []);
  assert.deepEqual(f.counts, { runs: 1, reads: 1 });
});
