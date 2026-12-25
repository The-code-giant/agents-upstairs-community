import test from "node:test";
import assert from "node:assert/strict";
import { ToolReads } from "../../../server/extensions/toolReads";
import { Runner } from "../../../server/runtime/runner";
import { Registry, catalog } from "../../../server/extensions/extensions";
import { Lab } from "../../../server/lab";
const who = "studio-researcher",
  o = "studio";
function setup() {
  const lab = new Lab(":memory:"),
    r = new Runner(lab),
    reg = new Registry(lab.db, r.team),
    reads = new ToolReads(lab.db, reg);
  const app = reg.apply(o, { kind: "install", spec: catalog[0], employee: who })
    .installed[0];
  return { lab, r, reg, reads, app, id: app.spec.id };
}
test("only the granted person, action and office can read and a finished handle expires", async (t) => {
  const { lab, r, reads, id, app } = setup();
  t.after(() => lab.db.close());
  const other = r.team
    .apply(o, { kind: "ownerHire", name: "Test", role: "Researcher" })
    .employees.at(-1)!.id;
  let count = 0;
  const work = async () => ++count;
  const signal = new AbortController().signal;
  await assert.rejects(
    reads.read(o, other, id, "local_checklist", signal, work),
  );
  await assert.rejects(
    reads.read("cloud", who, id, "local_checklist", signal, work),
  );
  await assert.rejects(
    reads.read(o, who, id, "analytics_report", signal, work),
  );
  assert.equal(count, 0);
  let after = () => {};
  const value = await reads.read(
    o,
    who,
    id,
    "local_checklist",
    signal,
    async (ctx) => {
      after = ctx.check;
      ctx.check();
      return "private result";
    },
  );
  assert.equal(value, "private result");
  assert.throws(after);
  assert.deepEqual(reads.recent("cloud"), []);
  const raw = JSON.stringify(lab.db.prepare("SELECT * FROM tool_reads").all());
  for (const secret of [app.hash, app.spec.skill, value])
    assert(!raw.includes(secret));
});
for (const fault of [
  "employee",
  "company",
  "global",
  "revoke",
  "cancel",
  "expiry",
  "operation",
]) {
  test(
    "result withheld and next transport refused after " + fault,
    async (t) => {
      const { lab, r, reg, reads, id, app } = setup();
      t.after(() => lab.db.close());
      const stop = new AbortController();
      let calls = 0;
      await assert.rejects(
        reads.read(o, who, id, "local_checklist", stop.signal, async (ctx) => {
          ctx.check();
          calls++;
          if (fault === "cancel") stop.abort();
          else if (fault === "revoke")
            reg.apply(o, { kind: "remove", id, hash: app.hash });
          else if (fault === "expiry") {
            const then = Date.now();
            t.mock.method(Date, "now", () => then + 16000);
          } else if (fault === "operation")
            lab.db
              .prepare(
                "UPDATE tool_reads SET state='Interrupted' WHERE operation=?",
              )
              .run(ctx.operation);
          else {
            const scope =
              fault === "employee"
                ? r.holds.employee(o, who).scope
                : fault === "global"
                  ? "*"
                  : o;
            r.holds.change(scope, true, 0);
            r.holds.change(scope, false, r.holds.current(scope).revision);
          }
          try {
            ctx.check();
            calls++;
          } catch {}
          return "must be discarded";
        }),
      );
      assert.equal(calls, 1);
      assert.equal(
        reads.recent(o)[0].state,
        fault === "operation" ? "Interrupted" : "Stopped",
      );
    },
  );
}
test("host shutdown aborts transport, drains to stopped and refuses future calls", async (t) => {
  const { lab, reads, id } = setup();
  t.after(() => lab.db.close());
  const signal = new AbortController().signal;
  let ready!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const waiting = reads.read(
    o,
    who,
    id,
    "local_checklist",
    signal,
    async (ctx) => {
      ready();
      await new Promise<void>((resolve) =>
        ctx.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      return "late";
    },
  );
  await started;
  const rejected = assert.rejects(waiting);
  await reads.drain();
  await rejected;
  assert.equal(reads.recent(o)[0].state, "Stopped");
  await assert.rejects(
    reads.read(o, who, id, "local_checklist", signal, async () => "no"),
  );
  assert.equal(reads.recent(o).length, 1);
});

import { diagnostics } from "../../../server/runtime/runDiagnostics";
test("diagnostics scope both histories before limiting and never serialize identifiers, output or raw errors",async t=>{
  const {lab,r,reads,id}=setup();
  t.after(()=>lab.db.close());
  const diag=()=>diagnostics(r,o,who).rows;
  assert.deepEqual(diag(),[]);
  assert.throws(()=>diagnostics(r,o,"cloud-researcher"));
  await reads.read(o,who,id,"local_checklist",new AbortController().signal,async()=>"SECRET_DATA");
  const db=lab.db;
  const add=db.prepare("INSERT INTO tool_reads VALUES(?,?,?,?,?,?,?,?,?)");
  const at=Date.now()+1;
  add.run(o,"SECRET_RUN","SECRET_OP",who,"SECRET_ACTION","SECRET_RESOURCE",at,"SECRET_ERROR","SECRET_KEY");
  for(let i=0;i<40;i++){
    add.run("cloud","run"+i,"op"+i,who,"analytics_report","foreign",at+i,"Completed","proof");
    add.run(o,"r"+i,"x"+i,"studio-manager","analytics_report","foreign",at+i,"Completed","proof");
  }
  const record=db.prepare("INSERT INTO work VALUES(?,?,?,?)");
  for(const [office,employee,key] of [[o,who,"SECRET_EVENT"],["cloud",who,"other"],[o,"studio-manager","boss"]]){
    record.run(key,office,key,JSON.stringify({employee,checkpoint:"SECRET_GOAL",output:"SECRET_RESPONSE",
      attempts:[{at,status:"timeout",path:"simulation",engine:"codex",tokens:3},
        {at,status:"SECRET_PROVIDER_MESSAGE",engine:"SECRET_ROUTE",tokens:-1}]}));
  }
  const rows=diag();
  assert.equal(rows.length,4);
  assert.equal(rows.find(x=>x.failed)?.result,"Timed out");
  assert.equal(rows.find(x=>x.failed)?.kind,"Simulation");
  assert.equal(rows.find(x=>x.result==="Completed")?.label,"Checklist read");
  assert.equal(rows.filter(x=>x.result==="Status unknown").length,2);
  assert.doesNotMatch(JSON.stringify(rows),/studio|SECRET|foreign|proof|analytics/i);
});
