import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { LocalDesk } from "../../../server/conversation/localDesk.ts";
import { target, respond } from "../../fixtures/lmFixture.ts";
import type { Outcome } from "../../../server/runtime/cli.ts";
async function setup(
  t: TestContext,
  outcome: Outcome = { status: "quota", tokens: 0 },
  allowance = 500000,
) {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const o = "studio" as const,
    goal = "Draft a delivery enquiry",
    id = randomUUID();
  const primary: string[] = [],
    local: string[] = [];
  let during = () => {},
    inspect = () => {};
  const r = new Runner(
    lab,
    async (_, prompt) => {
      primary.push(prompt);
      if (primary.length === 1) {
        during();
        return outcome;
      }
      return {
        status: "ok",
        tokens: 10,
        text: JSON.stringify({ action: "finish", reason: "Reviewed" }),
      };
    },
    20,
    allowance,
  );
  const model = new LocalDesk(
    r,
    false,
    async (b, s) => {
      if (b) local.push(JSON.stringify(b));
      else if (primary.length) inspect();
      return respond(b, s);
    },
    () => target,
  );
  const work = new OfficeService(
    new Conversations(r),
    () => false,
    false,
    model,
  );
  const run = (cmd: unknown) =>
    model.run(
      o,
      cmd,
      new AbortController().signal,
      () => true,
      undefined,
      undefined,
      work,
    );
  const check = await run({ kind: "check" });
  const pass = await run({
    kind: "trial",
    ticket: check.ticket,
    confirm: true,
  });
  const request = {
    kind: "start",
    id,
    goal,
    limit: 3,
    employee: target.employee,
    due: "",
    recall: false,
    settings: {},
    routing: { Assigned: {} },
    backup: {
      brief: goal,
      seal: pass.tracking!.seal,
      ticket: pass.ticket,
      automatic: true,
      nonSensitive: true,
    },
  };
  const start = async () => {
    await work.act(o, request);
    await work.resume(o);
  };
  return {
    work,
    r,
    model,
    o,
    request,
    start,
    current: () => work.list(o)[0],
    local,
    primary,
    when: (fn: () => void) => (during = fn),
    atInspect: (fn: () => void) => (inspect = fn),
  };
}
test("first assigned step automatically switches once after clean quota and pauses review", async (t) => {
  const f = await setup(t);
  await f.start();
  assert.equal(
    f.current().ownerPause,
    "Review",
    JSON.stringify(f.current().receipts),
  );
  assert.equal(f.current().used, 2);
  assert.equal(f.primary.length, 1);
  assert.equal(f.local.length, 2);
  assert.ok(f.local[1].includes(f.request.goal));
  assert.ok(!f.local[1].includes("studio-manager"));
  await assert.rejects(f.work.act(f.o, { ...f.request, id: randomUUID() }));
  assert.equal(f.work.list(f.o).length, 1);
});
test("Codex success, authentication failure and partial quota never transfer", async (t) => {
  for (const outcome of [
    { status: "auth" },
    { status: "quota", text: "partial" },
    { status: "ok", text: "Complete", tokens: 20 },
  ] as Outcome[]) {
    const f = await setup(t, outcome);
    await f.start();
    assert.equal(f.local.length, 1);
    if (outcome.status === "ok") assert.equal(f.current().state, "Ready");
  }
});
test("failed approval cannot create a project or dispatch", async (t) => {
  const f = await setup(t);
  for (const patch of [
    { goal: "Changed the approved text" },
    { limit: 2 },
    { limit: undefined },
    { limit: "3" },
    { limit: NaN },
    { limit: Infinity },
    { recall: true },
    { attachment: "private" },
    { settings: { effort: "high" } },
  ]) {
    await assert.rejects(f.work.act(f.o, { ...f.request, ...patch }));
  }
  assert.equal(f.primary.length, 0);
  assert.equal(f.work.list(f.o).length, 0);
});
test("revocation while the backup is inspected, worker pause, and a host restart all prevent transfer", async (t) => {
  for (const mode of ["inspect", "pause", "restart"]) {
    const f = await setup(t);
    if (mode === "inspect")
      f.atInspect(() =>
        f.r.settings.set(f.o, "studio-manager", { effort: "high" }),
      );
    if (mode === "pause")
      f.when(() =>
        f.work.change(f.o, {
          op: "pause",
          id: f.request.id,
          revision: f.current().revision,
        }),
      );
    if (mode === "restart") {
      f.model.arm(f.work, f.o, f.request);
      const restarted = new OfficeService(
        new Conversations(f.r),
        () => false,
        false,
        new LocalDesk(f.r, false, respond, () => target),
      );
      await restarted.resume(f.o);
    } else await f.start();
    assert.equal(f.local.length, 1);
    assert.equal(f.current().tickets[0].output, undefined);
  }
});

test("expired approvals and changed projects retain quota without local disclosure", async (t) => {
  for (const expired of [false, true]) {
    const f = await setup(t);
    f.model.arm(f.work, f.o, f.request);
    const now = Date.now;
    try {
      if (expired) Date.now = () => now() + 601000;
      else
        f.work.change(f.o, {
          op: "comment",
          id: f.request.id,
          revision: f.current().revision,
          text: "Scope changed",
        });
      await f.work.resume(f.o);
      assert.equal(f.local.length, 1);
      assert.equal(f.primary.length, 1);
      assert.equal(f.work.view(f.o).projects[0].quotaWait?.attempts, 1);
    } finally {
      Date.now = now;
    }
  }
});
test("credentials never reach primary or backup", async (t) => {
  const f = await setup(t);
  const goal = "The password: example";
  await assert.rejects(
    f.work.act(f.o, {
      ...f.request,
      goal,
      backup: { ...f.request.backup, brief: goal },
    }),
    /credentials/,
  );
  assert.equal(f.primary.length, 0);
  assert.equal(f.local.length, 1);
});

test("changed stored allowance rolls the project back before dispatch", async (t) => {
  const f = await setup(t);
  const start = f.work.start.bind(f.work);
  f.work.start = (office, input, selection) =>
    start(office, { ...(input as object), limit: 2 }, selection);
  await assert.rejects(f.work.act(f.o, f.request));
  assert.equal(f.work.list(f.o).length, 0);
  assert.equal(f.primary.length, 0);
  assert.equal(f.local.length, 1);
});

test("withdrawal during inspection survives reload and never interrupts the original retry", async (t) => {
  const f = await setup(t);
  let during = "",
    withdrawn = false;
  f.atInspect(() => {
    const p = f.current();
    during = f.work.view(f.o).projects[0].backupStatus ?? "";
    f.model.withdraw(f.work, f.o, p.id, p.step, p.backupApproval!.id);
    withdrawn = true;
  });
  await f.start();
  assert.equal(during, "checking");
  assert.ok(withdrawn);
  assert.equal(f.local.length, 1);
  const p = f.current();
  assert.throws(() =>
    f.model.withdraw(f.work, f.o, p.id, p.step, p.backupApproval!.id),
  );
  const again = new OfficeService(
    new Conversations(f.r),
    () => false,
    false,
    new LocalDesk(f.r, false, respond, () => target),
  );
  const view = again.view(f.o).projects[0];
  assert.equal(view.backupStatus, "revoked");
  assert.equal(view.quotaWait?.attempts, 1);
  assert.equal(f.primary.length, 1);
  await again.act(f.o, {
    kind: "ask",
    id: randomUUID(),
    person: "studio-manager",
    text: "Why is Draft a delivery enquiry waiting?",
  });
  assert.match(
    again.c.history(f.o, "studio-manager").at(-1)!.reply!,
    /withdrew backup approval/,
  );
  assert.equal(f.primary.length, 1);
  f.r.db.exec("UPDATE holds SET until_ms=0");
  await again.resume(f.o);
  assert.equal(again.view(f.o).projects[0].backupStatus, undefined);
  assert.equal(f.local.length, 1);
  assert.ok(f.primary.length > 1);
});
test("skip reasons distinguish endpoint, expired approval, changed access and an absent host grant", async (t) => {
  for (const mode of ["endpoint", "expired", "changed", "inactive"]) {
    const f = await setup(t);
    const now = Date.now;
    if (mode === "endpoint")
      f.atInspect(() => {
        throw Error("never display private provider text");
      });
    if (mode === "changed")
      f.when(() => f.r.settings.set(f.o, "studio-manager", { effort: "high" }));
    f.model.arm(f.work, f.o, f.request);
    const d =
      mode === "inactive"
        ? new OfficeService(
            new Conversations(f.r),
            () => false,
            false,
            new LocalDesk(f.r, false, respond, () => target),
          )
        : f.work;
    try {
      if (mode === "expired") Date.now = () => now() + 601000;
      await d.resume(f.o);
      const v = d.view(f.o).projects[0];
      assert.equal(v.backupStatus, mode);
      assert.ok(!JSON.stringify(v).includes("never display private"));
      assert.equal(f.local.length, 1);
      assert.equal(f.primary.length, 1);
    } finally {
      Date.now = now;
    }
  }
});

test("unreported Codex usage retains the reservation and explains insufficient backup capacity", async (t) => {
  const f = await setup(t, { status: "quota" }, 48000);
  await f.start();
  const v = f.work.view(f.o).projects[0];
  assert.equal(v.backupStatus, "capacity");
  assert.equal(f.r.usage().reserved, 24000);
  assert.equal(f.local.length, 1);
  assert.equal(f.primary.length, 1);
  assert.equal(v.quotaWait?.attempts, 1);
});
test("a late withdrawal after local reservation cannot overwrite delivery", async (t) => {
  const f = await setup(t);
  f.model.arm(f.work, f.o, f.request);
  const p = f.current();
  await f.work.resume(f.o);
  assert.throws(() =>
    f.model.withdraw(f.work, f.o, p.id, p.step, p.backupApproval!.id),
  );
  const v = f.work.view(f.o).projects[0];
  assert.equal(v.backupStatus, undefined);
  assert.equal(v.ownerPause, "Review");
  assert.equal(v.used, 2);
});

test("a same-step edit persists the reason and a stale approval cannot withdraw a new one", async (t) => {
  const f = await setup(t);
  f.model.arm(f.work, f.o, f.request);
  const p = f.current();
  assert.throws(() =>
    f.model.withdraw(f.work, f.o, p.id, p.step, randomUUID()),
  );
  const old = randomUUID();
  f.r.db
    .prepare(
      "INSERT INTO journal(office,at,actor,action,ref) VALUES(?,?,'Backup','Backup approval withdrawn',?)",
    )
    .run(f.o, Date.now(), old);
  assert.equal(f.work.view(f.o).projects[0].backupStatus, "approved");
  f.work.save(f.o, p, true);
  await f.work.resume(f.o);
  const reopened = new OfficeService(
    new Conversations(f.r),
    () => false,
    false,
    new LocalDesk(f.r, false, respond, () => target),
  );
  assert.equal(reopened.view(f.o).projects[0].backupStatus, "changed");
  assert.equal(f.local.length, 1);
});

function proposeBackupPlan(f: Awaited<ReturnType<typeof setup>>, limit = 4) {
  const { backup, ...request } = f.request;
  const task = "Write a short note";
  const criteria = "Ask for a date";
  f.work.start(f.o, { ...request, limit, employee: "", planFirst: true });
  const p = f.current();
  p.used = 1;
  f.work.decide(
    f.o,
    p,
    JSON.stringify({
      action: "assign",
      employee: "Maya Chen",
      task,
      criteria,
      reason: "PRIVATE rationale",
    }),
  );
  f.work.save(f.o, p, true);
  const planned = f.current();
  return {
    kind: "change",
    op: "approvePlan",
    id: planned.id,
    revision: planned.revision,
    digest: planned.proposal!.digest,
    backup: { ...backup, brief: task + "\nCriteria: " + criteria },
  };
}

test("approved plan transfers only the assignment brief after clean quota and holds review", async (t) => {
  const f = await setup(t);
  const approval = proposeBackupPlan(f);
  const used = f.current().used;
  await f.work.act(f.o, approval);
  await f.work.resume(f.o);
  assert.equal(f.primary.length, 1);
  assert.equal(f.local.length, 2);
  assert.ok(f.local[1].includes(JSON.stringify(approval.backup.brief).slice(1, -1)));
  assert.ok(!f.local[1].includes(f.request.goal));
  assert.ok(!f.local[1].includes("PRIVATE rationale"));
  assert.equal(f.current().ownerPause, "Review");
  assert.equal(f.current().used, used + 2);
});

test("plan backup rejects changed text, insufficient runs and stale approval without mutation", async (t) => {
  for (const mode of ["brief", "limit", "stale"]) {
    const f = await setup(t);
    const approval = proposeBackupPlan(f, mode === "limit" ? 3 : 4);
    if (mode === "brief") approval.backup.brief = f.request.goal;
    if (mode === "stale") approval.digest = "0".repeat(64);
    const before = f.current();
    await assert.rejects(f.work.act(f.o, approval), mode);
    assert.deepEqual(f.current(), before, mode);
    assert.equal(f.primary.length, 0);
    assert.equal(f.local.length, 1);
  }
});

test("a proposal cannot transfer evidence or reserve a backup after capacity shrinks",async t=>{
  for(const mode of ["evidence","capacity","locked"]) {
    const f=await setup(t);
    const request=proposeBackupPlan(f);
    if(mode==="capacity") f.r.limits(f.o,2,0);
    else if(mode==="locked") f.r.settings.set(f.o,target.employee,{effort:"high"});
    else {
      const p=f.current();
      p.attachment="Confidential context";
      f.work.save(f.o,p,true);
      request.revision=f.current().revision;
      assert.equal(f.work.view(f.o).projects[0].planBackupBrief,undefined);
    }
    const before=f.current();
    await assert.rejects(f.work.act(f.o,request));
    assert.deepEqual(f.current(),before);
    assert.equal(f.local.length,1);
    assert.equal(f.primary.length,0);
  }
});

test("manager plan on Codex success keeps ordinary review with no transfer",async t=>{
  const f=await setup(t,{status:"ok",tokens:10,text:"A delivery enquiry"});
  await f.work.act(f.o,proposeBackupPlan(f));
  await f.work.resume(f.o);
  assert.equal(f.local.length,1);
  assert.equal(f.primary.length,2);
  assert.equal(f.current().state,"Ready");
  assert.equal(f.current().tickets[0].output,"A delivery enquiry");
});
