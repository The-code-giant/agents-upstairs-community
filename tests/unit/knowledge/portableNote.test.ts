import { OfficeService } from "../../../server/operations/officeService.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Runner } from "../../../server/runtime/runner.ts";
import { LocalDesk } from "../../../server/conversation/localDesk.ts";
import { Lab } from "../../../server/lab.ts";
import { target, respond, models } from "../../fixtures/lmFixture.ts";
import type { Outcome } from "../../../server/runtime/cli.ts";
const brief = "Prepare a fictional shipment note";
async function setup(t: TestContext, result: Outcome, cap = 4) {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const prompts: string[] = [],
    sent: object[] = [];
  let during = () => {},
    evicted = false;
  const signal = new AbortController();
  const r = new Runner(
    lab,
    async (_engine, prompt, _signal, settings, authorized) => {
      assert(authorized?.());
      if (!prompts.length) assert.equal(settings?.effort, "low");
      prompts.push(prompt);
      during();
      return result;
    },
    cap,
    96000,
  );
  const work = new OfficeService(new Conversations(r));
  const desk = new LocalDesk(
    r,
    false,
    async (b, s) => {
      if (b) sent.push(b);
      if (!b && evicted) return models(512);
      return respond(b, s);
    },
    () => target,
  );
  const run = (v: unknown, confirm?: (s: string) => Promise<boolean>) =>
    desk.run("studio", v, signal.signal, () => true, confirm, undefined, work);
  const check = await run({ kind: "check" });
  const pass = await run({
    kind: "trial",
    ticket: check.ticket,
    confirm: true,
  });
  assert(pass.offer);
  const request = {
    kind: "draft",
    brief,
    ticket: pass.ticket,
    confirm: true,
    handoff: { approveBoth: true, nonSensitive: true, seal: pass.offer.seal },
  };
  return {
    r,
    review: () => {
      result = {
        status: "ok",
        text: JSON.stringify({ action: "finish", reason: "Reviewed" }),
        tokens: 9,
      };
    },
    work,
    tracking: pass.tracking,
    requests: sent,
    prompts,
    signal,
    request,
    run,
    evict: () => {
      evicted = true;
    },
    when: (f: () => void) => {
      during = f;
    },
    job: () => r.list("studio").jobs.find((j) => j.goal === brief)!,
  };
}
test("clean quota checkpoints one worker and charges each route, even with unknown primary usage", async (t) => {
  for (const tokens of [undefined, 0, 25]) {
    const f = await setup(t, { status: "quota", tokens });
    const response = await f.run(
      f.request,
      async (text) =>
        text.includes("Codex") &&
        text.includes("LM Studio") &&
        text.includes(brief),
    );
    assert.equal(response.state, "draft");
    assert.equal(response.deliveredBy, "LM Studio after Codex quota");
    assert.equal(
      response.tokens,
      tokens === undefined ? undefined : tokens + 50,
    );
    assert.equal(f.prompts.length, 1);
    assert(f.prompts[0].includes(brief));
    assert(!f.prompts[0].includes("studio-researcher"));
    assert.equal(f.requests.length, 2);
    const j = f.job();
    assert.equal(j.integrity, "verified");
    assert.deepEqual(
      j.attempts.map((a) => [a.engine, a.status]),
      [
        ["codex", "quota"],
        ["lmstudio", "ok"],
      ],
    );
    assert.equal(f.r.usage().reserved, tokens === undefined ? 24000 : 0);
    assert.equal(f.r.usage().used, 3);
    assert(f.r.admission("studio").until > Date.now());
    await assert.rejects(f.run(f.request));
    f.r.review("studio", j.event, true);
  }
});
test("success never sends the brief locally and receipts show the primary delivery", async (t) => {
  const f = await setup(t, {
    status: "ok",
    tokens: 12,
    text: JSON.stringify({ draft: "Ready", uncertainty: "Date" }),
  });
  assert.equal((await f.run(f.request)).deliveredBy, "Codex");
  assert.equal(f.requests.length, 1);
  assert.equal(f.job().attempts[0].delivery, "simulation");
  assert.equal(f.job().state, "Awaiting review");
});
test("ambiguous limit, auth, interruption, invalid usage and malformed answers never switch", async (t) => {
  const cases: Outcome[] = [
    { status: "quota", text: "partial" },
    { status: "quota", quotaReview: "conflicting" },
    { status: "quota", quotaReview: "unconfirmed" },
    { status: "quota", tokens: 24001 },
    { status: "quota", tokens: -1 },
    { status: "quota", quotaReview: "invalid-usage" },
    { status: "auth" },
    { status: "unsafe" },
    { status: "timeout" },
    { status: "canceled" },
    { status: "error" },
    { status: "ok", text: "invalid" },
  ];
  for (const result of cases) {
    const f = await setup(t, result);
    assert.equal((await f.run(f.request)).state, "failed");
    assert.equal(f.requests.length, 1);
    assert.equal(f.job().attempts.length, 1);
    assert.equal(f.job().output, undefined);
  }
});
test("no grant reuse, stale settings or implicit dispatch during a shared cooldown", async (t) => {
  for (const change of [
    "decline",
    "stale",
    "cooldown",
    "tamper",
    "permission",
  ]) {
    const f = await setup(t, { status: "quota", tokens: 0 });
    if (change === "stale")
      f.r.settings.set("studio", target.employee, { effort: "medium" });
    if (change === "cooldown")
      f.r.db
        .prepare("INSERT INTO holds VALUES('codex',?)")
        .run(Date.now() + 60000);
    if (change === "tamper") f.request.handoff.seal = "a".repeat(64);
    if (change === "permission") f.request.handoff.nonSensitive = false;
    await assert.rejects(f.run(f.request, async () => change !== "decline"));
    assert.equal(f.requests.length, 1);
    assert.equal(f.prompts.length, 0);
  }
});
test("fresh authority, capacity and proof required after primary returns", async (t) => {
  for (const change of [
    "hold",
    "stop",
    "eviction",
    "proof",
    "settings",
    "cap",
    "worker",
  ]) {
    const f = await setup(
      t,
      { status: "quota", tokens: 0 },
      change === "cap" ? 2 : 4,
    );
    f.when(() => {
      if (change === "hold") f.r.holds.change("studio", true, 0);
      if (change === "stop") f.signal.abort();
      if (change === "worker") f.r.stop("studio", f.job().event);
      if (change === "eviction") f.evict();
      if (change === "proof")
        f.r.db.exec(
          "DELETE FROM work WHERE json_extract(body,'$.state')='Compatibility passed'",
        );
      if (change === "settings")
        f.r.settings.set("studio", target.employee, { effort: "medium" });
    });
    assert.equal((await f.run(f.request)).state, "failed", change);
    assert.equal(f.requests.length, 1, change);
    assert.equal(f.job().attempts.length, 1, change);
  }
});
test("expiry after the first dispatch permits that answer only", async (t) => {
  const now = Date.now;
  try {
    for (const quota of [false, true]) {
      let shift = 0;
      Date.now = () => now() + shift;
      const f = await setup(
        t,
        quota
          ? { status: "quota", tokens: 0 }
          : {
              status: "ok",
              tokens: 23,
              text: JSON.stringify({ draft: "Ready", uncertainty: "Time" }),
            },
      );
      shift = 599000;
      f.when(() => {
        shift += 2000;
      });
      assert.equal((await f.run(f.request)).state, quota ? "failed" : "draft");
      assert.equal(f.prompts.length, 1);
      assert.equal(f.requests.length, 1);
    }
  } finally {
    Date.now = now;
  }
});
test("a reply after cancellation is charged without claiming a success", async (t) => {
  const f = await setup(t, {
    status: "ok",
    tokens: 17,
    text: JSON.stringify({ draft: "Late", uncertainty: "Time" }),
  });
  f.when(() => f.signal.abort());
  assert.equal((await f.run(f.request)).state, "failed");
  const j = f.job();
  assert.equal(j.output, undefined);
  assert.equal(j.attempts[0].status, "canceled");
  assert.equal(j.attempts[0].delivery, undefined);
  assert.equal(j.attempts[0].tokens, 17);
});

test("tracked drafts preserve actual attempts and await separate review without replay", async (t) => {
  for (const quota of [true, false]) {
    const f = await setup(
      t,
      quota
        ? { status: "quota", tokens: 0 }
        : {
            status: "ok",
            tokens: 12,
            text: JSON.stringify({ draft: "Ready", uncertainty: "Date" }),
          },
    );
    assert(f.tracking);
    const req = {
      ...f.request,
      handoff: { ...f.request.handoff, project: f.tracking.seal },
    };
    const res = await f.run(req);
    assert.ok(res.project, res.reason);
    const p = f.work.list("studio")[0];
    assert.equal(p.id, res.project);
    assert.equal(p.ownerPause, "Review");
    assert.equal(p.state, "Needs input");
    assert.equal(p.tickets[0].output, res.output);
    assert.equal(p.receipts?.[0].event, res.event);
    assert.equal(p.used, quota ? 2 : 1);
    assert.equal(p.limit - p.used, f.tracking.reviewers.length);
    assert.equal(f.job().integrity, "verified");
    assert.equal(f.job().state, "Saved in Work");
    await assert.rejects(f.run(req));
    assert.equal(f.prompts.length, 1);
    assert.equal(f.requests.length, quota ? 2 : 1);
    await f.work.resume("studio");
    assert.equal(f.prompts.length, 1);
    f.work.change("studio", {
      id: p.id,
      revision: p.revision,
      op: "continue",
      text: "Review the saved draft.",
    });
    assert.equal(f.work.list("studio")[0].state, "Review");
    if (quota) {
      await f.work.resume("studio");
      assert.equal(f.prompts.length, 1);
      f.r.db.exec("UPDATE holds SET until_ms=0");
    }
    f.review();
    const reopened = new OfficeService(new Conversations(f.r));
    await reopened.resume("studio");
    const done = reopened.list("studio")[0];
    assert.equal(done.state, "Ready", done.reason);
    assert.equal(done.used, done.limit);
    assert.equal(done.tickets[0].output, res.output);
    assert.equal(f.prompts.length, 2);
    assert.equal(f.requests.length, quota ? 2 : 1);
  }
});
test("tracking rejects forged review consent and rolls back incomplete project writes", async (t) => {
  const f = await setup(t, { status: "quota", tokens: 0 });
  await assert.rejects(
    f.run({
      ...f.request,
      handoff: { ...f.request.handoff, project: "0".repeat(64) },
    }),
  );
  assert.equal(f.prompts.length, 0);
  const g = await setup(t, { status: "quota", tokens: 0 });
  g.work.save = () => {
    throw Error("write interrupted");
  };
  const res = await g.run({
    ...g.request,
    handoff: { ...g.request.handoff, project: g.tracking!.seal },
  });
  assert.equal(res.project, undefined);
  assert.match(res.reason!, /still available/);
  assert.equal(g.work.list("studio").length, 0);
  assert.equal(g.job().state, "Awaiting review");
  assert.equal(g.job().attempts.length, 2);
});

test("changed reviewer settings prevent transfer after quota", async (t) => {
  const f = await setup(t, { status: "quota", tokens: 0 });
  f.when(() =>
    f.r.settings.set("studio", "studio-manager", { effort: "high" }),
  );
  const res = await f.run({
    ...f.request,
    handoff: { ...f.request.handoff, project: f.tracking!.seal },
  });
  assert.equal(res.state, "failed");
  assert.equal(f.requests.length, 1);
  assert.equal(f.work.list("studio").length, 0);
});

test("a different reviewer on the created ticket cannot inherit consent", async t => {
  const f = await setup(t, { status: "quota", tokens: 0 });
  const assign = f.work.assign.bind(f.work);
  f.work.assign = (...args) => {
    const assigned = assign(...args);
    args[1].tickets[0].reviewRoute = ["different-reviewer"];
    return assigned;
  };
  const res = await f.run({
    ...f.request,
    handoff: { ...f.request.handoff, project: f.tracking!.seal },
  });
  assert.equal(res.project, undefined);
  assert.match(res.reason!, /still available/);
  assert.equal(f.work.list("studio").length, 0);
  assert.equal(f.job().integrity, "verified");
});
