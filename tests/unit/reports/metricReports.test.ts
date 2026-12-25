import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Routines } from "../../../server/operations/routines.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { publish } from "../../../sdk/workflows/event.ts";
import { upcoming } from "../../../server/operations/calendar.ts";
import { serve } from "../../../server/http.ts";
import { once } from "node:events";
const rule = { zone: "UTC", days: [0, 1, 2, 3, 4, 5, 6], time: "09:00" };
const input = { period: 202603, revision: 1, previous: 1000, current: 1120 };
const person = "studio-researcher";
const keys = () => generateKeyPairSync("ed25519");
const pem = (pair: ReturnType<typeof keys>) =>
  pair.publicKey.export({ type: "spki", format: "pem" }).toString();
function setup(t: TestContext) {
  const lab = new Lab(":memory:");
  const runner = new Runner(lab, async () => {
    assert.fail("Unexpected AI call");
  });
  const service = new OfficeService(new Conversations(runner));
  const reports = service.routines;
  const pair = keys();
  const now = Date.now();
  const state = () => reports.list("studio")[person];
  const act = (op: string, extra: object = {}, at = now) =>
    reports.act(
      "studio",
      {
        kind: "routine",
        op,
        person,
        revision: state()?.revision ?? 0,
        ...extra,
      },
      at,
    );
  const draft = (
    trigger = "arrival",
    publicKey: string | undefined = pem(pair),
  ) =>
    act("draft", {
      rule,
      policy: "merge",
      source: { metric: "Visits", trigger, publicKey },
    });
  const enable = () =>
    act("enable", {
      preview: upcoming(rule, now),
      installation: state().source?.installation,
    });
  const event = (
    id = "test",
    values = [202603, 1, 1000, 1120],
    key = pair,
    office = "studio",
  ) =>
    publish(
      {
        office,
        installation: state().source!.installation,
        topic: "report.arrived",
        id,
        values,
        at: Date.now(),
      },
      key.privateKey,
    );
  t.after(() => lab.db.close());
  return { lab, runner, reports, pair, now, state, act, draft, enable, event };
}
test("arrival and due timer yield one draft even across retries and restarts", (t) => {
  const { lab, runner, reports, now, state, act, draft, enable, event } =
    setup(t);
  draft();
  assert.throws(() => reports.signed(event()));
  assert.throws(() => act("enable", { preview: upcoming(rule, now) }));
  enable();
  const first = event();
  assert.equal(reports.signed(first), "Recorded");
  const restart = new Routines(runner);
  assert.equal(restart.signed(first), "Duplicate");
  assert.equal(restart.signed(event("new-id")), "Duplicate");
  assert.throws(() => restart.signed(event("new-id", [202603, 2, 1000, 1500])));
  assert.throws(() => restart.signed(event("other", [202603, 1, 1000, 1500])));
  act("submit", { input, installation: state().source!.installation });
  assert.equal(restart.tick(state().due), 1);
  assert.equal(state().history.length, 2);
  assert.equal(state().history.filter((r) => !r.reviewed).length, 1);
  assert.match(state().history[1].report, /Up 120 \(12%\)/);
  assert.match(state().history[0].report, /Skipped · No new report/);
  assert.equal(restart.tick(state().due), 1);
  assert.equal(lab.db.prepare("SELECT count(*) n FROM work").get()?.n, 0);
});
test("timer before arrival does not strand a revision, and rate and hold guards apply", (t) => {
  const { runner, reports, state, draft, enable, event } = setup(t);
  draft();
  enable();
  reports.tick(state().due);
  assert.equal(reports.signed(event()), "Recorded");
  runner.holds.change("studio", true, 0);
  assert.throws(() => reports.signed(event("blocked", [202603, 2, 1, 8])));
  assert.equal(state().history.filter((r) => !r.reviewed).length, 1);
});
test("five edits, two months and three missed checks combine once, with no invented percent", (t) => {
  const { reports, state, act, draft, enable, event } = setup(t);
  draft("scheduled");
  enable();
  for (let i = 1; i <= 5; i++)
    reports.signed(event("ed" + i, [202603, i, 0, 10 + i]));
  act("submit", {
    installation: state().source!.installation,
    input: { ...input, period: 202604 },
  });
  assert.equal(state().pendingMonths, 2);
  assert.equal(state().history.length, 0);
  const due = state().due;
  assert.equal(reports.tick(due + 48 * 3600000), 1);
  const row = state().history[0];
  assert.match(row.report, /Combined 3/);
  assert.match(row.report, /Revision 5/);
  assert.doesNotMatch(row.report, /Revision [234]/);
  assert.match(row.report, /zero baseline/);
  assert.match(row.report, /2026-04/);
  assert.equal(state().pendingMonths, 0);
  assert.equal(reports.tick(due + 48 * 3600000), 0);
});
test("new keys reject old signed messages and preserve revision watermarks after a pause", (t) => {
  const { reports, state, pair, act, draft, enable, event } = setup(t);
  draft();
  enable();
  const original = event();
  reports.signed(original);
  act("pause");
  assert.throws(() => reports.signed(original));
  const next = keys();
  draft("arrival", pem(next));
  enable();
  assert.throws(() => reports.signed(original));
  assert.throws(() => reports.signed(event("clone", undefined, pair)));
  assert.equal(reports.signed(event("resigned", undefined, next)), "Duplicate");
  assert.throws(() =>
    reports.signed(event("changed", [202603, 1, 1, 4], next)),
  );
  assert.throws(() =>
    reports.signed(event("foreign", undefined, next, "cloud")),
  );
  assert.equal(state().history.length, 1);
});
test("an interrupted outcome rolls back the report, revision and delivery identity", (t) => {
  const { lab, reports, state, draft, enable, event } = setup(t);
  draft();
  enable();
  const first = event();
  lab.db.exec(
    "CREATE TRIGGER stop_record BEFORE INSERT ON report_snapshots BEGIN SELECT RAISE(ABORT,'fixture'); END",
  );
  assert.throws(() => reports.signed(first), /fixture/);
  assert.equal(state().history.length, 0);
  lab.db.exec("DROP TRIGGER stop_record");
  assert.equal(reports.signed(first), "Recorded");
});
test("owner-only metric rejects signed ingress, invalid data and private keys", (t) => {
  const { pair, reports, state, act, draft, enable, event } = setup(t);
  assert.throws(() =>
    draft(
      "arrival",
      pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    ),
  );
  act("draft", { rule, source: { metric: "Visits", trigger: "arrival" } });
  enable();
  assert.throws(() => reports.signed(event()));
  const installation = state().source!.installation;
  assert.throws(() =>
    act("submit", { installation, input: { ...input, period: 202613 } }),
  );
  assert.throws(() => act("submit", { installation: randomUUID(), input }));
  act("submit", { installation, input });
  assert.equal(state().history.length, 1);
});
test("loopback signed report endpoint does not grant access to other desk actions", async (t) => {
  const { lab, state, draft, enable, event } = setup(t);
  draft();
  enable();
  const server = serve(lab, "fixture", "dist");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const post = (body: unknown, path = "/api/report-events") =>
      fetch("http://127.0.0.1:" + addr.port + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const first = event();
    assert.equal((await post({ ...first, signature: "invalid" })).status, 403);
    assert.equal((await post(first, "/api/studio/desk")).ok, false);
    assert.equal((await post(first)).status, 202);
    assert.equal(await (await post(first)).text(), "Duplicate");
    assert.equal(state().history.length, 1);
  } finally {
    await server.drain();
  }
});
test("pending reports survive a time edit and wait for explicit reactivation", (t) => {
  const { reports, state, act, draft, enable, event, now } = setup(t);
  draft("scheduled");
  enable();
  reports.signed(event());
  act("pause");
  const revised = { ...rule, time: "12:15" };
  act("draft", {
    source: { metric: "Visits", trigger: "arrival" },
    rule: revised,
  });
  assert.equal(state().pendingMonths, 1);
  assert.equal(state().history.length, 0);
  act("enable", {
    preview: upcoming(revised, now),
    installation: state().source!.installation,
  });
  assert.equal(state().pendingMonths, 0);
  assert.equal(state().history.filter((r) => !r.reviewed).length, 1);
  act("pause");
  act("enable", {
    preview: upcoming(revised, now),
    installation: state().source!.installation,
  });
  assert.equal(state().history.length, 1);
});
test("admission is bounded and invalid revisions leave no draft", (t) => {
  const { reports, state, draft, enable, event, lab } = setup(t);
  draft("scheduled");
  enable();
  for (let i = 1; i <= 60; i++)
    reports.signed(event("batch" + i, [202604, i, 0, i]));
  assert.throws(
    () => reports.signed(event("late", [202604, 61, 0, 61])),
    /hour/,
  );
  assert.throws(
    () => reports.signed(event("stale", [202604, 59, 0, 59])),
    /higher/,
  );
  assert.equal(
    lab.db.prepare("SELECT count(*) n FROM metric_deliveries").get()?.n,
    60,
  );
  assert.equal(state().history.length, 0);
  reports.tick(state().due);
  assert.match(state().history[0].report, /Revision 60/);
});
test("outside hours edits wait through a pause then coalesce before the next due date", (t) => {
  const { state, runner, reports, act } = setup(t);
  const start = Date.parse("2026-12-15T12:00Z");
  const hours = { start: "21:00", end: "06:00" };
  const night = { ...rule, time: "02:00" };
  const params = {
    rule: night,
    hours,
    source: { metric: "Visits", trigger: "arrival" },
  };
  assert.throws(() =>
    act("draft", { ...params, rule: { ...night, time: "06:00" } }, start),
  );
  act("draft", params, start);
  const installation = state().source!.installation;
  act("enable", { installation, preview: upcoming(night, start) }, start);
  for (let revision = 1; revision <= 5; revision++)
    act(
      "submit",
      { installation, input: { ...input, revision } },
      start + revision,
    );
  assert.equal(state().pendingMonths, 1);
  const opening = start + 9 * 3600000;
  assert.equal(reports.tick(opening - 1), 0);
  runner.holds.change("studio", true, 0);
  assert.equal(reports.tick(opening), 0);
  runner.holds.change("studio", false, 1);
  assert.equal(new Routines(runner).tick(opening + 2000), 1);
  assert.equal(state().history.length, 1);
  assert.match(state().history[0].report, /Revision 5/);
  assert.deepEqual(state().history[0].snapshot?.hours, hours);
  assert.equal(reports.tick(opening + 60000), 0);
  assert.equal(reports.tick(state().due), 1);
  assert.equal(state().history.filter((x) => !x.reviewed).length, 1);
  assert.equal(state().pendingMonths, 0);
});
test("a due check consumes arrivals exactly once at shift start, late shifts escalate", (t) => {
  const { state, reports, act } = setup(t);
  const start = Date.parse("2026-12-15T08:00Z");
  const hours = { start: "09:00", end: "17:00" };
  act(
    "draft",
    { rule, hours, source: { metric: "Visits", trigger: "arrival" } },
    start,
  );
  const installation = state().source!.installation;
  act("enable", { installation, preview: upcoming(rule, start) }, start);
  act("submit", { installation, input }, start + 2000);
  const due = state().due;
  assert.equal(reports.tick(due), 1);
  assert.equal(reports.tick(due), 0);
  assert.equal(state().history.length, 1);
  assert.equal(state().history[0].slot, due);
  const next = state().due;
  assert.equal(reports.tick(next + 9 * 3600000), 0);
  assert.equal(reports.tick(next + 34 * 3600000), 1);
  assert.equal(state().status, "Review overdue");
  assert.equal(state().history.filter((x) => !x.reviewed).length, 1);
});
