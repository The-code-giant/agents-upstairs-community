import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { Director } from "../../../server/operations/director";
import { isQuiet } from "../../../server/operations/workflowHours";
import { cycle } from "../../../plugins/crm/duty";
import { publish } from "../../../sdk/workflows/event";
import { pack, inspect, scaffold } from "../../../sdk/workflows/workflow";
import { accept } from "../../../server/operations/events";
const rule = {
  zone: "America/New_York",
  enabled: true,
  revision: 0,
  start: "22:00",
  end: "03:00",
};
function nowRule(revision = 0, enabled = true) {
  const t = Date.now(),
    clock = (offset: number) =>
      new Date(t + offset * 3600000).toISOString().slice(11, 16);
  return { zone: "UTC", enabled, revision, start: clock(-3), end: clock(3) };
}
test("overnight clock includes both autumn hours, respects skipped spring hour and exact boundaries", () => {
  const check = (s: string) => isQuiet(rule, Date.parse("2026-" + s + "Z"));
  assert(!check("11-01T01:59"));
  assert(check("11-01T02:00"));
  assert(check("11-01T05:30"));
  assert(check("11-01T06:30"));
  assert(!check("11-01T08:00"));
  assert(check("03-08T06:59"));
  assert(!check("03-08T07:00"));
});
test("schedule is office scoped and stale edits or unknown zones cannot lift a hold", (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const r = new Runner(lab);
  r.hours.save("studio", nowRule());
  assert.throws(() => r.hours.save("studio", nowRule(0, false)), /changed/);
  assert.throws(
    () =>
      r.hours.save("studio", { ...nowRule(1, false), zone: "Unknown/Town" }),
    /zone/,
  );
  assert.throws(
    () => r.hours.save("studio", { ...rule, end: rule.start }),
    /different/,
  );
  assert(new Runner(lab).hours.read("studio").quiet);
  assert(!r.hours.read("cloud").quiet);
  assert.equal(
    lab.db
      .prepare(
        "SELECT count(*) n FROM journal WHERE action LIKE 'Automatic workflow%'",
      )
      .get()?.n,
    1,
  );
});
test("pipeline reads and inference stay idle during quiet hours", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let reads = 0,
    calls = 0;
  const r = new Runner(lab, async () => {
    calls++;
    return { status: "timeout" };
  });
  r.hours.save("studio", nowRule());
  await cycle(
    r,
    {
      studio: {
        name: "Example",
        key: "fixture",
        business: "example",
        binding: "x",
        expires: Date.now() + 100000,
      },
    },
    async () => {
      reads++;
      return { total: 1, counts: { Inquiry: 1 } };
    },
  );
  assert.equal(reads, 0);
  assert.equal(calls, 0);
});
test("duplicate signed events wait across restarts and quota retries, revocation wins", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let calls = 0;
  const r = new Runner(lab, async () => {
    calls++;
    return calls === 1
      ? { status: "quota", tokens: 0 }
      : {
          status: "ok",
          text: JSON.stringify({
            deliverable:
              "Evidence · observed figures. Options · reduce overhead.",
            nextStep: "Check totals",
            uncertainty: "Unknown",
            lesson: "Check twice",
          }),
          tokens: 20,
        };
  });
  const d = new Director(r),
    pub = generateKeyPairSync("ed25519"),
    src = generateKeyPairSync("ed25519");
  const bundle = pack(
    {
      ...scaffold("research"),
      trigger: "event",
      event: { topic: "stock.low", fields: ["remaining"] },
    },
    pub.privateKey,
  );
  const g = d.install(
    "studio",
    bundle,
    inspect(bundle).publisherKey,
    ["studio-researcher"],
    String(src.publicKey.export({ type: "spki", format: "pem" })),
  );
  const deliver = (id: string) =>
    accept(
      d,
      publish(
        {
          office: "studio",
          topic: "stock.low",
          installation: g.generation,
          id,
          at: Date.now(),
          values: [10],
        },
        src.privateKey,
      ),
    );
  r.hours.save("studio", nowRule());
  assert.equal(deliver("one"), "Queued");
  assert.equal(deliver("one"), "Duplicate");
  await new Director(r).drain("studio");
  assert.equal(calls, 0);
  assert.equal(r.list("studio").used, 0);
  r.hours.save("studio", nowRule(1, false));
  // Window closes after the Director check but before the transactional reservation.
  const original = r.hours.read.bind(r.hours);
  let checks = 0;
  r.hours.read = (o) => ({ ...original(o), quiet: ++checks > 1 });
  await d.drain("studio");
  assert.equal(r.list("studio").used, 0);
  assert.equal(calls, 0);
  assert.equal(d.list("studio").missions[0].state, "Queued");
  r.hours.read = original;
  await d.drain("studio");
  assert.equal(calls, 1);
  r.db.exec("DELETE FROM holds");
  r.hours.save("studio", nowRule(2));
  await d.drain("studio");
  assert.equal(calls, 1);
  r.hours.save("studio", nowRule(3, false));
  await d.drain("studio");
  assert.equal(calls, 2);
  assert.equal(d.list("studio").missions[0].state, "Ready for owner");
  r.hours.save("studio", nowRule(4));
  deliver("two");
  d.remove("studio", g.generation);
  r.hours.save("studio", nowRule(5, false));
  await d.drain("studio");
  assert.equal(calls, 2);
  assert.equal(d.list("studio").missions[0].state, "Revoked");
});
