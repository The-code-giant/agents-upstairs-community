import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("company pause and portfolio reserve apply across runner instances", async () => {
  const db = new Lab(":memory:");
  const owner = new Runner(db);
  let calls = 0;
  const worker = new Runner(db, async () => {
    calls++;
    return { status: "ok", text: "Example result", tokens: 24000 };
  });
  const run = (o: "studio" | "cloud" | "local", resume = false) =>
    worker.run(
      o,
      { event: "test", employee: o + "-researcher", chain: ["codex"] },
      resume,
    );
  owner.limits("studio", 0, 24000);
  assert.equal((await run("studio")).state, "Budget paused");
  assert.equal(calls, 0);
  await Promise.all([run("cloud"), run("local")]);
  assert.equal(calls, 1);
  owner.limits("studio", 1, 0);
  await run("studio", true);
  assert.equal(calls, 2);
  assert.equal(worker.list("studio").capacity.used, 1);
  assert.throws(() => owner.limits("studio", 99, 0));
});
test("retained usage explains zero slots even in a fresh office", () => {
  const r = new Runner(new Lab(":memory:"));
  const now = Date.now();
  r.db.prepare("INSERT INTO prior_usage VALUES(?,46288)").run(now);
  const a = r.admission("studio");
  assert.equal(a.slots, 0);
  assert.match(a.reason, /1,712/);
  assert.equal(a.nextCheck, now + 86400000);
  r.limits("studio", 0, 0);
  assert.equal(r.admission("studio").nextCheck, 0);
});
test("shared token budget changes only on explicit owner limits and persists across runners", () => {
  const lab = new Lab(":memory:");
  const r = new Runner(lab);
  assert.equal(r.tokenCap, 48000);
  r.limits("studio", 3, 0, 72000);
  assert.equal(new Runner(lab).admission("studio").slots, 3);
  assert.throws(() => r.limits("studio", 3, 0, 999999));
});

test("per-office limit switch persists across runners, retains usage and never overrides cooldown or pause", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const get = () =>
    new Runner(
      lab,
      async () => {
        calls++;
        return { status: "ok", tokens: 600, text: "Prepared" };
      },
      1,
      24000,
    );
  const r = get();
  r.db.prepare("INSERT INTO prior_usage VALUES(?,23000)").run(Date.now());
  assert.ok(r.admission("studio").reason);
  assert.throws(() => r.setEnforcement("studio", false, 0));
  r.setEnforcement("studio", false, 0, true);
  const peer = get();
  assert.equal(peer.admission("studio").reason, "");
  assert.equal(peer.admission("studio").nextCheck, 0);
  assert.ok(peer.admission("studio").slots > 0);
  assert.equal(peer.admission("cloud").slots, 0);
  assert.throws(() => peer.setEnforcement("studio", true, 0));
  const req = {
    employee: "studio-researcher",
    chain: ["codex" as const],
    event: "on-hold",
  };
  const now = Date.now();
  r.db.prepare("INSERT INTO holds VALUES('codex',?)").run(now + 30000);
  assert.equal(peer.admission("studio").slots, 0);
  assert.equal((await peer.run("studio", req)).state, "Waiting for quota");
  assert.equal(calls, 0);
  r.db.exec("DELETE FROM holds");
  r.limits("studio", 0, 0);
  assert.match(peer.admission("studio").reason, /paused/);
  assert.equal((await peer.run("studio", req, true)).state, "Budget paused");
  assert.equal(calls, 0);
  r.limits("studio", 1, 0);
  assert.equal((await peer.run("studio", req, true)).state, "Awaiting review");
  assert.equal(calls, 1);
  r.setEnforcement("studio", true, 1);
  assert.equal(peer.admission("studio").slots, 0);
  assert.equal(peer.usage().reported, 23600);
  assert.equal(peer.usage().used, 2);
  assert.equal(peer.tokenCap, 24000);
  assert.equal(peer.capacity("studio").limit, 1);
  assert.equal(
    peer.db
      .prepare(
        "SELECT count(*) n FROM journal WHERE action LIKE 'Local limits %'",
      )
      .get()?.n,
    2,
  );
});

test("forecast waits for enough confirmed tokens, including the overage and provider hold", () => {
  const r = new Runner(new Lab(":memory:"));
  const now = Date.now();
  for (const [age, tokens] of [
    [5000, 100],
    [4000, 26000],
    [3000, 25000],
  ])
    r.db.prepare("INSERT INTO prior_usage VALUES(?,?)").run(now - age, tokens);
  const expiry = now - 3000 + 86400000;
  assert.equal(r.admission("studio").nextCheck, expiry);
  r.db.prepare("INSERT INTO holds VALUES('codex',?)").run(expiry + 5000);
  assert.equal(r.admission("studio").nextCheck, expiry + 5000);
});

test("lowering the office cap waits for the last required slot, even with ample tokens", async () => {
  const r = new Runner(new Lab(":memory:"), async () => ({
    status: "error",
    tokens: 10,
  }));
  for (const event of ["first", "second"])
    await r.run("studio", {
      event,
      employee: "studio-researcher",
      chain: ["codex"],
    });
  const now = Date.now();
  r.db.prepare("UPDATE reservations SET at_ms=?+slot*1000").run(now - 5000);
  r.limits("studio", 1, 0);
  assert.equal(r.admission("studio").nextCheck, now - 3000 + 86400000);
  assert.equal(r.admission("cloud").nextCheck, 0);
});

test("unknown usage blocks forecasts until verified even after a full day", async () => {
  const r = new Runner(
    new Lab(":memory:"),
    async () => ({ status: "timeout" }),
    3,
    24000,
  );
  await r.run("studio", {
    event: "pending",
    employee: "studio-researcher",
    chain: ["codex"],
  });
  const old = Date.now() - 90000000;
  r.db
    .prepare("UPDATE work SET body=json_set(body,'$.attempts[0].at',?)")
    .run(old);
  r.db.prepare("UPDATE reservations SET at_ms=?").run(old);
  assert.equal(r.admission("studio").nextCheck, 0);
  assert.equal(r.admission("studio").slots, 0);
});
