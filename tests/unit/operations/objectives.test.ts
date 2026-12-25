import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Vault } from "../../../server/workspace/vault.ts";
import { objectivePreview } from "../../../server/operations/objectiveRoutes.ts";
import { buildPlan } from "../../../server/operations/objectives.ts";
import { serve } from "../../../server/http.ts";
const opt = {
  goal: "Draft a concise plan for the invoice project.",
  employee: "studio-researcher",
  recall: true,
  skills: true,
  approved: true,
};
const output = {
  deliverable: "Start with a walkthrough of intake.",
  nextStep: "Map each exception.",
  uncertainty: "Volume unknown.",
  lesson: "Look for repeated approvals.",
};
test("Codex plans scope references, deduplicate executions and learn only with approval", async () => {
  const lab = new Lab(":memory:");
  const server = serve(lab);
  const vault = new Vault(lab);
  for (const office of ["cloud", "studio"] as const)
    vault.handle(office, {
      kind: "save",
      draft: { source: office, text: office + " invoice evidence" },
    });
  let calls = 0;
  const r = new Runner(lab, async (engine, prompt) => {
    calls++;
    assert.equal(engine, "codex");
    assert.match(prompt, /studio invoice/);
    assert.doesNotMatch(prompt, /cloud invoice/);
    return { status: "ok", tokens: 35, text: JSON.stringify(output) };
  });
  const plan = buildPlan(r, "studio", opt);
  assert.equal(calls, 0);
  assert.throws(() => buildPlan(r, "cloud", opt));
  assert.throws(() =>
    buildPlan(r, "studio", { ...opt, goal: "Never store this password=bad" }),
  );
  const go = () =>
    r.run(
      "studio",
      { event: plan.event, employee: opt.employee, chain: ["codex"] },
      false,
      plan,
    );
  const res = await go();
  await go();
  assert.equal(calls, 1);
  assert.equal(res.answer?.lesson, output.lesson);
  assert.equal(buildPlan(r, "studio", opt).digest, plan.digest);
  r.review("studio", res.event, true, true);
  assert.match(buildPlan(r, "studio", opt).prompt, /repeated approvals/);
  r.forgetLesson("studio", res.event);
  assert.equal(buildPlan(r, "studio", opt).digest, plan.digest);
  server.close();
});
test("recheck after changed references and reject unapproved requests before launching a CLI", async () => {
  const lab = new Lab(":memory:");
  let approvals = 0;
  const s = serve(
    lab,
    "owner",
    "dist",
    () => false,
    async () => {
      approvals++;
      return false;
    },
  );
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  try {
    const addr = s.address();
    if (!addr || typeof addr === "string") throw Error();
    const origin = "http://127.0.0.1:" + addr.port;
    const send = (more: object) =>
      fetch(origin + "/api/studio/crew", {
        method: "POST",
        headers: {
          authorization: "Bearer owner",
          "content-type": "application/json",
          origin,
        },
        body: JSON.stringify({ spec: opt, ...more }),
      });
    const { digest } = await (await send({ kind: "previewGoal" })).json();
    assert.equal((await send({ kind: "executeGoal", digest })).status, 409);
    assert.equal(
      (await send({ kind: "executeGoal", digest, confirm: true })).status,
      409,
    );
    new Vault(lab).handle("studio", {
      kind: "save",
      draft: { source: "note", text: "Invoice data" },
    });
    assert.equal(
      (await send({ kind: "executeGoal", digest, confirm: true })).status,
      409,
    );
    assert.equal(approvals, 1);
    assert.equal(new Runner(lab).list("studio").used, 0);
  } finally {
    s.close();
  }
});
test("quota recovery restores scoped options, holds through cooldown and reuses one receipt", async () => {
  const lab = new Lab(":memory:");
  const server = serve(lab);
  let calls = 0;
  const runner = new Runner(lab, async () =>
    ++calls === 1
      ? { status: "quota", tokens: 5 }
      : { status: "ok", tokens: 40, text: JSON.stringify(output) },
  );
  const plan = buildPlan(runner, "studio", opt);
  const req = {
    employee: opt.employee,
    event: plan.event,
    chain: ["codex"] as "codex"[],
  };
  const first = await runner.run("studio", req, false, plan);
  assert.equal(first.state, "Waiting for quota");
  const saved = runner.list("studio").jobs[0];
  const rebuilt = buildPlan(runner, "studio", {
    goal: saved.goal,
    employee: saved.employee,
    ...saved.options,
  });
  assert.equal(rebuilt.digest, first.checkpoint);
  await runner.run("studio", req, true, rebuilt);
  assert.equal(calls, 1);
  lab.db.exec("UPDATE holds SET until_ms=0");
  const done = await runner.run("studio", req, true, rebuilt);
  assert.equal(done.id, first.id);
  assert.equal(done.state, "Awaiting review");
  assert.equal(calls, 2);
  assert.equal(runner.list("studio").jobs.length, 1);
  server.close();
});

test("an interrupted objective requires a fresh approval per attempt and keeps assigned defaults", async (t) => {
  const lab = new Lab(":memory:");
  const server = serve(lab);
  t.after(() => {
    server.close();
    lab.db.close();
  });
  let calls = 0;
  const r = new Runner(lab, async () => {
    calls++;
    return { status: "quota", tokens: 3 };
  });
  const p = buildPlan(r, "studio", opt);
  const request = {
    employee: opt.employee,
    event: p.event,
    chain: ["codex"] as "codex"[],
  };
  const preview = () => objectivePreview(r, "studio", p);
  const run = (digest: string, resume = true) =>
    r.run("studio", request, resume, p, false, undefined, undefined, digest);
  const original = preview();
  const first = await run(original.digest, false);
  assert.equal(first.state, "Waiting for quota");
  assert.equal(calls, 1);
  lab.db.exec("DELETE FROM holds");
  const second = preview();
  assert.notEqual(second.digest, original.digest);
  assert.equal(second.route.resume?.attempts, 1);
  await assert.rejects(run(original.digest), /changed/);
  r.settings.set("studio", opt.employee, { priority: "high" });
  const changed = preview();
  assert.equal(changed.route.resume?.current.priority, "high");
  assert.equal(changed.route.resume?.saved?.priority, "normal");
  assert.equal(changed.route.settings.priority, "normal");
  await assert.rejects(run(second.digest), /changed/);
  assert.equal(calls, 1);
  const outcomes = await Promise.allSettled([
    run(changed.digest),
    run(changed.digest),
  ]);
  assert.equal(outcomes.filter((o) => o.status === "fulfilled").length, 1);
  assert.equal(calls, 2);
  assert.equal(r.list("studio").jobs.length, 1);
  await assert.rejects(run(changed.digest), /changed/);
});

test("a modified assigned profile cannot become a new resumable checkpoint", async (t) => {
  const lab = new Lab(":memory:");
  const server = serve(lab);
  t.after(() => {
    server.close();
    lab.db.close();
  });
  let calls = 0;
  const r = new Runner(lab, async () => {
    calls++;
    return { status: "quota", tokens: 7 };
  });
  const p = buildPlan(r, "studio", opt);
  const request = {
    employee: opt.employee,
    event: p.event,
    chain: ["codex"] as "codex"[],
  };
  const first = await r.run("studio", request, false, p);
  assert.equal(first.state, "Waiting for quota");
  assert(r.workers.matchesCheckpoint(first));
  lab.db.exec(
    "DELETE FROM holds; UPDATE work SET body=json_set(body,'$.assignedDefaults.priority','urgent')",
  );
  assert.match(
    objectivePreview(r, "studio", p).route.blocked,
    /checkpoint changed/,
  );
  await assert.rejects(r.run("studio", request, true, p), /checkpoint changed/);
  assert.equal(calls, 1);
});
