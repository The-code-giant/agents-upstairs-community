import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { cycle } from "../../../plugins/crm/duty.ts";
test("24 simulated hours of quiet CRM checks and 100 repeated deliveries never consume inference", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const lab = new Lab(":memory:");
  let calls = 0;
  const worker = new Runner(lab, async () => {
    calls++;
    return { status: "ok", text: "One clear question.", tokens: 10 };
  });
  const account = {
    studio: {
      business: "fixture",
      name: "A",
      key: "x",
      binding: "test",
      expires: Date.now() + 2 * 86400000,
    },
  };
  const tick = () =>
    cycle(worker, account, async () => ({ total: 0, counts: {} }));
  for (let i = 0; i < 96; i++) {
    await tick();
    t.mock.timers.tick(900000);
  }
  assert.equal(calls, 0);
  await Promise.all(
    Array.from({ length: 100 }, () =>
      worker.run("studio", {
        employee: "studio-researcher",
        chain: ["codex"],
        event: "replayed",
      }),
    ),
  );
  assert.equal(calls, 1);
  assert.equal(worker.list("studio").jobs.length, 1);
  assert.equal(worker.list("studio").reported, 10);
  lab.db.close();
});
