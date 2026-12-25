import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { randomUUID } from "node:crypto";
import {
  readFileSync,
  mkdtempSync,
  writeFileSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const previous = process.env.CODEX_HOME;
const home = mkdtempSync(join(tmpdir(), "cos-lock-"));
process.env.CODEX_HOME = home;
const file = join(home, "models_cache.json");
writeFileSync(
  file,
  JSON.stringify({
    models: [
      {
        slug: "fixture-model",
        visibility: "list",
        supported_reasoning_levels: [{ effort: "high" }, { effort: "low" }],
      },
    ],
  }),
);
function cleanup() {
  if (previous === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = previous;
  unlinkSync(file);
  rmdirSync(home);
}

import { after } from "node:test";
after(cleanup);
const person = "studio-researcher";
const settings = {
  model: "fixture-model",
  effort: "high",
  priority: "normal",
} as const;
const req = () => ({
  employee: person,
  event: randomUUID(),
  chain: ["codex" as const],
});
test("employee lock persists and protects overrides while accepting urgency", async (t) => {
  const path = join(home, "test.sqlite");
  let lab = new Lab(path);
  t.after(() => {
    lab.db.close();
    unlinkSync(path);
  });
  const b = new OfficeService(new Conversations(new Runner(lab)));
  const action = {
    kind: "defaults",
    person,
    settings,
    locked: true,
    settingsRevision: 0,
  };
  await assert.rejects(
    b.act("studio", { ...action, settings: { ...settings, model: "default" } }),
    /named model/,
  );
  await b.act("studio", action);
  await assert.rejects(
    b.act("studio", { ...action, locked: false }),
    /Reload Team/,
  );
  lab.db.close();
  lab = new Lab(path);
  const r = new Runner(lab, async () => ({
    status: "ok",
    tokens: 3,
    text: "done",
  }));
  assert.ok(r.settings.policy("studio", person).locked);
  assert.equal(r.settings.policy("cloud", person).locked, false);
  for (const override of [{ model: "default" }, { effort: "low" }] as const)
    await assert.rejects(
      r.run("studio", req(), false, undefined, false, override),
      /Team locks/,
    );
  const job = await r.run("studio", req(), false, undefined, false, {
    priority: "urgent",
  });
  assert.deepEqual(job.settings, { ...settings, priority: "urgent" });
  const other = new Runner(new Lab(":memory:"), async () => {
    throw Error("Unexpected AI call");
  });
  other.settings.saveProfile("studio", person, settings, true, 0);
  const original = readFileSync(file);
  writeFileSync(
    file,
    original.toString().replace("fixture-model", "another-model"),
  );
  await assert
    .rejects(other.run("studio", req()), /available Codex/)
    .finally(() => writeFileSync(file, original));
});
test("conflicting stage stays visible without consuming a run", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(lab, async () => {
    calls++;
    return { status: "ok", tokens: 1, text: "draft" };
  });
  r.settings.saveProfile("studio", person, settings, true, 0);
  const b = new OfficeService(new Conversations(r));
  b.start("studio", {
    goal: "Draft a brief",
    id: randomUUID(),
    employee: person,
    limit: 5,
    due: "",
    recall: false,
    settings: { priority: "urgent" },
    routing: {
      Assigned: { model: "default", effort: "low", priority: "high" },
    },
  });
  await b.resume();
  const p = b.view("studio").projects[0];
  assert.equal(p.state, "Needs input");
  assert.equal(p.effective.priority, "high");
  assert.match(p.modelConflict, /Team locks/);
  assert.equal(calls, 0);
});
test("paused runs cannot bypass a new lock", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(lab, async () => {
    calls++;
    return { status: "quota", tokens: 0 };
  });
  const q = req();
  assert.equal((await r.run("studio", q)).state, "Waiting for quota");
  lab.db.exec("DELETE FROM holds");
  r.settings.saveProfile("studio", person, settings, true, 0);
  await assert.rejects(r.run("studio", q, true), /Team locks/);
  assert.equal(calls, 1);
});
test("adding then removing a conflicting lock still cancels stale delivery", async () => {
  const lab = new Lab(":memory:");
  let finish!: () => void;
  const r = new Runner(
    lab,
    async () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({ status: "ok", tokens: 2, text: "Discard this result" });
      }),
  );
  const pending = r.run("studio", req());
  const s = new Runner(lab).settings;
  s.saveProfile("studio", person, settings, true, 0);
  s.saveProfile(
    "studio",
    person,
    settings,
    false,
    s.policy("studio", person).revision,
  );
  finish();
  const job = await pending;
  assert.equal(job.state, "Canceled");
  assert.ok(!JSON.stringify(job).includes("Discard this result"));
});
test("a compatible priority change preserves the original paused route receipt", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(lab, async () =>
    ++calls === 1
      ? { status: "quota", tokens: 0 }
      : { status: "ok", tokens: 1, text: "Recovered" },
  );
  const q = req();
  r.settings.saveProfile("studio", person, settings, true, 0);
  const original = await r.run("studio", q);
  lab.db.exec("DELETE FROM holds");
  r.settings.saveProfile(
    "studio",
    person,
    { ...settings, priority: "urgent" },
    true,
    original.routeRevision,
  );
  const resumed = await r.run("studio", q, true);
  assert.equal(resumed.routeRevision, original.routeRevision);
  assert.equal(resumed.settings?.priority, "normal");
  assert.equal(calls, 2);
});
test("a paused stage is retired once and its conflict remains in Work", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(lab, async () => {
    calls++;
    return { status: "quota", tokens: 0 };
  });
  const b = new OfficeService(new Conversations(r));
  b.start("studio", {
    goal: "Draft a brief",
    id: randomUUID(),
    employee: person,
    limit: 5,
    due: "",
    recall: false,
    settings: {},
  });
  await b.resume();
  const step = b.list("studio")[0].step;
  lab.db.exec("DELETE FROM holds");
  r.settings.saveProfile("studio", person, settings, true, 0);
  await b.resume();
  await b.resume();
  const p = b.view("studio").projects[0];
  assert.match(p.reason ?? "", /Team locks/);
  assert.notEqual(p.step, step);
  assert.equal(p.used, 1);
  assert.equal(calls, 1);
});
