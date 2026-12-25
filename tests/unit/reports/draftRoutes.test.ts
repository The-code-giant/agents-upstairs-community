import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { exampleContract, rehearseHandoff } from "../../../server/templates/handoffPractice.ts";
import {
  type DraftHost,
  profileDigest,
  scopeDigest,
} from "../../../server/reports/draftRoutes.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Lab } from "../../../server/lab.ts";
import type { Outcome } from "../../../server/runtime/cli.ts";
const ok = { status: "ok", text: "Reviewed.", tokens: 12 } as const;
const quota = { status: "quota", tokens: 8 } as const;
const never = async (): Promise<never> => {
  throw Error("Unexpected call");
};
const make = (
  c = exampleContract(),
  lab = new Lab(":memory:"),
  execute: DraftHost["execute"] = never,
) => {
  const req = {
    event: c.scope.event,
    employee: c.scope.employee,
    chain: c.profiles.map((p) => p.engine),
  };
  const host = { current: () => c, execute };
  const runner = new Runner(lab, never, 4, 96000, host);
  const run = (resume = false) => runner.run("studio", req, resume);
  return { runner, req, run, host };
};

test("fixture responses cover either order, distinct pools, revoked authority, budget and refusal", async () => {
  for (const primary of ["codex", "antigravity"]) {
    for (const [scenario, count, state] of [
      ["quota", 2, "Awaiting review"],
      ["unknown", 2, "Awaiting review"],
      ["revoked", 1, "Canceled"],
      ["denied", 1, "Stopped · unsafe"],
      ["budget", 1, "Stopped · draft allowance reached"],
      ["shared", 1, "Stopped · no independent quota pool"],
      ["exhausted", 2, "Stopped · approved routes exhausted"],
    ] as const) {
      const result = await rehearseHandoff({ scenario, primary });
      assert.equal(result.attempts[0].provider, primary);
      assert.equal(result.attempts.length, count);
      if (count === 2) assert.notEqual(result.attempts[1].provider, primary);
      assert.equal(result.state, state);
      assert.equal(result.reserved, scenario === "unknown" ? 24000 : 0);
      assert.equal(
        result.output,
        state === "Awaiting review"
          ? "Six inquiries need follow-up before the next sales review."
          : undefined,
      );
    }
  }
});

test("ordinary Runner refuses new engines and portable routes reject unrelated inputs", async () => {
  const lab = new Lab(":memory:");
  const { host, runner, req } = make(undefined, lab);
  assert.throws(() => new Runner(lab, undefined, 4, 96000, host), /isolated/);
  await assert.rejects(
    new Runner(lab, never).run("studio", req),
    /Invalid job/,
  );
  await assert.rejects(
    runner.run("studio", req, false, undefined, true),
    /standalone/,
  );
  await assert.rejects(runner.run("cloud", req), /draft or route/);
  await assert.rejects(
    runner.run("studio", { ...req, event: "changed" }),
    /draft or route/,
  );
  assert.equal(runner.usage().used, 0);
  lab.db.close();
});

test("proof, data, billing, effort and destination changes cannot widen authority", async () => {
  const lab = new Lab(":memory:");
  for (const field of [
    "version",
    "proof",
    "account",
    "model",
    "billing",
    "data",
    "operation",
    "pool",
    "tools",
    "destination",
    "verifiedUntil",
    "effort",
  ]) {
    const c = exampleContract();
    const profile = c.profiles[1];
    Object.assign(profile, {
      [field]:
        field === "tools"
          ? ["shell"]
          : field === "verifiedUntil"
            ? 1
            : "changed",
    });
    if (["destination", "effort", "verifiedUntil"].includes(field))
      c.approval.profileDigests[1] = profileDigest(profile);
    await assert.rejects(make(c, lab).run());
  }
  const c = exampleContract();
  c.scope.facts.push("extra");
  await assert.rejects(make(c, lab).run());
  assert.equal(new Runner(lab, never).usage().used, 0);
  lab.db.close();
});

test("resuming after a database restart only executes the pending route and reuses the original evidence", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "handoff-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const primary of ["antigravity", "codex"] as const) {
    const path = join(dir, primary + ".sqlite");
    const c = exampleContract(primary);
    const packets: string[] = [];
    const execute: DraftHost["execute"] = async (engine, packet) => {
      packets.push(packet);
      return engine === primary ? quota : ok;
    };
    let lab = new Lab(path);
    const before = make(c, lab, execute);
    before.runner.limits("studio", 1, 0);
    const one = await before.run();
    assert.equal(one.state, "Budget paused");
    assert.equal(one.attempts.length, 1);
    assert.equal(one.attempts[0].estimatedReset, true);
    lab.db.close();
    lab = new Lab(path);
    const after = make(c, lab, execute);
    after.runner.limits("studio", 2, 0);
    const two = await after.run(true);
    assert.equal(two.id, one.id);
    assert.equal(two.output, ok.text);
    assert.equal(two.attempts.length, 2);
    assert.equal(packets[0], packets[1]);
    assert.deepEqual(Object.keys(JSON.parse(packets[1])), [
      "facts",
      "references",
      "step",
    ]);
    for (let i = 0; i < 100; i++)
      assert.equal((await after.run(true)).id, one.id);
    assert.equal(packets.length, 2);
    assert.equal(after.runner.usage().used, 2);
    assert.equal(after.runner.usage().reported, 20);
    lab.db.close();
  }
});

test("grant replacement after a pause or during execution cannot authorize a reply", async () => {
  for (const phase of ["resume", "second"]) {
    const lab = new Lab(":memory:");
    const c = exampleContract();
    let calls = 0;
    const { run, runner } = make(c, lab, async () => {
      calls++;
      if (calls === 1) return quota;
      c.approval.grant = "changed";
      return ok;
    });
    if (phase === "resume") {
      runner.limits("studio", 1, 0);
      await run();
      runner.limits("studio", 2, 0);
      c.scope.revision = "v2";
      c.approval.scopeDigest = scopeDigest(c.scope);
      await assert.rejects(run(true), /Conflicting/);
      assert.equal(calls, 1);
    } else {
      const j = await run();
      assert.equal(j.state, "Canceled");
      assert.equal(j.output, undefined);
      assert.equal(calls, 2);
    }
    lab.db.close();
  }
});

test("invalid usage, partial output, refusals and transient failures stop without a second call", async () => {
  for (const result of [
    { ...quota, tokens: -1 },
    { ...quota, text: "partial" },
    ...(
      [
        "auth",
        "error",
        "timeout",
        "unsafe",
        "incompatible",
        "canceled",
      ] as const
    ).map((status) => ({ status })),
  ]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const { run } = make(undefined, lab, async () => {
      calls++;
      return result;
    });
    const j = await run();
    assert.equal(calls, 1);
    assert.equal(j.output, undefined);
    lab.db.close();
  }
});

test("stale worker cannot trigger fallback after recovery, reservations stay charged", async () => {
  const lab = new Lab(":memory:");
  const c = exampleContract();
  let resolve!: (o: Outcome) => void;
  const wait = new Promise<Outcome>((r) => (resolve = r));
  const { run, runner } = make(c, lab, () => wait);
  const pending = run();
  const second = make(c, lab);
  assert.equal((await second.run()).state, "Running");
  lab.db.exec("UPDATE work SET body=json_set(body,'$.deadline',1)");
  second.runner.recover();
  resolve(quota);
  await assert.rejects(pending, /owns checkpoint/);
  assert.equal(runner.usage().used, 1);
  assert.equal(runner.usage().reserved, 24000);
  assert.match((await second.run(true)).state, /Interrupted/);
  lab.db.close();
});

test("a known pool hold survives across jobs and cannot trigger another call to that pool", async () => {
  const lab = new Lab(":memory:");
  try {
    const first = exampleContract();
    const reset = Date.now() + 600000;
    const calls: string[] = [];
    const execute: DraftHost["execute"] = async (engine) => {
      calls.push(engine);
      return engine === "codex" ? { ...quota, reset } : ok;
    };
    const a = await make(first, lab, execute).run();
    assert.notEqual(a.attempts[0].accountRef,a.attempts[1].accountRef);
    assert.notEqual(a.attempts[0].quotaPool,a.attempts[1].quotaPool);
    assert.equal(a.attempts[0].resetAt, reset);
    assert.equal(a.attempts[0].estimatedReset, false);
    const second = exampleContract();
    second.scope.event = "another";
    second.approval.scopeDigest = scopeDigest(second.scope);
    const b = make(second, lab, execute);
    const receipt = await b.run();
    assert.equal(receipt.state, "Waiting for quota");
    assert.equal(receipt.attempts.length, 0);
    await b.run(true);
    assert.deepEqual(calls, ["codex", "antigravity"]);
    assert.equal(b.runner.usage().used, 2);
    lab.db.exec("UPDATE holds SET until_ms=0");
    assert.equal((await b.run(true)).output, ok.text);
    assert.deepEqual(calls, ["codex", "antigravity", "codex", "antigravity"]);
  } finally {
    lab.db.close();
  }
});

test("an expired approval and one-attempt grant cannot authorize a second route", async () => {
  const lab = new Lab(":memory:");
  try {
    const c = exampleContract();
    let calls = 0;
    const execute = async () => {
      calls++;
      return quota;
    };
    c.approval.expires = 1;
    await assert.rejects(make(c, lab, execute).run(), /draft grant/);
    assert.equal(calls, 0);
    c.approval.expires = Date.now() + 60000;
    c.approval.attempts = 1;
    const j = await make(c, lab, execute).run();
    assert.equal(j.state, "Stopped · draft allowance reached");
    assert.equal(calls, 1);
  } finally {
    lab.db.close();
  }
});
test("changed employee effort invalidates alternate approval mid-flight and at resume", async () => {
  for (const when of ["active", "resume"]) {
    const lab = new Lab(":memory:");
    try {
      const c = exampleContract();
      let calls = 0;
      const change = () =>
        runner.settings.set("studio", c.scope.employee, { effort: "high" });
      const { run, runner } = make(c, lab, async () => {
        calls++;
        if (when === "active") change();
        return quota;
      });
      if (when === "active") assert.equal((await run()).state, "Canceled");
      else {
        runner.limits("studio", 1, 0);
        assert.equal((await run()).state, "Budget paused");
        change();
        runner.limits("studio", 2, 0);
        await assert.rejects(run(true), /employee settings/);
      }
      assert.equal(calls, 1);
    } finally {
      lab.db.close();
    }
  }
});
