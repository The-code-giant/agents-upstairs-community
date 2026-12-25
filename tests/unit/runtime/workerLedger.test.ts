import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { Lab } from "../../../server/lab.ts";
import { Runner, type Request, type Job } from "../../../server/runtime/runner.ts";
import type { Outcome } from "../../../server/runtime/cli.ts";

const task: Request = {
  employee: "studio-researcher",
  event: "worker-test",
  chain: ["codex"],
};
const ok: Outcome = { status: "ok", tokens: 41, text: "Private test draft." };
function fixture() {
  const lab = new Lab(":memory:");
  let reply!: (o: Outcome) => void;
  const waiting = new Promise<Outcome>((resolve) => (reply = resolve));
  const a = new Runner(lab, () => waiting);
  const b = new Runner(lab);
  const job = () =>
    JSON.parse(
      String(
        lab.db.prepare("SELECT body FROM work WHERE office='studio'").get()
          ?.body,
      ),
    ) as Job;
  return { a, b, lab, reply, job };
}

test("a second OS process cancels a bound worker without relying on local controllers", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "company-worker-"));
  const path = join(dir, "jobs.sqlite");
  const lab = new Lab(path);
  t.after(() => {
    lab.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const a = new Runner(
    lab,
    async (_engine, _text, signal) =>
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve(ok), 12000);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve(ok);
          },
          { once: true },
        );
      }),
  );
  const pending = a.run("studio", task);
  const p = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
 import {Lab} from "./server/lab.ts";import {Runner} from "./server/runtime/runner.ts";
 const lab=new Lab(process.argv[1]);const b=new Runner(lab);
 const [w]=b.workers.list("studio");
 const job=JSON.parse(lab.db.prepare("SELECT body FROM work WHERE office='studio'").get().body);
 if(w.session!=="other" || b.workers.heartbeat(job) || !b.workers.live(job))throw Error("Incorrect worker scope");
 b.recover();
 b.cancelWorker("studio",w.event,w.handle);lab.db.close();
 `,
      path,
    ],
    { stdio: "inherit" },
  );
  assert.equal((await once(p, "exit"))[0], 0);
  const j = await pending;
  assert.equal(j.state, "Canceled");
  assert.equal(j.output, undefined);
  assert.equal(a.usage().reported, 41);
  assert.equal(a.workers.list("studio")[0].outcome, "Canceled");
});

test("office, handle and generation bind cancellation even when a result arrives before polling", async (t) => {
  const { a, b, lab, reply, job } = fixture();
  t.after(() => lab.db.close());
  const pending = a.run("studio", task);
  const [w] = b.workers.list("studio");
  assert.deepEqual(b.workers.list("cloud"), []);
  assert(!JSON.stringify(w).includes(job().lease!));
  assert.throws(() => b.cancelWorker("cloud", w.event, w.handle));
  assert.throws(() => b.cancelWorker("studio", w.event, "stale"));
  assert.equal(w.session, "peer");
  assert.equal(a.workers.list("studio")[0].session, "current");
  assert(!b.workers.heartbeat(job()));
  assert(!b.workers.interruptIfLost(job()));
  assert(!b.workers.interruptIfLost({ ...job(), deadline: 1 }));
  assert.throws(
    () => b.workers.finish({ ...job(), state: "Canceled" }),
    /owns checkpoint/,
  );
  b.recover();
  assert(a.workers.heartbeat(job()));
  b.cancelWorker("studio", w.event, w.handle);
  assert(!a.workers.heartbeat(job()));
  assert.throws(() => b.cancelWorker("studio", w.event, w.handle));
  reply(ok);
  const result = await pending;
  assert.equal(result.state, "Canceled");
  assert.equal(result.output, undefined);
  assert.equal(result.attempts[0].delivery, undefined);
  assert(!a.workers.heartbeat(result));
  assert.equal(
    lab.db
      .prepare(
        "SELECT count(*) n FROM journal WHERE action='Cancellation requested'",
      )
      .get()?.n,
    1,
  );
});

test("an expired heartbeat fences a living process and leaves usage unresolved after restart", async (t) => {
  const { a, b, lab, reply, job } = fixture();
  t.after(() => lab.db.close());
  const pending = a.run("studio", task);
  lab.db.exec("UPDATE worker_claims SET seen=1");
  assert(!a.workers.heartbeat(job()));
  b.recover();
  reply(ok);
  await assert.rejects(pending, /owns checkpoint/);
  assert.match(job().state, /Interrupted/);
  assert.equal(job().output, undefined);
  assert.equal(b.usage().reserved, 24000);
  assert.equal(b.workers.list("studio")[0].outcome, job().state);
  assert.equal((await b.run("studio", task, true)).state, job().state);
  assert.equal(b.usage().used, 1);
});

test("a changed checkpoint cannot commit, even with matching job id and pid", async (t) => {
  const { a, b, lab, reply, job } = fixture();
  t.after(() => lab.db.close());
  const pending = a.run("studio", task);
  lab.db.exec("UPDATE work SET body=json_set(body,'$.checkpoint','changed')");
  reply(ok);
  await assert.rejects(pending, /owns checkpoint/);
  b.recover();
  assert.match(job().state, /Interrupted/);
  assert.equal(b.workers.list("studio")[0].session,"unknown");
});

test("review requires the original saved output and assignment binding", async (t) => {
  const { a, b, lab, reply } = fixture();
  t.after(() => lab.db.close());
  const pending = a.run("studio", task);
  reply(ok);
  await pending;
  assert.equal(b.list("studio").jobs[0].integrity, "verified");
  lab.db.exec("UPDATE work SET body=json_set(body,'$.output','different')");
  assert.equal(b.list("studio").jobs[0].integrity, "changed");
  assert.throws(() => b.review("studio", task.event, true, true), /changed/);
  lab.db.exec(
    "UPDATE work SET body=json_remove(body,'$.supervised','$.lease')",
  );
  assert.throws(() => b.review("studio", task.event, true, true), /changed/);
  b.review("studio", task.event, false);
  assert.equal(b.list("studio").jobs[0].state, "Rejected");
});

test("an old handle cannot cancel the next lease of the same job", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let next!: (o: Outcome) => void;
  const a = new Runner(
    lab,
    async () => new Promise((resolve) => (next = resolve)),
  );
  const pending = a.run("studio", task);
  const [w] = a.workers.list("studio");
  next({ status: "quota", tokens: 0 });
  await pending;
  lab.db.exec("UPDATE holds SET until_ms=0");
  const resumed = a.run("studio", task, true);
  assert.notEqual(a.workers.list("studio")[0].handle, w.handle);
  assert.throws(() => a.cancelWorker("studio", w.event, w.handle));
  next(ok);
  assert.equal((await resumed).output, ok.text);
});

test("lost heartbeat remains unconfirmed through emergency review and restart", async (t) => {
  const { a, b, lab, reply } = fixture();
  t.after(() => lab.db.close());
  const pending = a.run("studio", task);
  b.holds.change("studio", true, 0, "emergency");
  const rows = b.holds.evidence("studio");
  assert.equal(rows[0].state, "Pending");
  assert.equal(rows[0].reference.length, 10);
  assert(!JSON.stringify(rows).includes("worker-test"));
  assert.deepEqual(b.holds.evidence("cloud"), []);
  lab.db.exec("UPDATE worker_claims SET seen=1");
  assert.equal(b.holds.evidence("studio")[0].state, "Unconfirmed");
  b.recover();
  reply(ok);
  await assert.rejects(pending, /owns checkpoint/);
  b.holds.change("studio", true, b.holds.current("studio").revision, "review");
  assert.equal(
    new Runner(lab).holds.evidence("studio")[0].state,
    "Unconfirmed",
  );
});

// Reproduce the persisted pre-session binding independently so old installations
// can read existing checkpoints after an upgrade.
import { createHash, randomUUID } from "node:crypto";
const sha = (data: unknown) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");
function oldBinding(j: Job) {
  return sha([
    j.office,
    j.id,
    j.event,
    j.employee,
    j.lease,
    j.pid,
    j.version,
    j.checkpoint,
    j.settings,
    j.assignedDefaults,
    j.connectionScope,
    j.routeRevision,
    j.chain,
    j.draftGrant,
    j.sources,
    j.memory,
    j.options,
    j.goal,
  ]);
}
test("a recycled PID is not evidence of the original supervisor session", async (t) => {
  const { a, b, job, lab, reply } = fixture();
  t.after(() => lab.db.close());
  const pending = a.run("studio", task);
  const session = randomUUID(),
    runner = randomUUID(),
    j = job();
  const previous = [
    session,
    runner,
    sha([session, runner, oldBinding(j)]),
  ].join("/");
  lab.db.prepare("UPDATE worker_claims SET binding=?").run(previous);
  const [row] = b.workers.list("studio");
  assert.equal(row.session, "other");
  assert(!JSON.stringify(row).includes(session));
  assert(b.workers.request(j, row.handle)); // matches the original assignment
  assert(!a.workers.heartbeat(j));
  b.recover();
  assert.match(job().state, /Interrupted/);
  reply(ok);
  await assert.rejects(pending, /owns checkpoint/);
  assert.equal(job().output, undefined);
  assert.equal(b.usage().reserved, 24000);
});
test("legacy live work is observable until stale but cannot be adopted", async (t) => {
  const { a, b, job, lab, reply } = fixture();
  t.after(() => lab.db.close());
  const pending = a.run("studio", task);
  lab.db.prepare("UPDATE worker_claims SET binding=?").run(oldBinding(job()));
  assert.equal(a.workers.list("studio")[0].session, "legacy");
  b.recover();
  assert.equal(job().state, "Running");
  assert(!a.workers.heartbeat(job()));
  assert.throws(
    () => b.workers.finish({ ...job(), state: "Canceled" }),
    /owns checkpoint/,
  );
  lab.db.exec("UPDATE worker_claims SET seen=1");
  b.recover();
  assert.match(job().state, /Interrupted/);
  reply(ok);
  await assert.rejects(pending, /owns checkpoint/);
});

test("an abrupt worker process exit leaves one recoverable receipt and no replay after reopen", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "company-worker-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "worker.sqlite");
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
    import {Lab} from "./server/lab.ts";
    import {Runner} from "./server/runtime/runner.ts";
    const r=new Runner(new Lab(process.argv[1]),async()=>process.exit(73));
    await r.run("studio",JSON.parse(process.argv[2]));
  `,
      path,
      JSON.stringify(task),
    ],
    { stdio: "inherit" },
  );
  assert.equal((await once(child, "exit"))[0], 73);
  for (let i = 0; i < 2; i++) {
    const lab = new Lab(path);
    try {
      let called = false;
      const r = new Runner(lab, async () => {
        called = true;
        return ok;
      });
      const [before] = r.workers.list("studio");
      assert.equal(before.session, "other");
      if (!i) assert.equal(before.ended, null);
      r.recover();
      const [row] = r.workers.list("studio");
      assert.equal(row.handle, before.handle);
      assert.match(row.outcome!, /Interrupted/);
      if (i) assert.equal(row.ended, before.ended);
      const result = await r.run("studio", task, true);
      assert.equal(called, false);
      assert.equal(result.state, row.outcome);
      assert.equal(result.output, undefined);
      assert.equal(result.attempts.length, 1);
      assert.equal(result.attempts[0].status, "unknown");
      assert.equal(r.usage().reserved, 24000);
      assert.equal(r.usage().used, 1);
    } finally {
      lab.db.close();
    }
  }
});
