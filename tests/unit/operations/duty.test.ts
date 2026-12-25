import test from "node:test";
import assert from "node:assert/strict";
import { Runner } from "../../../server/runtime/runner.ts";
import { Lab } from "../../../server/lab.ts";
import { cycle, monitor } from "../../../plugins/crm/duty.ts";
const a = {
  studio: {
    business: "one",
    name: "Example",
    key: "private",
    binding: "x",
    expires: Date.now() + 86400000,
  },
};
const ok = {
  status: "ok" as const,
  text: JSON.stringify({
    deliverable: "Check the current proposal stage.",
    nextStep: "Review scope",
    uncertainty: "No budget",
    lesson: "Check scope",
  }),
  tokens: 10,
};
test("monitor idles across restarts, pauses, rejects rebinding and queues real changes only", async () => {
  const lab = new Lab(":memory:");
  let calls = 0,
    total = 0;
  const read = async () => ({ total, counts: { Inquiry: total } });
  const run = () =>
    new Runner(lab, async (e, p) => {
      calls++;
      assert.equal(e, "codex");
      assert.doesNotMatch(p, /private|Example/);
      return ok;
    });
  await cycle(run(), a, read);
  assert.equal(calls, 0);
  total++;
  await cycle(run(), a, read);
  assert.equal(monitor(lab.db, "studio")?.state, "Awaiting review");
  await cycle(run(), a, read);
  assert.equal(calls, 1);
  lab.db.exec("UPDATE duty SET enabled=0");
  total++;
  await cycle(run(), a, read);
  assert.equal(calls, 1);
  lab.db.exec("UPDATE duty SET enabled=1");
  await cycle(run(), { studio: { ...a.studio, business: "two" } }, read);
  assert.equal(calls, 1);
  await cycle(run(), a, read);
  assert.equal(calls, 2);
});
test("quota holds, failed sync, and recovery do not duplicate calls", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(lab, async () =>
    ++calls === 1 ? { status: "quota", tokens: 10 } : ok,
  );
  const read = async () => ({ total: 2, counts: { Inquiry: 2 } });
  await cycle(r, a, read);
  await cycle(r, a, read);
  assert.equal(calls, 1);
  lab.db.exec("UPDATE holds SET until_ms=0");
  await cycle(r, a, async () => {
    throw Error("secret");
  });
  assert.equal(monitor(lab.db, "studio")?.state, "CRM unavailable");
  assert.equal(calls, 1);
  await cycle(r, a, read);
  assert.equal(calls, 2);
  assert.equal(r.list("studio").jobs.length, 1);
});
test("stage swaps generate local movement without triggering Codex or retaining lead IDs", async () => {
  const lab = new Lab(":memory:");
  let calls = 0,
    swap = false;
  const r = new Runner(lab, async () => {
    calls++;
    return ok;
  });
  const tick = () =>
    cycle(r, a, async (o, k, get, record) => {
      record?.("sensitive-1", swap ? "Inquiry" : "Discovery");
      record?.("sensitive-2", swap ? "Discovery" : "Inquiry");
      return { total: 2, counts: { Inquiry: 1, Discovery: 1 } };
    });
  await tick();
  assert.equal(monitor(lab.db, "studio")?.movement, undefined);
  swap = true;
  await tick();
  await tick();
  const m = monitor(lab.db, "studio")!;
  assert.equal(m.movement?.length, 1);
  assert.equal(m.movement?.[0].changes["Inquiry → Discovery"], 1);
  assert.equal(m.priorities?.length, 2);
  assert.equal(calls, 1);
  assert.doesNotMatch(
    JSON.stringify(lab.db.prepare("SELECT * FROM snapshots").all()),
    /sensitive/,
  );
});
test("workspace pause persists across worker restarts and newer totals replace budget holds", async () => {
  const lab = new Lab(":memory:");
  const r = new Runner(lab, async () => ok, 0);
  let n = 0;
  const run = () =>
    cycle(r, a, async () => ({ total: ++n, counts: { Inquiry: n } }));
  await run();
  lab.db.exec("UPDATE duty_control SET paused=1");
  await run();
  assert.equal(n, 1);
  lab.db.exec("UPDATE duty_control SET paused=0");
  await run();
  assert.deepEqual(
    r.list("studio").jobs.map((x) => x.state),
    ["Budget paused", "Superseded"],
  );
});
test("only authenticated owner can change live monitoring and credentials never enter the portfolio", async () => {
  const { serve } = await import("../../../server/http.ts");
  const lab = new Lab(":memory:");
  const s = serve(lab, "owner");
  await cycle(new Runner(lab, async () => ok), a, async () => ({
    total: 0,
    counts: {},
  }));
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  try {
    const addr = s.address();
    if (!addr || typeof addr === "string") throw Error();
    const origin = "http://127.0.0.1:" + addr.port;
    const set = (token: string, enabled: boolean) =>
      fetch(origin + "/api/studio/crew", {
        method: "POST",
        headers: {
          origin,
          authorization: "Bearer " + token,
          "content-type": "application/json",
        },
        body: JSON.stringify({ kind: "setMonitoring", enabled }),
      });
    assert.equal((await set("bad", false)).status, 401);
    assert.equal(monitor(lab.db, "studio")?.enabled, true);
    assert.equal((await set("owner", false)).status, 200);
    assert.equal(monitor(lab.db, "studio")?.enabled, false);
    const portfolio = await fetch(origin + "/api/portfolio", {
      headers: { authorization: "Bearer owner" },
    });
    assert.doesNotMatch(await portfolio.text(), /private|binding|businessId/);
    assert.equal((await set("owner", true)).status, 200);
    assert.equal(monitor(lab.db, "studio")?.enabled, true);
  } finally {
    s.close();
    lab.db.close();
  }
});
