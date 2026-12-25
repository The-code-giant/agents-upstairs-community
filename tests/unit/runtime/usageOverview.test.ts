import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { Routines } from "../../../server/operations/routines";
import { usageOverview } from "../../../server/runtime/usageOverview";
test("rolling usage separates unknown reserves, cache, practice, verification, and cross-boundary retries", (t) => {
  const lab = new Lab(":memory:", true);
  t.after(() => lab.db.close());
  const r = new Runner(lab);
  new Routines(r);
  const now = Date.parse("2026-11-01T08:00Z"),
    hr = 3600000;
  const add = (o: string, id: string, attempts: unknown[]) =>
    lab.db.prepare("INSERT INTO work VALUES(?,?,?,?)").run(
      id,
      o,
      id,
      JSON.stringify({
        employee: o + "-researcher",
        state: "Finished",
        goal: "do not return",
        output: "sensitive text",
        attempts,
      }),
    );
  const first = {
    at: now - 24 * hr,
    status: "timeout",
    engine: "codex",
    path: "codex-cli",
  };
  add("studio", "multi", [
    first,
    {
      ...first,
      at: first.at + 1,
      tokens: 80,
      usage: { input: 60, cachedInput: 39, output: 20 },
      requested: { model: "test-model" },
    },
    { ...first, at: first.at + hr, tokens: 10, path: "simulation" },
    { ...first, at: now - hr, tokens: 17, path: "ollama" },
    { ...first, at: now - 1, tokens: 20, verifiedByOwner: true },
    { ...first, at: now },
    { ...first, at: now + 1, tokens: 9999 },
  ]);
  add("cloud", "private", [first, { ...first, at: now, tokens: 901 }]);
  for (let i = 0; i < 52; i++)
    add("studio", "single" + i, [{ ...first, at: now, tokens: 0 }]);
  const a = usageOverview(r, "studio", 0, now),
    b = usageOverview(r, "studio", 1, now);
  assert.equal(a.count, 53);
  assert.equal(a.tasks.length, 50);
  assert.equal(b.tasks.length, 3);
  assert.deepEqual(a.bins, b.bins);
  assert.equal(a.older, 1);
  assert.equal(a.bins[0].provider, 80);
  assert.equal(a.bins[0].practice, 10);
  assert.equal(a.bins[22].local, 17);
  assert.equal(a.bins[23].verified, 20);
  assert.equal(a.bins[23].unknown, 1);
  assert.equal(a.bins[23].attempts, 54);
  const retry = b.tasks[2].attempts[0];
  assert.equal(retry.number, 2);
  assert.equal(retry.requested, "test-model");
  assert.equal(retry.cached, 39);
  assert.doesNotMatch(
    JSON.stringify([a, b]),
    /do not return|sensitive text|private|cloud-researcher/,
  );
  assert.equal(usageOverview(r, "studio", 0, now + 1).bins[0].provider, 0);
});

test("older interruptions use the current pool hold, isolate offices and retain incomplete evidence", (t) => {
  const lab = new Lab(":memory:", true);
  t.after(() => lab.db.close());
  const runner = new Runner(lab);
  new Routines(runner);
  const now = Date.now();
  const old = now - 28 * 3600000;
  const add = (id: string, o: string, state: string, attempts: unknown[]) =>
    lab.db
      .prepare("INSERT INTO work VALUES(?,?,?,?)")
      .run(
        id,
        o,
        id,
        JSON.stringify({
          id,
          office: o,
          employee: o + "-researcher",
          created: old,
          state,
          attempts,
        }),
      );
  add("hidden", "cloud", "Waiting for quota", []);
  add("stopped", "studio", "Stopped · check provider activity", [
    {
      at: old,
      status: "quota-partial",
      engine: "codex",
      quotaPool: "codex",
      resetAt: old + 60000,
      tokens: 20,
    },
  ]);
  add("waiting", "studio", "Waiting for quota", []);
  add("active", "studio", "Awaiting review", [
    {
      at: now,
      engine: "codex",
      path: "codex-cli",
      requested: { model: "one" },
      reportedModel: "two",
      status: "ok",
      tokens: 123,
    },
  ]);
  lab.db.prepare("INSERT INTO holds VALUES(?,?)").run("codex", now + 60000);
  const data = usageOverview(runner, "studio", 0, now);
  assert.equal(data.recovery.length, 2);
  assert.equal(data.codexUntil, now + 60000);
  assert(data.recovery.every((r) => r.until === data.codexUntil));
  assert.equal(
    data.recovery.find((r) => r.id === "stopped")?.status,
    "quota-partial",
  );
  assert.equal(data.tasks.length, 1);
  assert.equal(data.tasks[0].attempts[0].requested, "one");
  assert.equal(data.tasks[0].attempts[0].reported, "two");
  assert.doesNotMatch(JSON.stringify(data), /hidden/);
  const later = usageOverview(runner, "studio", 0, now + 60000);
  assert.equal(later.codexUntil, 0);
  assert.equal(later.recovery.length, 2);
});

test("rolling daily bins respect the open start, closed end and carry unknown reservations exactly once",t=>{
  const lab = new Lab(":memory:",true);
  t.after(()=>lab.db.close());
  const runner = new Runner(lab);
  new Routines(runner);
  const now = Date.parse("2026-11-02T03:00Z"), day=86400000;
  const attempts = [30,7,6,1,0].map((age,i)=>({
    at:now-day*age, path:"codex-cli",engine:"codex",status:"ok",
    ...(i>=2?{tokens:10,verifiedByOwner:i===3}:{})
  }));
  lab.db.prepare("INSERT INTO work VALUES(?,?,?,?)").run("r","studio","r",JSON.stringify({
    employee:"studio-researcher",state:"Finished",attempts
  }));
  for(const days of [7,30] as const){
    const view=usageOverview(runner,"studio",0,now,days);
    assert.equal(view.bins.length,days);
    assert.equal(view.bins[days-1].end,now);
    assert.equal(view.bins[days-1].provider,10);
    assert.equal(view.bins[days-2].verified,10);
    assert.equal(view.bins[days-7].provider,10);
    assert.equal(view.older,days===7?2:1);
    assert.equal(view.older+view.bins.reduce((n,b)=>n+b.unknown,0),2);
    assert.equal(view.tasks[0].attempts[0].number,days===7?3:2);
  }
});
