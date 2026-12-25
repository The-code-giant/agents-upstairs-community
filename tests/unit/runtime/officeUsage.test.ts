import {
  hostAccount,
  accountReceipt,
  poolLabel,
} from "../../../server/runtime/accountReceipt.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { OfficeService } from "../../../server/operations/officeService";
import { Conversations } from "../../../server/conversation/conversations";
import { randomUUID } from "node:crypto";
const worker = "studio-researcher";
test("office usage includes every job, estimates from successful counts, keeps unknown reserves and separates manual verification", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const values = [100, 200, 400, 500];
  const r = new Runner(
    lab,
    async () =>
      values.length
        ? { status: "ok", text: "Brief", tokens: values.shift() }
        : { status: "timeout" },
    100,
    3000000,
  );
  const c = new Conversations(r);
  const run = (event: string) =>
    c.infer("studio", worker, event, "Write a report " + event, { event });
  await run("a");
  await run("b");
  assert.equal(r.list("studio").officeUsage.people[0].estimate, null);
  await run("c");
  assert.equal(r.list("studio").officeUsage.people[0].estimate, 200);
  await run("d");
  for (let i = 0; i < 30; i++) await run("miss" + i);
  await r.run("cloud", {
    event: "secret-cloud",
    employee: "cloud-researcher",
    chain: ["codex"],
  });
  const view = r.list("studio");
  assert.equal(view.jobs.length, 30);
  const u = view.officeUsage;
  const p = u.people[0];
  assert.equal(u.people.length, 1);
  assert.equal(p.calls, 34);
  assert.equal(p.tokens, 1200);
  assert.equal(p.estimate, 300);
  assert.equal(p.reserved, 720000);
  assert.equal(view.reserved - u.reserved, 24000);
  assert(!JSON.stringify(u).includes("cloud"));
  const missing = view.pendingUsage[0];
  r.reconcileUsage("studio", missing.event, 0, missing.stamp, 15);
  assert.throws(() =>
    r.reconcileUsage("studio", missing.event, 0, missing.stamp, 11),
  );
  const after = r.list("studio").officeUsage.people[0];
  assert.equal(after.tokens, 1215);
  assert.equal(after.verified, 15);
  assert.equal(r.list("studio").officeUsage.accounts[0].verified, 15);
  assert.equal(after.estimate, 300);
  assert.equal(after.unreported, 29);
});
test("unresolved older usage remains reserved outside the attempt window, unlike verified zero", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const r = new Runner(lab, async () => ({ status: "timeout" }));
  const j = await r.run("studio", {
    event: "stale",
    employee: worker,
    chain: ["codex"],
  });
  j.attempts[0].at -= 90000000;
  r.db
    .prepare("UPDATE work SET body=? WHERE id=?")
    .run(JSON.stringify(j), j.id);
  const u = r.list("studio").officeUsage;
  assert.equal(u.accounts[0].older, 1);
  assert.equal(u.accounts[0].reserved, 24000);
  assert.equal(u.older, 1);
  assert.equal(u.people[0].calls, 0);
  assert.equal(u.reserved, 24000);
  r.reconcileUsage("studio", "stale", 0, j.attempts[0].at, 0);
  assert.deepEqual(r.list("studio").officeUsage.people, []);
});
test("owner reconciliation updates project receipts and keeps a genuine zero", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const r = new Runner(lab, async () => ({ status: "timeout" }));
  const board = new OfficeService(new Conversations(r));
  board.start("studio", {
    id: randomUUID(),
    employee: worker,
    goal: "Write a research brief",
    recall: false,
    limit: 3,
    due: "",
  });
  await board.resume();
  const receipt = () => board.view("studio").projects[0].receipts![0];
  assert.equal(receipt().tokens, undefined);
  const missing = r.list("studio").pendingUsage[0];
  r.reconcileUsage("studio", missing.event, 0, missing.stamp, 0);
  assert.equal(receipt().tokens, 0);
  assert.equal(r.usage().knownAttempts, 1);
  assert.equal(r.usage().unknown, 0);
});

test("operator references are opaque and never used to select a sign-in", () => {
  assert.equal(hostAccount(" "), "Host connection");
  assert.equal(
    accountReceipt("antigravity", "my-codex").accountRef,
    "Unattributed",
  );
  assert.equal(poolLabel("antigravity"), "Shared Antigravity");
  const id = randomUUID();
  assert.equal(hostAccount(id), hostAccount(id.toUpperCase()));
  assert.notEqual(hostAccount(id), hostAccount(randomUUID()));
  assert(!hostAccount(id).includes(id));
  assert.throws(
    () => hostAccount("secret@example.invalid"),
    (e) => !String(e).includes("secret@"),
  );
});
test("quota receipts survive runner replacement, isolate offices and preserve original holds", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const reset = Date.now() + 90000;
  let calls = 0;
  const execute = async () => {
    calls++;
    return {
      status: "quota" as const,
      reset,
      tokens: 30,
      usage: {
        input: 20,
        output: 10,
        cachedInput: 5,
        cacheRead: 0,
        cacheCreation: 0,
      },
    };
  };
  const runner = new Runner(lab, execute);
  const j = await runner.run("studio", {
    event: "a",
    employee: worker,
    chain: ["codex"],
  });
  const next = new Runner(lab, execute);
  const [p] = next.list("studio").officeUsage.accounts;
  assert.equal(p.account, "Practice connection");
  assert.equal(p.pool, "Shared Codex");
  assert.equal(p.until, reset);
  assert.equal(p.tokens, 30);
  assert.equal(p.cached, 5);
  assert.equal(p.output, 10);
  assert.equal(p.input, 20);
  assert.equal(p.timed, 1);
  assert.equal(next.admission("cloud").until, reset);
  assert.deepEqual(next.list("cloud").officeUsage.accounts, []);
  assert.equal(calls, 1);
  delete j.attempts[0].accountRef;
  delete j.attempts[0].quotaPool;
  next.db
    .prepare("UPDATE work SET body=? WHERE id=?")
    .run(JSON.stringify(j), j.id);
  const [legacy] = next.list("studio").officeUsage.accounts;
  assert.equal(legacy.account, "Unattributed");
  assert.equal(legacy.tokens, 30);
  assert.equal(legacy.until, reset);
  assert.equal(legacy.pool, "Shared Codex");
  assert.equal(next.admission("studio").until, reset);
});

import {
  projectAttempts,
  projectUsageReply,
} from "../../../server/projects/projectAttempts.ts";
test("ordered model attempts keep unknown costs distinct from zero without exposing private values", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let calls = 0;
  const runner = new Runner(lab, async () => {
    calls++;
    return { status: "timeout" };
  });
  const desk = new OfficeService(new Conversations(runner));
  desk.start("studio", {
    id: randomUUID(),
    employee: worker,
    goal: "Check customer journey",
    recall: false,
    limit: 3,
    due: "",
  });
  const get = (p: ReturnType<typeof desk.list>[number]) => ({
    kind: "projectAttempts",
    project: p.id,
    revision: p.revision,
  });
  const old = get(desk.list("studio")[0]);
  assert.deepEqual(projectAttempts(runner, "studio", old), {
    steps: [],
    pending: [],
  });
  await desk.resume();
  const p = desk.list("studio")[0],
    q = get(p),
    event = p.receipts![0].event;
  assert.throws(() => projectAttempts(runner, "cloud", q));
  assert.throws(() => projectAttempts(runner, "studio", old));
  assert.throws(() => projectAttempts(runner, "studio", { ...q, event }));
  const row = lab.db
    .prepare("SELECT body FROM work WHERE office=? AND event=?")
    .get("studio", event);
  const job = JSON.parse(String(row!.body));
  const a = {
    ...job.attempts[0],
    quotaPool: "PRIVATE_POOL",
    accountRef: "PRIVATE_USER",
    text: "PRIVATE_DATA",
  };
  job.attempts = [
    a,
    { ...a, status: "unknown" },
    { ...a, status: "ok", tokens: 0, verifiedByOwner: true },
  ];
  lab.db
    .prepare("UPDATE work SET body=? WHERE office=? AND event=?")
    .run(JSON.stringify(job), "studio", event);
  const restored = new Runner(lab, async () => {
    calls++;
    return { status: "error" };
  });
  const report = projectAttempts(restored, "studio", q);
  assert.deepEqual(
    report.steps[0].map((x) => [x.outcome, x.tokens]),
    [
      ["Timed out", undefined],
      ["Interrupted", undefined],
      ["Response received", 0],
    ],
  );
  assert.equal(report.steps[0][2].verified, true);
  const summary = projectUsageReply(p, report);
  assert.match(summary, /0 reported tokens · 2 unreported/);
  assert.match(summary, /Incomplete run history/);
  assert.doesNotMatch(summary, /PRIVATE/);
  const sample = report.steps[0][0];
  const pending = projectUsageReply(p, {
    steps: [[{ ...sample, simulated: false, tokens: 34 }]],
    pending: [
      {
        title: "Current step",
        attempts: [{ ...sample, simulated: true, tokens: 16 }],
      },
    ],
  });
  assert.match(pending, /Provider · 34 reported tokens/);
  assert.match(pending, /Simulation · 16 reported tokens/);
  assert.match(pending, /awaiting reconciliation/);
  assert.doesNotMatch(pending, /left in the project/);
  assert.doesNotMatch(
    JSON.stringify(report),
    /PRIVATE|talk-|studio-researcher/,
  );
  assert.equal(calls, 1);
});

import { usageGroups } from "../../../src/execution/tokenBreakdown.ts";
test("project mix separates simulation, additional cache and unavailable usage", () => {
  const usage = { input: 44, output: 6, cachedInput: 31, cacheRead: 2, cacheCreation: 1 };
  const real = { simulated:false, tokens:53, usage };
  assert.deepEqual(usageGroups([]), []);
  const rows = usageGroups([real,{...real,simulated:true},{...real,tokens:undefined},
    {...real,usage:{...usage,cachedInput:45}}, {...real,tokens:51}, {...real,tokens:NaN}]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].label,"Provider · 157 reported tokens · 2 unreported");
  assert.equal(rows[1].label,"Simulation · 53 reported tokens");
  assert.match(rows[0].detail,/1 of 5 attempts only/);
  assert.equal(rows[1].detail,"44 input (includes 31 cached) · 6 output · 2 additional cache read tokens · 1 additional cache write token");
  assert.match(usageGroups([{...real,usage:{...usage,cachedInput:undefined}},real])[0].detail,/88 input \(cache count incomplete\)/);
  assert.match(usageGroups([{...real,tokens:0}])[0].detail,/unavailable/);
  assert.equal(usageGroups([{...real,tokens:undefined}])[0].label,"Provider · Token use unknown · 1 unreported");
});
