import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { child } from "../../../server/runtime/cli.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Devices } from "../../../server/workspace/devices.ts";
import { digest, identity } from "../../../server/runtime/verifierProtocol.ts";

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

function run(args: string[], input?: unknown) {
  const result = spawnSync(process.execPath, ["--import", "tsx", ...args], {
    input: JSON.stringify(input), encoding: "utf8", timeout: 12000,
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("emergency closes a hung CLI tree but waits for independent verifier across restart",
  { skip: process.platform === "win32", timeout: 65000 }, async t => {
    const root = join(realpathSync(tmpdir()), randomUUID());
    const store = root + ".sqlite", state = root + "-device.sqlite", file = root + ".txt";
    const office = "studio";
    const lab = new Lab(store);
    t.after(() => {
      if (lab.db.isOpen) lab.db.close();
      for (const path of [store, state, file]) rmSync(path, { force: true });
    });
    const verifier = (request: unknown) => run(["sdk/verifier.ts","respond",state], request);
    const ids: number[] = [];
    let result: string | undefined;
    const runner = new Runner(lab, async (_, __, signal) => {
      // Only the application's supervisor may terminate this tree. Both processes
      // self-expire if the test fails. The inner process announces its own readiness.
      const inner = "console.log(JSON.stringify([process.ppid,process.pid]));setTimeout(()=>process.exit(1),20000)";
      const outer = "require('node:child_process').spawn(process.execPath,['-e',process.argv[1]],{stdio:'inherit'})";
      const raw = await child(process.execPath, ["-e",outer,inner], "", signal, 15000, event => {
        if (!Array.isArray(event) || event.length !== 2 ||
            !event.every(n => Number.isSafeInteger(n) && n > 1)) return false;
        ids.push(...event);
        return true;
      });
      result = raw.stop;
      return {status:"ok", tokens:7, text:"Late response must be discarded"};
    });
    const devices = new Devices(lab.db, runner.holds);
    const host = devices.run(office,{kind:"start"}).host!;
    writeFileSync(file, "fixture", {flag:"wx",mode:0o600});
    const binding = run(["sdk/verifier.ts","init",state,host,office,file]);
    const fingerprint = identity(binding);
    devices.run(office,{kind:"pair",binding,fingerprint});
    const stale = verifier(devices.run(office,{
      kind:"request", revision:0, fingerprint, expected:digest("fixture")
    }).device!.request);
    const task = {employee:"studio-researcher",event:"bounded-cli",chain:["codex" as const]};
    const pending = runner.run(office, task);
    try {
      const end = Date.now()+5000;
      while (!ids.length && Date.now()<end) await sleep(25);
      assert.equal(ids.length,2);
      assert(ids.every(alive));
      const evidence = run(["--input-type=module","-e",`
        import {Lab} from "./server/lab.ts";
        import {Runner} from "./server/runtime/runner.ts";
        const lab=new Lab(process.argv[1]), h=new Runner(lab).holds;
        h.change("studio",true,0,"emergency");
        console.log(JSON.stringify(h.evidence("studio").map(r=>r.state)));
        lab.db.close();
      `,store]);
      assert.deepEqual(evidence,["Pending","Pending"]);
    } finally {
      if (!runner.holds.state(office).held) runner.stop(office,task.event);
      await pending;
    }
    const job = await pending;
    assert.equal(result,"canceled");
    assert.equal(job.state,"Canceled");
    assert.equal(job.output,undefined);
    const end = Date.now()+3000;
    while (ids.some(alive) && Date.now()<end) await sleep(30);
    assert(!ids.some(alive));
    lab.db.close();

    const reopened=new Lab(store);
    t.after(()=>reopened.db.close());
    const next = new Runner(reopened,async()=>{throw Error("Unexpected dispatch")});
    const h=next.holds, d=new Devices(reopened.db,h);
    assert(h.state(office).held);
    assert.deepEqual(h.evidence(office).map(row=>row.state),["Pending","Result closed"]);
    await assert.rejects(next.run(office,{...task,event:"blocked"}),/paused/);
    assert.throws(()=>h.change(office,true,h.current(office).revision,"review"),/pending/);
    assert.throws(()=>d.run(office,{kind:"receive",answer:stale}));
    const stop=d.run(office,{kind:"request",revision:d.view(office).device!.revision,fingerprint}).device!.request;
    const ack=verifier(stop);
    d.run(office,{kind:"receive",answer:ack});
    assert.deepEqual(h.evidence(office).map(row=>row.state),["Signed stop","Result closed"]);
    h.change(office,true,h.current(office).revision,"review");
    assert(h.state(office).held);
    assert.throws(()=>d.run(office,{kind:"receive",answer:stale}));
  });
