import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { LocalDesk } from "../../../server/conversation/localDesk.ts";
import { Lab } from "../../../server/lab.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { invokeWith } from "../../../server/runtime/cli.ts";
import { catalog, validate } from "../../../server/runtime/runSettings.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { respond, target } from "../../fixtures/lmFixture.ts";
import { ollama, reply, serveOllama } from "../../fixtures/ollamaFixture.ts";

const office = "studio";
const { employee } = ollama;
const context = { office, employee };
const local = ({ model }: { model: string }) => /^(ollama|lmstudio)-/.test(model);
function configure(t: TestContext) {
  for (const key of ["COMPANYOS_OLLAMA", "COMPANYOS_LM_STUDIO"]) {
    const saved = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    });
  }
  process.env.COMPANYOS_OLLAMA = JSON.stringify({ studio: ollama });
}

test("only the chosen office and employee can select the current pin", (t) => {
  configure(t);
  const other = { office: "cloud", employee: "cloud-researcher" };
  process.env.COMPANYOS_LM_STUDIO = JSON.stringify({
    cloud: { ...target, employee: other.employee, model: "Team/" + "X".repeat(145) },
  });
  assert.deepEqual(catalog().filter(local), []);
  const [option] = catalog({ office }).filter(local);
  assert.match(option.model, /^ollama-example-3b-/);
  assert.deepEqual(option.efforts, ["low"]);
  assert.deepEqual(catalog(context).filter(local), [option]);
  const wrong = { office, employee: "studio-manager" };
  assert.deepEqual(catalog(wrong).filter(local), []);
  const [lm] = catalog(other).filter(local);
  assert.match(lm.model, /^lmstudio-team-/);
  assert.deepEqual(validate({ model: lm.model }, other), { model: lm.model });
  const choice = { model: option.model, effort: "low" };
  assert.deepEqual(validate(choice, context), choice);
  for (const scope of [undefined, { office }, wrong, other])
    assert.throws(() => validate(choice, scope));
  assert.throws(() => validate({ ...choice, effort: "high" }, context));
  process.env.COMPANYOS_OLLAMA = JSON.stringify({
    studio: { ...ollama, digest: "b".repeat(64) },
  });
  assert.throws(() => validate(choice, context));
});

test("reject untrusted, remote and ambiguous local configurations", (t) => {
  configure(t);
  for (const pin of [
    { ...ollama, endpoint: "https://model.example" },
    { ...ollama, trustedOffline: false },
    { ...ollama, digest: "missing" },
  ]) {
    process.env.COMPANYOS_OLLAMA = JSON.stringify({ studio: pin });
    assert.deepEqual(catalog(context).filter(local), []);
  }
  process.env.COMPANYOS_OLLAMA = JSON.stringify({ studio: ollama });
  process.env.COMPANYOS_LM_STUDIO = JSON.stringify({ studio: target });
  assert.deepEqual(catalog(context).filter(local), []);
  delete process.env.COMPANYOS_OLLAMA;
  for (const pin of [
    { ...target, host: "model.example" },
    { ...target, model: "https://model.example" },
  ]) {
    process.env.COMPANYOS_LM_STUDIO = JSON.stringify({ studio: pin });
    assert.deepEqual(catalog(context).filter(local), []);
  }
});

function fixture(t: TestContext, send = serveOllama) {
  configure(t);
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const calls = { cloud: 0, local: 0 };
  const r = new Runner(lab, async () => {
    calls.cloud++;
    return { status: "error" };
  });
  const localDesk = new LocalDesk(r, false, (body, signal) => {
    calls.local++;
    return send(body, signal);
  });
  const desk = new OfficeService(new Conversations(r), () => false, false, localDesk);
  const run = (input: unknown) =>
    localDesk.run(office, input, new AbortController().signal, () => true);
  return { r, desk, localDesk, run, calls };
}

test("only the draft flow offers a local choice and it works during cloud cooldowns", async (t) => {
  const { r, desk, localDesk, run, calls } = fixture(t);
  const view = desk.view(office);
  assert.deepEqual(view.models.filter(local), []);
  const option = view.draftBackup?.option;
  assert.ok(option);
  assert.deepEqual(option, catalog(context).find(local));
  assert.deepEqual(localDesk.status(office)?.option, option);
  const { model } = option;
  const settings = { model, effort: "low" } as const;
  assert.throws(() => r.settings.set(office, "studio-manager", settings));
  assert.throws(() => r.settings.saveProfile(office, employee, settings, true, 0));
  assert.throws(() => r.settings.saveProfile(office, employee, {}, false, 0, settings));
  await desk.act(office, { kind: "defaults", person: employee, settings });
  const hold = r.db.prepare("INSERT INTO holds VALUES(?,?)");
  const until = Date.now() + 60000;
  for (const pool of ["codex", "antigravity"]) hold.run(pool, until);
  assert.equal(r.poolFor(office, employee), "local");
  assert.equal(r.settings.get(office, employee, { model: undefined }).model, model);
  assert.equal(r.officePool(office), "local");
  assert.equal(r.admissionFor(office, employee).reason, "");
  assert.equal(r.admissionFor(office, "studio-manager").until, until);
  hold.run("local", until);
  for (const pool of ["local", "ollama", "lmstudio"])
    assert.match(r.admission(office, pool).reason, /local server/);
  r.db.exec("DELETE FROM holds WHERE engine='local'");
  r.limits(office, 2, 0);
  const check = await run({ kind: "check", model });
  const trial = await run({ kind: "trial", ticket: check.ticket, confirm: true });
  assert.equal(trial.state, "passed");
  assert.equal(trial.offer, undefined);
  const draft = {
    kind: "draft",
    ticket: trial.ticket,
    confirm: true,
    brief: "Draft a shipping note.",
  };
  assert.equal((await run(draft)).state, "draft");
  await assert.rejects(run(draft));
  assert.equal(r.usage().reported, 68);
  assert.equal(r.admissionFor(office, employee).slots, 0);
  assert.equal(calls.cloud, 0);

  const jobs = r.list(office).jobs;
  assert.equal(jobs.length, 2);
  for (const job of jobs) {
    assert.equal(job.assignedDefaults?.model, model);
    const [a] = job.attempts;
    assert.deepEqual([a.engine, a.path, a.quotaPool], ["ollama", "ollama", "local"]);
  }
  // An old Ollama receipt and a new one must count exactly once each.
  r.db.prepare("UPDATE work SET body=json_set(body,'$.attempts[0].quotaPool','ollama') WHERE id=?")
    .run(jobs[1].id);
  hold.run("local", until);
  assert.equal(r.list(office).officeUsage.accounts[0].until, until);
  hold.run("lmstudio", until + 1000);
  const { accounts } = r.list(office).officeUsage;
  assert.equal(accounts.length, 1);
  const [account] = accounts;
  assert.equal(account.provider, "Ollama");
  assert.equal(account.pool, "Local server");
  assert.equal(account.calls, 2);
  assert.equal(account.tokens, 68);
  assert.equal(account.until, until + 1000);
  assert.equal(r.admission(office, "ollama").until, account.until);
});

test("inapplicable aliases never clear the office cooldown or grant slots", async (t) => {
  const { r, desk, run, calls } = fixture(t);
  const manager = "studio-manager";
  const { model } = catalog(context).find(local)!;
  r.settings.set(office, employee, { model });
  const until = Date.now() + 60000;
  r.db.prepare("INSERT INTO holds VALUES('codex',?)").run(until);
  assert.equal(r.officePool(office), "local");
  for (const person of [manager, undefined])
    assert.equal(r.admissionFor(office, person, { model }).slots, 0);
  assert.equal(r.admissionFor(office, employee, { effort: "high" }).slots, 0);

  const blocked = async () => {
    assert.equal(r.poolFor(office, employee), "local");
    const result = r.admissionFor(office, employee);
    assert.equal(result.slots, 0);
    assert.ok(result.reason);
    assert.equal(r.officePool(office), "codex");
    assert.equal(r.officeAdmission(office).until, until);
    assert.equal(r.officeAdmission(office).slots, 0);
    assert.equal(desk.view(office).draftBackup?.option, undefined);
    await assert.rejects(run({ kind: "check" }));
    await assert.rejects(desk.act(office, { kind: "defaults", person: employee, settings: { model } }));
  };
  const hold = r.holds.employee(office, employee);
  r.holds.change(hold.scope, true, hold.revision);
  await blocked();
  r.holds.change(hold.scope, false, r.holds.employee(office, employee).revision);
  assert.equal(r.officePool(office), "local");
  delete process.env.COMPANYOS_OLLAMA;
  await blocked();
  process.env.COMPANYOS_OLLAMA = JSON.stringify({ studio: { ...ollama, digest: "b".repeat(64) } });
  await blocked();
  process.env.COMPANYOS_OLLAMA = JSON.stringify({ studio: { ...ollama, employee: manager } });
  await blocked();
  const pin = catalog({ office, employee: manager }).find(local)!;
  assert.throws(() => r.settings.set(office, manager, { model: pin.model }));
  assert.equal(r.admissionFor(office, manager, { model: pin.model }).slots, 0);
  assert.deepEqual(calls, { local: 0, cloud: 0 });
});

test("an absent or disabled local desk cannot save or admit a configured pin", async (t) => {
  const { r, desk } = fixture(t);
  const { model } = catalog(context).find(local)!;
  const action = { kind: "defaults", person: employee, settings: { model } };
  const missing = new OfficeService(new Conversations(r));
  await assert.rejects(missing.act(office, action));
  await desk.act(office, action);
  const disabled = new LocalDesk(r, true, serveOllama);
  const service = new OfficeService(new Conversations(r), () => false, false, disabled);
  assert.equal(service.view(office).draftBackup, null);
  await assert.rejects(service.act(office, { ...action,
    settingsRevision: r.settings.policy(office, employee).revision }));
  assert.equal(r.admissionFor(office, employee).slots, 0);
  assert.throws(() => r.settings.set(office, employee, { model }));
});

test("a replacement pin cannot replace a saved choice, but cloud defaults allow a one-off draft", async (t) => {
  const { r, desk, run, calls } = fixture(t, respond);
  const { model } = catalog(context).find(local)!;
  r.settings.set(office, employee, { model });
  delete process.env.COMPANYOS_OLLAMA;
  process.env.COMPANYOS_LM_STUDIO = JSON.stringify({ studio: target });
  const next = catalog(context).find(local)!;
  await assert.rejects(run({ kind: "check", model: next.model }), /saved local model/);
  r.settings.set(office, employee, { effort: "medium" });
  await assert.rejects(run({ kind: "check", model }));
  assert.equal(calls.local, 0);
  assert.deepEqual(desk.view(office).draftBackup?.option, next);
  const check = await run({ kind: "check" });
  const trial = await run({ kind: "trial", ticket: check.ticket, confirm: true });
  assert.equal(trial.state, "passed");
  const draft = { kind: "draft", ticket: trial.ticket, brief: "Draft a shipping note." };
  await assert.rejects(run(draft));
  assert.equal((await run({ ...draft, confirm: true })).state, "draft");
  assert.equal(r.settings.get(office, employee).model, "default");
  const [job] = r.list(office).jobs;
  assert.equal(job.assignedDefaults?.effort, "medium");
  assert.equal(job.attempts[0].engine, "lmstudio");
  assert.equal(job.attempts[0].quotaPool, "local");
  assert.equal(calls.cloud, 0);
});

test("a failed local generation reserves unreported usage across offices without a cloud retry", async (t) => {
  const { r, run, calls } = fixture(t, async (body, signal) =>
    body && JSON.stringify(body).includes("uncertainty")
      ? { ...reply(true), eval_count: undefined } : serveOllama(body, signal));
  const check = await run({ kind: "check" });
  const trial = await run({ kind: "trial", ticket: check.ticket, confirm: true });
  assert.equal(trial.state, "passed");
  const failed = await run({
    kind: "draft", ticket: trial.ticket, confirm: true, brief: "Draft a shipping note.",
  });
  assert.equal(failed.state, "failed");
  assert.equal(calls.cloud, 0);
  assert.equal(r.usage().used, 2);
  assert.equal(r.usage().reported, 34);
  assert.equal(r.usage().reserved, 24000);
  assert.equal(r.list(office).officeUsage.accounts[0].reserved, 24000);
  assert.equal(r.admission("cloud", "codex").slots, 0);
});

test("stale or unsupported local selections never probe a cloud provider", async (t) => {
  configure(t);
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let calls = 0;
  const invoke = invokeWith(async () => {
    calls++;
    return { code: 1, out: "", err: "" };
  });
  const r = new Runner(lab, invoke);
  new LocalDesk(r, false, serveOllama);
  const { model } = catalog(context).find(local)!;
  const request = { employee, event: "generic", chain: ["codex" as const] };
  r.settings.set(office, employee, { model });
  await assert.rejects(r.run(office, request), /confirmed draft/);
  delete process.env.COMPANYOS_OLLAMA;
  await assert.rejects(r.run(office, request), /confirmed draft/);

  r.settings.set(office, employee, {});
  r.db.prepare("INSERT INTO holds VALUES('codex',?)").run(Date.now() + 60000);
  assert.equal((await r.run(office, request)).state, "Waiting for quota");
  r.db.exec("DELETE FROM holds WHERE engine='codex'");
  process.env.COMPANYOS_OLLAMA = JSON.stringify({ studio: ollama });
  r.settings.set(office, employee, { model });
  await assert.rejects(r.run(office, request, true), /confirmed researcher draft/);
  for (const slug of [model, "lmstudio-removed"]) {
    assert.equal(r.poolForModel(slug), "local");
    const result = await invoke("codex", "Draft", new AbortController().signal, {
      model: slug,
    });
    assert.equal(result.status, "unsafe");
  }
  assert.equal(calls, 0);
  assert.equal(r.usage().used, 0);
});
