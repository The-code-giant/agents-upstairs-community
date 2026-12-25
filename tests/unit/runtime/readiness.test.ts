import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner, testPrompt } from "../../../server/runtime/runner.ts";
import { Readiness } from "../../../server/runtime/readiness.ts";
import { serve } from "../../../server/http.ts";
import type { Invoke, probe } from "../../../server/runtime/cli.ts";
import { once } from "node:events";
const inspect: typeof probe = async (_e, _s, _r, observe) => {
  observe?.("login");
  observe?.("version", "codex-cli 0.169.0");
  return "ok";
};
const office = "studio",
  employee = "studio-researcher",
  valid = () => true;
const fixture = (
  answer: Invoke = async () => ({ status: "ok", text: "WAIT", tokens: 13 }),
) => {
  const lab = new Lab(":memory:");
  const calls: string[] = [];
  const r = new Runner(lab, async (...args) => {
    calls.push(args[1]);
    return answer(...args);
  });
  const desk = new Readiness(r, true, inspect);
  async function prepare() {
    const offer = await desk.act(office, { kind: "prepare", employee }, valid);
    assert.equal(offer.kind, "preview");
    return { kind: "run", ticket: offer.ticket, confirm: true };
  }
  return { lab, r, desk, prepare, calls };
};
test("readiness and preview cost zero, one approved test consumes normal allowance without publishing a reply", async (t) => {
  const { lab, r, desk, prepare, calls } = fixture();
  t.after(() => lab.db.close());
  await assert.rejects(prepare());
  assert.equal(desk.view(office)?.check, null);
  await desk.check();
  assert.equal(desk.view(office)?.check?.login, true);
  await assert.rejects(
    desk.act(office, { kind: "prepare", employee: "studio-manager" }, valid),
  );
  const grant = await prepare();
  assert.equal(r.usage().used, 0);
  assert.equal(calls.length, 0);
  await assert.rejects(desk.act("cloud", grant, valid));
  await assert.rejects(
    desk.act(office, { ...grant, prompt: "alternate" }, valid),
  );
  await assert.rejects(desk.act(office, { ...grant, confirm: false }, valid));
  const receipt = await desk.act(office, grant, valid);
  assert.deepEqual(receipt, {
    kind: "receipt",
    state: "Trial passed",
    tokens: 13,
  });
  await assert.rejects(desk.act(office, grant, valid));
  assert.deepEqual(calls, [testPrompt]);
  assert.equal(r.usage().reported, 13);
  assert.equal(r.list(office).officeUsage.people[0].sampleCount, 0);
  assert.equal(r.usage().used, 1);
  const job = r.list(office).jobs[0];
  assert.equal(job.output, undefined);
  assert.equal(job.attempts[0].delivery, undefined);
  assert.equal(desk.view(office)?.delivery, null);
  assert.equal(desk.view("cloud")?.trial, null);
  assert.equal(new Readiness(r, true, inspect).view(office)?.check, null);
  assert.throws(() => r.review(office, job.event, true, true));
  assert.equal(
    r.db.prepare("SELECT count(*) n FROM objective_trials").get()?.n,
    0,
  );
});
test("preview expires and freezes limits, employee settings, authority, probe and owner approval", async (t) => {
  for (const change of [
    "limits",
    "employee",
    "model",
    "expire",
    "scope",
    "probe",
    "decline",
    "pause",
  ]) {
    const { lab, r, desk, prepare, calls } = fixture();
    t.after(() => lab.db.close());
    await desk.check();
    const grant = await prepare();
    const now = Date.now;
    try {
      if (change === "expire") Date.now = () => now() + 130000;
      if (change === "scope") t.mock.method(r, "scope", () => "other");
      if (change === "probe") await desk.check();
      await assert.rejects(
        desk.act(office, grant, valid, async () => {
          if (change === "limits") r.limits(office, 2, 0);
          if (change === "employee")
            r.holds.change(r.holds.employee(office, employee).scope, true, 0);
          if (change === "model")
            r.settings.set(office, employee, { effort: "medium" });
          if (change === "pause") {
            r.holds.change(office, true, 0);
            r.holds.change(office, false, r.holds.state(office).revision);
          }
          return change !== "decline";
        }),
      );
      assert.equal(calls.length, 0, change);
    } finally {
      Date.now = now;
    }
  }
});
test("wrong or canceled answers and quota are bounded and never delivered or retried", async (t) => {
  for (const problem of ["wrong", "cancel", "quota", "timeout", "drift"]) {
    let live = true;
    const { lab, r, desk, prepare, calls } = fixture(async () => {
      if (problem === "cancel") live = false;
      if (problem === "drift")
        r.settings.set(office, employee, { effort: "medium" });
      if (problem === "quota" || problem === "timeout")
        return { status: problem };
      return {
        status: "ok",
        text: problem === "wrong" ? "UNEXPECTED_PRIVATE" : "WAIT",
        tokens: 7,
      };
    });
    t.after(() => lab.db.close());
    await desk.check();
    const grant = await prepare();
    const receipt = await desk.act(office, grant, () => live);
    assert.equal(receipt.kind, "receipt");
    assert.notEqual(receipt.state, "Trial passed");
    const j = r.list(office).jobs[0];
    assert.equal(j.output, undefined);
    assert(!JSON.stringify(j).includes("UNEXPECTED_PRIVATE"));
    assert(!r.resumable(j));
    assert.equal(
      r.usage().reserved,
      ["quota", "timeout"].includes(problem) ? 24000 : 0,
    );
    assert.equal(calls.length, 1);
  }
});
test("sample trial route requires owner and refuses execution even with owner session", async (t) => {
  const lab = new Lab(":memory:");
  const server = serve(
    lab,
    "fixture",
    "dist",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await server.drain();
    lab.db.close();
  });
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const origin = "http://127.0.0.1:" + addr.port;
  for (const owner of [false, true]) {
    const res = await fetch(origin + "/api/studio/codex-trial", {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        authorization: owner ? "Bearer fixture" : "",
      },
      body: JSON.stringify({ kind: "prepare", employee }),
    });
    assert.equal(res.status, owner ? 403 : 401);
  }
  assert.equal(lab.db.prepare("SELECT count(*) n FROM work").get()?.n, 0);
});
test("approval expiry after dispatch does not discard an authorized answer", async (t) => {
  const now = Date.now;
  let shift = 0;
  const { lab, desk, prepare } = fixture(
    async (_e, _p, _s, _settings, authorized) => {
      assert(authorized?.());
      shift += 2000;
      assert.equal(desk.view(office)?.check, null);
      return { status: "ok", text: "WAIT", tokens: 10 };
    },
  );
  t.after(() => lab.db.close());
  try {
    Date.now = () => now() + shift;
    await desk.check();
    shift = 480000;
    const grant = await prepare();
    shift += 119000;
    const receipt = await desk.act(office, grant, valid);
    assert.equal(receipt.kind, "receipt");
    assert.equal(receipt.state, "Trial passed");
  } finally {
    Date.now = now;
  }
});
test(
  "closing the trial request interrupts the running worker",
  { timeout: 3000 },
  async (t) => {
    let started!: () => void;
  const start = new Promise<void>((resolve) => { started = resolve; });
    const controller = new AbortController();
    const { lab, desk, prepare, r } = fixture(async (_e, _p, signal) => {
      started();
      await once(signal, "abort");
      return { status: "canceled" };
    });
    t.after(() => lab.db.close());
    await desk.check();
    const result = desk.act(
      office,
      await prepare(),
      valid,
      undefined,
      controller.signal,
    );
    await start;
    controller.abort();
    const receipt = await result;
    assert.equal(receipt.kind, "receipt");
    assert.notEqual(receipt.state, "Trial passed");
    assert.equal(r.usage().used, 1);
    await prepare();
  },
);
