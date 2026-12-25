import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { LocalDesk } from "../../../server/conversation/localDesk.ts";
import { target, respond } from "../../fixtures/lmFixture.ts";

async function setup(t: TestContext, limit = 3, follow = false) {
  const path = join(tmpdir(), "recovery-" + randomUUID() + ".sqlite");
  let lab = new Lab(path);
  t.after(() => {
    lab.db.close();
    unlinkSync(path);
  });
  const o = "studio",
    goal = "Draft a shipment date enquiry",
    id = randomUUID();
  const calls: string[] = [],
    sent: string[] = [];
  const runner = () =>
    new Runner(
      lab,
      async (_, prompt) => {
        calls.push(prompt);
        if (follow && calls.length < 3)
          return {
            status: "ok",
            tokens: 10,
            text:
              calls.length === 1
                ? "Keep the earlier result private"
                : JSON.stringify({
                    action: "handoff",
                    employee: first.person(o, target.employee).name,
                    task: "Draft a separate enquiry",
                    criteria: "Ask for the date",
                    reason: "Next task",
                  }),
          };
        return calls.length === (follow ? 3 : 1)
          ? { status: "quota", tokens: 0, reset: Date.now() + 300000 }
          : {
              status: "ok",
              tokens: 10,
              text: JSON.stringify({ action: "finish", reason: "Reviewed" }),
            };
      },
      20,
      500000,
    );
  const first: OfficeService = new OfficeService(new Conversations(runner()));
  if (follow)
    first.c.r.team.apply(o, {
      kind: "ownerHire",
      name: "Martin",
      role: "Researcher",
    });
  first.start(o, {
    id,
    goal,
    limit,
    employee: follow
      ? first.c.people(o).find((x) => x.name === "Martin")!.id
      : target.employee,
    followUp: follow ? "Draft a separate enquiry" : undefined,
    due: "",
    recall: false,
  });
  for (let i = 0; i < (follow ? 3 : 1); i++)
    await first.advance(o, first.list(o)[0]);
  lab.db.close();
  lab = new Lab(path);
  const r = runner(),
    work = new OfficeService(new Conversations(r));
  const current = () => work.list(o)[0];
  let during = () => {};
  const desk = new LocalDesk(
    r,
    false,
    async (b, s) => {
      if (b) {
        sent.push(JSON.stringify(b));
        if (sent.length > 1) during();
      }
      return respond(b, s);
    },
    () => target,
  );
  const run = (x: unknown) =>
    desk.run(
      o,
      x,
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
  const req = {
    kind: "draft",
    ticket: pass.ticket,
    confirm: true,
    brief: pass.recoveries?.[0]?.brief ?? goal,
    recovery: { seal: pass.recoveries?.[0]?.seal, nonSensitive: true },
  };
  return {
    lab,
    id,
    work,
    current,
    pass,
    req,
    run,
    calls,
    sent,
    when: (cb: () => void) => {
      during = cb;
    },
  };
}
test("reopened quota project takes one approved local step without replay", async (t) => {
  const f = await setup(t);
  assert.equal(f.pass.recoveries?.length, 1);
  const answer = await f.run(f.req);
  assert.equal(answer.project, f.id, answer.reason);
  assert.equal(f.current().used, 2);
  assert.equal(f.current().ownerPause, "Review");
  assert.equal(f.current().receipts?.length, 2);
  assert.equal(f.calls.length, 1);
  assert.equal(f.sent.length, 2);
  assert.ok(f.sent[1].includes(f.req.brief));
  assert.ok(!f.sent[1].includes(f.id));
  await assert.rejects(f.run(f.req));
  f.lab.db.exec("UPDATE holds SET until_ms=0");
  await f.work.resume("studio");
  assert.equal(f.calls.length, 1);
  f.work.change("studio", {
    id: f.id,
    revision: f.current().revision,
    op: "continue",
    text: "Review the draft",
  });
  await f.work.resume("studio");
  assert.equal(f.current().state, "Ready", f.current().reason);
  assert.equal(f.current().used, 3);
  assert.equal(f.calls.length, 2);
});

test("no backup when review does not fit, stale consent or text substitution", async (t) => {
  const small = await setup(t, 2);
  assert.equal(small.pass.recoveries?.length, 0);
  for (const action of ["text", "pause", "lock"]) {
    const f = await setup(t);
    if (action === "pause")
      f.work.change("studio", {
        id: f.id,
        op: "pause",
        revision: f.current().revision,
      });
    if (action === "lock")
      f.work.c.r.settings.set("studio", target.employee, { effort: "medium" });
    await assert.rejects(
      f.run(
        action === "text"
          ? { ...f.req, brief: "Send a completely different note" }
          : f.req,
      ),
    );
    assert.equal(f.sent.length, 1);
  }
});
test("only the unfinished task crosses providers and completed work stays intact", async (t) => {
  const f = await setup(t, 5, true);
  const before = f.current().tickets[0];
  assert.equal(before.accepted, true, f.current().reason);
  assert.equal(f.pass.recoveries?.length, 1);
  assert.equal((await f.run(f.req)).project, f.id);
  assert.deepEqual(f.current().tickets[0], before);
  assert.ok(f.sent[1].includes("Draft a separate enquiry"));
  assert.ok(!f.sent[1].includes("earlier result private"));
  assert.equal(f.current().used, 4);
});
test("cancellation rejects late work, conflicting resume is blocked and no second backup starts", async (t) => {
  const f = await setup(t);
  let running = false,
    blocked = false;
  f.when(() => {
    const p = f.current();
    running = !!f.work.activeBackup("studio", p);
    try {
      f.work.change("studio", {
        op: "continue",
        id: p.id,
        revision: p.revision,
        text: "Run again",
      });
    } catch {
      blocked = true;
    }
    f.work.change("studio", { op: "cancel", id: p.id, revision: p.revision });
  });
  const results = await Promise.allSettled([f.run(f.req), f.run(f.req)]);
  assert.ok(running && blocked);
  assert.equal(results.filter((x) => x.status === "rejected").length, 1);
  assert.equal(f.current().state, "Canceled");
  assert.equal(f.current().used, 2);
  assert.equal(f.current().tickets[0].output, undefined);
  assert.equal(f.sent.length, 2);
});
test("failed reservation restores the original step and clean quota", async (t) => {
  const f = await setup(t);
  const before = f.current();
  f.lab.db.exec(
    "CREATE TRIGGER refuse BEFORE INSERT ON worker_claims BEGIN SELECT RAISE(ABORT,'reserve refused'); END",
  );
  await assert.rejects(f.run(f.req), /reserve refused/);
  assert.deepEqual(f.current(), before);
  assert.equal(f.work.view("studio").projects[0].quotaWait?.attempts, 1);
  assert.equal(f.sent.length, 1);
});

test("loss of reviewer authority after reservation never attaches the late local draft", async (t) => {
  const f = await setup(t);
  f.when(() =>
    f.work.c.r.settings.set("studio", "studio-manager", { effort: "high" }),
  );
  const reply = await f.run(f.req);
  assert.equal(reply.state, "failed");
  assert.equal(reply.deliveredBy, undefined);
  assert.equal(reply.project, undefined);
  assert.equal(f.current().state, "Needs input");
  assert.equal(f.current().used, 2);
  assert.equal(f.current().tickets[0].output, undefined);
  assert.equal(f.current().receipts?.at(-1)?.result, "Local backup stopped");
  assert.equal(f.work.activeBackup("studio", f.current()), undefined);
  assert.equal(f.calls.length, 1);
});

test("a backup cannot also start a second tracked project", async (t) => {
  const f = await setup(t);
  const before = f.current();
  await assert.rejects(
    f.run({
      ...f.req,
      handoff: {
        seal: f.pass.offer!.seal,
        nonSensitive: true,
        approveBoth: true,
        project: f.pass.tracking!.seal,
      },
    }),
  );
  assert.deepEqual(f.work.list("studio"), [before]);
  assert.equal(f.sent.length, 1);
});
