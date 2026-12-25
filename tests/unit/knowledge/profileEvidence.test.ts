import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner, type Request } from "../../../server/runtime/runner";
const id = "studio-researcher";
const request: Request = { employee: id, event: "profile", chain: ["codex"] };
test("employee settings changes preserve job evidence and never attest simulation as CLI", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const r = new Runner(lab, async (_engine, _prompt, _signal, options) => {
    r.settings.set("studio", id, { effort: "high" });
    assert.equal(options?.effort, "medium");
    return { status: "ok", text: "Ready", tokens: 10 };
  });
  r.settings.set("studio", id, { effort: "medium" });
  const j = await r.run("studio", request);
  const read = (o = "studio") =>
    r.settings.evidence(o, { [id]: r.settings.get("studio", id) })[id];
  assert.equal(j.settings?.effort, "medium");
  assert.equal(read(), undefined);
  r.settings.set("studio", id, { effort: "medium", priority: "urgent" });
  assert.deepEqual(read(), { simulation: j.attempts[0].deliveredAt });
  assert.equal(read("cloud"), undefined);
  const original = r.scope();
  const rotate = t.mock.method(r, "scope", () => "changed");
  assert.equal(read(), undefined);
  rotate.mock.restore();
  assert.equal(r.scope(), original);
  assert.deepEqual(read(), { simulation: j.attempts[0].deliveredAt });
  const copy = await r.run("studio", request);
  assert.equal(copy.settings?.priority, "normal");
  assert.equal(copy.id, j.id);
  lab.db
    .prepare(
      "UPDATE work SET body=json_remove(body,'$.attempts[#-1].deliveredAt') WHERE id=?",
    )
    .run(j.id);
  assert.equal(read(), undefined);
});
test("resume validates frozen model despite changed defaults, refuses unsupported original, never records failed delivery", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let calls = 0;
  const r = new Runner(lab, async (_e, _p, _s, opts) => {
    calls++;
    assert.equal(opts?.effort, "high");
    return calls === 1
      ? { status: "quota", tokens: 0 }
      : { status: "ok", text: "", tokens: 0 };
  });
  r.settings.set("studio", id, { effort: "high" });
  const j = await r.run("studio", request);
  assert.equal(j.state, "Waiting for quota");
  lab.db.exec("DELETE FROM holds");
  const missing = { model: "removed-option", effort: "low" };
  lab.db.prepare("UPDATE run_defaults SET body=?").run(JSON.stringify(missing));
  const replace = (body: unknown) =>
    lab.db
      .prepare("UPDATE work SET body=? WHERE id=?")
      .run(JSON.stringify(body), j.id);
  replace({ ...j, settings: missing });
  await assert.rejects(r.run("studio", request, true), /available Codex/);
  assert.equal(calls, 1);
  replace(j);
  const resumed = await r.run("studio", request, true);
  assert.equal(calls, 2);
  assert.equal(resumed.state, "Stopped · invalid output");
  assert(!resumed.attempts.some((a) => a.delivery));
});
test("a changed adapter while drafting withholds the result and preserves the usage", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const r = new Runner(lab, async () => {
    t.mock.method(r, "scope", () => "new-policy");
    return { status: "ok", text: "withhold", tokens: 12 };
  });
  const job = await r.run("studio", request);
  assert.equal(job.state, "Canceled");
  assert.equal(job.output, undefined);
  assert.equal(r.usage().reported, 12);
  assert.equal(job.attempts[0].delivery, undefined);
});
test("a new declared connection refuses an existing paused job with no new attempts", async (t) => {
  const before = process.env.COMPANYOS_CODEX_ACCOUNT_REF;
  const lab = new Lab(":memory:");
  t.after(() => {
    if (before === undefined) delete process.env.COMPANYOS_CODEX_ACCOUNT_REF;
    else process.env.COMPANYOS_CODEX_ACCOUNT_REF = before;
    lab.db.close();
  });
  process.env.COMPANYOS_CODEX_ACCOUNT_REF =
    "11111111-1111-4111-8111-111111111111";
  const a = new Runner(lab);
  a.db.prepare("INSERT INTO holds VALUES('codex',?)").run(Date.now() + 100000);
  const job = await a.run("studio", request);
  assert.equal(job.attempts.length, 0);
  process.env.COMPANYOS_CODEX_ACCOUNT_REF =
    "22222222-2222-4222-8222-222222222222";
  const b = new Runner(lab);
  assert.notEqual(a.scope(), b.scope());
  assert.equal(b.list("studio").jobs[0].connectionChanged, true);
  await assert.rejects(b.run("studio", request, true), /connection/);
  assert.equal(b.usage().used, 0);
});
