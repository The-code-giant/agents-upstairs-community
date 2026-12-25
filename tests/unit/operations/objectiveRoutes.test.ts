import test, { after } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner, type Job } from "../../../server/runtime/runner.ts";
import { buildPlan } from "../../../server/operations/objectives.ts";
import {
  comparison,
  objectivePreview,
  recordTrial,
  verdict,
} from "../../../server/operations/objectiveRoutes.ts";
import { Vault } from "../../../server/workspace/vault.ts";
import { serve } from "../../../server/http.ts";
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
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

after(cleanup);
const employee = "studio-researcher",
  o = "studio";
const primary = { model: "fixture-model", effort: "high" } as const;
const alt = { ...primary, effort: "low" } as const;
const spec = {
  employee,
  goal: "Draft two discovery questions.",
  recall: false,
  skills: false,
  approved: false,
};
const answer = {
  deliverable: "What is your timeline?",
  nextStep: "Review these questions.",
  uncertainty: "Unconfirmed",
  lesson: "Write precise questions.",
};
function history(
  r: Runner,
  n = 5,
  group: "short" | "long" | "referenced" = "short",
) {
  const trials: Job[] = [];
  for (const [settings, tokens] of [
    [primary, 200],
    [alt, 100],
  ] as const)
    for (let i = 0; i < n; i++) {
      const event =
        "task-" + (group === "short" ? "" : group) + settings.effort + i;
      const j = {
        id: event,
        event,
        office: o,
        employee,
        settings,
        goal: group === "short" ? spec.goal : "a".repeat(401),
        connectionScope: r.scope(),
        answer,
        chain: ["codex"],
        state: "Awaiting review",
        sources: group === "referenced" ? ["Reviewed lesson A"] : [],
        version: 1,
        created: Date.now(),
        checkpoint: event,
        attempts: [
          {
            at: Date.now(),
            engine: "codex",
            delivery: "codex-cli",
            path: "codex-cli",
            status: "ok",
            deliveredAt: Date.now(),
            tokens,
            usage: {
              input: tokens - 10,
              output: 10,
              cacheRead: 0,
              cacheCreation: 0,
            },
          },
        ],
      } as Job;
      trials.push(j);
      recordTrial(r.db, j);
      verdict(r.db, j, i !== 0);
    }
  return trials;
}
function setup() {
  const lab = new Lab(":memory:");
  serve(lab).close();
  const calls: string[] = [];
  const r = new Runner(lab, async (_e, _p, _s, settings) => {
    calls.push(settings!.effort!);
    return { status: "ok", tokens: 105, text: JSON.stringify(answer) };
  });
  const p = buildPlan(r, o, spec);
  r.settings.saveProfile(o, employee, primary, false, 0, alt);
  const preview = () => objectivePreview(r, o, p);
  const go = (digest: string) =>
    r.run(
      o,
      { employee, event: p.event, chain: ["codex"] },
      false,
      p,
      false,
      undefined,
      undefined,
      digest,
    );
  return { r, p, preview, go, calls };
}
test("an approved alternative needs enough reviews and a fresh exact approval", async () => {
  const { r, preview, go, calls } = setup();
  history(r, 4);
  const first = preview();
  assert.equal(first.route.alternate, false);
  history(r);
  const next = preview();
  assert.equal(next.route.alternate, true);
  assert.equal(first.event, next.event);
  await assert.rejects(go(first.digest), /changed/);
  const job = await go(next.digest);
  assert.equal(job.alternate, true);
  assert.equal(job.state, "Awaiting review");
  assert.equal(preview().route.settings.effort, "low");
  r.review(o, job.event, true);
  await go(preview().digest);
  assert.deepEqual(calls, ["low"]);
  assert.equal(preview().route.history.other?.reviews, 5);
  assert.equal(
    comparison(r.db, "cloud", employee, primary, r.scope()).base.reviews,
    0,
  );
  assert.equal(
    comparison(r.db, o, "other", primary, r.scope()).base.reviews,
    0,
  );
});
test("long or referenced briefs, old reviews and worse outcomes do not qualify", () => {
  const { r, preview } = setup();
  history(r);
  new Vault(r.lab).handle(o, {
    kind: "save",
    draft: { source: "source", text: "discovery questions qualify a customer" },
  });
  for (const extra of [{ goal: "a".repeat(401) }, { recall: true }]) {
    const plan = buildPlan(r, o, { ...spec, ...extra });
    if ("recall" in extra) assert.ok(plan.sources.length);
    assert.equal(objectivePreview(r, o, plan).route.alternate, false);
  }
  r.db.exec("UPDATE objective_trials SET accepted=0 WHERE event='task-low1'");
  assert.equal(preview().route.alternate, false);
  r.db.exec(
    "UPDATE objective_trials SET accepted=1,tokens=250 WHERE effort='low'",
  );
  assert.equal(preview().route.alternate, false);
  r.db.exec("UPDATE objective_trials SET stamp=1,tokens=20 WHERE effort='low'");
  assert.equal(preview().route.history.other!.reviews, 0);
});
test("fixed locks, invalid alternatives and owner revocation before admission", async () => {
  const { r, preview, go, calls } = setup();
  history(r);
  const first = preview();
  const revision = first.route.revision;
  for (const choice of [
    primary,
    { model: "default", effort: "low" },
    { ...alt, priority: "urgent" },
  ])
    assert.throws(() =>
      r.settings.saveProfile(o, employee, primary, false, revision, choice),
    );
  assert.throws(() =>
    r.settings.saveProfile(o, employee, primary, true, revision, alt),
  );
  r.settings.saveProfile(o, employee, primary, true, revision);
  await assert.rejects(go(first.digest));
  assert.equal(preview().route.alternate, false);
  await go(preview().digest);
  assert.deepEqual(calls, ["high"]);
});
test("revoking an alternate before delivery discards the reply", async () => {
  const { r, preview, go } = setup();
  history(r);
  const first = preview();
  const pending = go(first.digest);
  r.settings.saveProfile(o, employee, primary, false, first.route.revision);
  const job = await pending;
  assert.equal(job.state, "Canceled");
  assert.equal(job.answer, undefined);
});
test("paused objectives retain route and stop on revoked consent", async () => {
  const { r, p, preview } = setup();
  history(r);
  const q = new Runner(r.lab, async () => ({ status: "quota", tokens: 0 }));
  const run = (resume = false) =>
    q.run(
      o,
      { employee, event: p.event, chain: ["codex"] },
      resume,
      p,
      false,
      undefined,
      undefined,
      preview().digest,
    );
  assert.equal((await run()).state, "Waiting for quota");
  q.db.exec("DELETE FROM holds");
  assert.equal(preview().route.settings.effort, "low");
  q.settings.saveProfile(o, employee, primary, false, preview().route.revision);
  assert.ok(preview().route.blocked);
  await assert.rejects(run(true));
});
test("changing settings while native confirmation is open stops execution", async () => {
  const { r } = setup();
  let calls = 0;
  const s = serve(
    r.lab,
    "owner",
    "dist",
    undefined,
    async (info) => {
      assert.match(info, /fixture-model/);
      r.settings.saveProfile(
        o,
        employee,
        primary,
        true,
        r.settings.policy(o, employee).revision,
      );
      return true;
    },
    undefined,
    async () => {
      calls++;
      throw Error("Unexpected call");
    },
  );
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  try {
    const a = s.address();
    assert(a && typeof a === "object");
    const origin = "http://127.0.0.1:" + a.port;
    const send = (kind: string, digest?: string) =>
      fetch(origin + "/api/studio/crew", {
        method: "POST",
        headers: {
          origin,
          authorization: "Bearer owner",
          "content-type": "application/json",
        },
        body: JSON.stringify({ kind, spec, digest, confirm: true }),
      });
    const { digest } = await (await send("previewGoal")).json();
    assert.equal((await send("executeGoal", digest)).status, 409);
    assert.equal(calls, 0);
  } finally {
    s.close();
  }
});
import processes from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
test("cold start through mocked CLI transport and owner review, with no seeded trials", async (t) => {
  const { r } = setup();
  const keys = ["PATH", "OPENAI_API_KEY", "CODEX_API_KEY"];
  const saved = keys.map((k) => process.env[k]);
  for (const k of keys) delete process.env[k];
  process.env.PATH = home;
  const calls: string[] = [];
  const mock = t.mock.method(
    processes,
    "spawn",
    (command: string, args: string[]) => {
      assert.equal(command, "codex");
      const proc = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      });
      queueMicrotask(() => {
        const low = args.includes('model_reasoning_effort="low"');
        if (args[0] === "exec") calls.push(low ? "low" : "high");
        const out =
          args[0] === "login"
            ? "Logged in using ChatGPT"
            : args[0] === "--version"
              ? "codex-cli 0.169.0"
              : args[0] === "features"
                ? args
                    .filter((_, i) => args[i - 1] === "--disable")
                    .map((f) => f + " stable false")
                    .join("\n")
                : [
                    {
                      type: "item.completed",
                      item: {
                        type: "agent_message",
                        text: JSON.stringify(answer),
                      },
                    },
                    {
                      type: "turn.completed",
                      usage: {
                        input_tokens: low ? 90 : 190,
                        output_tokens: 10,
                      },
                    },
                  ]
                    .map((e) => JSON.stringify(e))
                    .join("\n");
        proc.stdout.end(out + "\n");
        proc.emit("close", 0);
      });
      return proc;
    },
  );
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
    keys.forEach((k, i) => {
      if (saved[i] === undefined) delete process.env[k];
      else process.env[k] = saved[i];
    });
  });
  const real = new Runner(r.lab, undefined, 30, 900000);
  real.db.exec("INSERT OR REPLACE INTO limit_controls VALUES('studio',0,1)");
  for (let i = 0; i < 10; i++) {
    const plan = buildPlan(real, o, {
      ...spec,
      goal: "Draft two questions about item " + i,
    });
    const selection = i % 2 ? "alternative" : "primary";
    const view = objectivePreview(real, o, plan, selection);
    const go = (choice: typeof selection) =>
      real.run(
        o,
        { employee, event: plan.event, chain: ["codex"] },
        false,
        plan,
        false,
        undefined,
        undefined,
        view.digest,
        choice,
      );
    await assert.rejects(go(i % 2 ? "primary" : "alternative"));
    const job = await go(selection);
    assert.equal(job.state, "Awaiting review");
    real.review(o, job.event, true, i === 0);
  }
  assert.equal(calls.length, 10);
  assert.equal(calls.filter((v) => v === "low").length, 5);
  const p = buildPlan(real, o, spec);
  const view = objectivePreview(real, o, p);
  assert.equal(view.route.history.base.reviews, 5);
  assert.equal(view.route.history.other?.reviews, 5);
  assert.ok(view.route.alternate);
  assert.equal(
    objectivePreview(real, o, p, "primary").route.settings.effort,
    "high",
  );
  const withLesson = buildPlan(real, o, { ...spec, approved: true });
  assert.match(
    objectivePreview(real, o, withLesson).route.reason,
    /Approved lessons/,
  );
  assert.ok(objectivePreview(real, o, withLesson, "alternative").route.blocked);
});
test("changing connection blocks approval, prior reviews and paused work before first call", async (t) => {
  const { r, preview, go, calls, p } = setup();
  t.after(() => r.db.close());
  history(r);
  const old = preview();
  assert(old.route.alternate);
  const change = t.mock.method(r, "scope", () => "different");
  const changed = preview();
  assert.equal(changed.route.history.base.reviews, 0);
  assert.equal(changed.route.alternate, false);
  assert.notEqual(old.digest, changed.digest);
  await assert.rejects(go(old.digest), /changed/);
  change.mock.restore();
  r.db.prepare("INSERT INTO holds VALUES('codex',?)").run(Date.now() + 100000);
  const paused = await go(old.digest);
  assert.equal(paused.state, "Waiting for quota");
  assert.equal(paused.attempts.length, 0);
  const next = new Runner(r.lab, async () => {
    calls.push("unexpected");
    return { status: "error" };
  });
  t.mock.method(next, "scope", () => "changed-again");
  r.db.exec("DELETE FROM holds");
  assert.match(objectivePreview(next, o, p).route.blocked, /connection/);
  assert(next.list(o).jobs[0].connectionChanged);
  await assert.rejects(
    next.run(o, { employee, event: p.event, chain: ["codex"] }, true, p),
    /connection/,
  );
  assert.deepEqual(calls, []);
  assert.equal(preview().route.blocked, "");
});
test("legacy reviews and delivery dates remain stored but cannot establish current capability", async (t) => {
  const { r, preview } = setup();
  t.after(() => r.db.close());
  history(r);
  assert(preview().route.history.enough);
  r.db.exec("DELETE FROM trial_scope");
  assert.equal(preview().route.history.base.reviews, 0);
  assert.equal(
    r.db.prepare("SELECT count(*) n FROM objective_trials").get()?.n,
    10,
  );
});
test("a new approval can replace a paused brief exactly once, keeping receipts and wording", async (t) => {
  const { r, p, calls, go, preview } = setup();
  t.after(() => r.db.close());
  r.db.prepare("INSERT INTO holds VALUES('codex',?)").run(Date.now() + 90000);
  const first = await go(preview().digest);
  const rotated = t.mock.method(r, "scope", () => "new-account");
  r.db.exec("DELETE FROM holds");
  const requested = { ...spec, replace: first.event };
  const plan = buildPlan(r, o, requested);
  assert.equal(plan.prompt, p.prompt);
  assert.notEqual(plan.event, first.event);
  assert.equal(r.list(o).jobs[0].state, "Waiting for quota");
  const view = objectivePreview(r, o, plan);
  const send = (digest: string) =>
    r.run(
      o,
      { employee, event: plan.event, chain: ["codex"] },
      false,
      plan,
      false,
      undefined,
      undefined,
      digest,
    );
  await assert.rejects(send("old-digest"));
  assert.equal(r.list(o).jobs[0].state, "Waiting for quota");
  const replacement = await send(view.digest);
  assert.equal(replacement.state, "Awaiting review");
  assert.throws(() => buildPlan(r, o, requested), /changed/);
  assert.equal(buildPlan(r, o, spec).event, replacement.event);
  assert.equal(r.list(o).jobs[1].state, "Replaced by " + replacement.event);
  rotated.mock.restore();
  const old = await r.run(
    o,
    { employee, event: p.event, chain: ["codex"] },
    true,
    p,
  );
  assert.match(old.state, /Replaced/);
  assert.equal(calls.length, 1);
});

test("short, long and referenced objectives require separate opt-in and reviews", async () => {
  const { r, p, preview, calls } = setup();
  history(r);
  const long = buildPlan(r, o, { ...spec, goal: "x".repeat(401) });
  const referenced = { ...long, sources: ["Reviewed lesson A"] };
  assert(!objectivePreview(r, o, long).route.selectable);
  assert(!objectivePreview(r, o, referenced).route.selectable);
  const revision = preview().route.revision;
  r.settings.saveProfile(o, employee, primary, false, revision, alt, {
    long: alt,
    referenced: alt,
  });
  for (const n of [400, 401, 1500, 1501]) {
    for (const sources of [[], ["note"], ["skill"], ["Reviewed lesson A"]]) {
      const plan = { ...p, goal: "x".repeat(n), sources };
      if (n > 1500) {
        assert.throws(() => objectivePreview(r, o, plan));
        continue;
      }
      const route = objectivePreview(r, o, plan).route;
      const category = sources.length
        ? "referenced"
        : n > 400
          ? "long"
          : "short";
      assert.equal(route.history.category, category);
      assert.equal(route.alternate, category === "short");
      assert.equal(route.history.base.reviews, category === "short" ? 5 : 0);
      assert(route.selectable);
    }
  }
  history(r, 5, "long");
  const longOffer = objectivePreview(r, o, long);
  assert(longOffer.route.alternate);
  assert(!objectivePreview(r, o, referenced).route.alternate);
  history(r, 5, "referenced");
  assert(objectivePreview(r, o, referenced).route.alternate);
  assert.equal(objectivePreview(r, o, long).digest, longOffer.digest);
  assert.equal(calls.length, 0);
  const job = await r.run(
    o,
    { employee, event: long.event, chain: ["codex"] },
    false,
    long,
    false,
    undefined,
    undefined,
    longOffer.digest,
  );
  assert.equal(job.objectiveKind, "long");
  assert.equal(job.state, "Awaiting review");
  assert.deepEqual(calls, ["low"]);
  r.review(o, job.event, true);
  assert.equal(
    r.list(o).jobs.find((j) => j.event === long.event)?.integrity,
    "verified",
  );
});
test("reference approvals cannot authorize changed scope or bypass an employee lock", async () => {
  const { r, calls } = setup();
  const revision = r.settings.policy(o, employee).revision;
  for (const invalid of [
    { long: primary },
    { referenced: { ...alt, priority: "urgent" } },
    { other: alt },
  ]) {
    assert.throws(() =>
      r.settings.saveProfile(
        o,
        employee,
        primary,
        false,
        revision,
        null,
        invalid,
      ),
    );
  }
  assert.throws(() =>
    r.settings.saveProfile(o, employee, primary, true, revision, null, {
      long: alt,
    }),
  );
  r.settings.saveProfile(o, employee, primary, false, revision, null, {
    referenced: alt,
  });
  new Vault(r.lab).handle(o, {
    kind: "save",
    draft: { source: "source", text: "discovery questions qualify a customer" },
  });
  const plan = buildPlan(r, o, { ...spec, recall: true });
  assert(plan.sources.length);
  const view = objectivePreview(r, o, plan, "alternative");
  assert.equal(view.route.settings.effort, "low");
  assert(!view.route.blocked);
  const go = () =>
    r.run(
      o,
      { employee, event: plan.event, chain: ["codex"] },
      false,
      plan,
      false,
      undefined,
      undefined,
      view.digest,
      "alternative",
    );
  r.settings.saveProfile(o, employee, primary, true, view.route.revision);
  await assert.rejects(go());
  assert.equal(calls.length, 0);
  assert(!objectivePreview(r, o, plan).route.selectable);
});
test("legacy evidence survives category migration only as short history", async () => {
  const { r, preview } = setup();
  const pending = history(r)[0];
  r.db
    .prepare("UPDATE objective_trials SET accepted=NULL WHERE event=?")
    .run(pending.event);
  r.db.exec(
    "DROP INDEX trial_kind;ALTER TABLE objective_trials DROP COLUMN category",
  );
  const { installRoutes } = await import("../../../server/operations/objectiveRoutes.ts");
  installRoutes(r.db);
  installRoutes(r.db);
  assert.equal(preview().route.history.base.reviews, 4);
  verdict(r.db, pending, true);
  assert.equal(preview().route.history.base.reviews, 5);
  for (const category of ["long", "referenced"] as const)
    assert.equal(
      comparison(r.db, o, employee, primary, r.scope(), category).base.reviews,
      0,
    );
});

test("a manager can save defaults with empty choices but cannot approve a researcher route", async () => {
  const { r } = setup();
  const { OfficeService } = await import("../../../server/operations/officeService.ts");
  const { Conversations } = await import("../../../server/conversation/conversations.ts");
  const service = new OfficeService(new Conversations(r));
  const person = r.team.get(o).employees.find((p) => p.role === "Manager")!.id;
  const save = {
    kind: "defaults",
    person,
    settings: primary,
    extended: { long: null, referenced: null },
  };
  await service.act(o, save);
  assert.equal(r.settings.get(o, person).model, primary.model);
  await assert.rejects(
    service.act(o, {
      ...save,
      settingsRevision: r.settings.policy(o, person).revision,
      extended: { long: alt },
    }),
    /active researchers/,
  );
});
test("paused longer and referenced briefs require the original category grant and connection", async (t) => {
  for (const group of ["long", "referenced"] as const) {
    const { r, preview } = setup();
    r.settings.saveProfile(
      o,
      employee,
      primary,
      false,
      preview().route.revision,
      null,
      { [group]: alt },
    );
    if (group === "referenced")
      new Vault(r.lab).handle(o, {
        kind: "save",
        draft: {
          source: "prior",
          text: "discovery questions qualify a customer",
        },
      });
    const plan = buildPlan(r, o, {
      ...spec,
      recall: true,
      goal: group === "long" ? "x".repeat(401) : spec.goal,
    });
    let calls = 0;
    const q = new Runner(r.lab, async () => {
      calls++;
      return { status: "quota", tokens: 0 };
    });
    const view = () => objectivePreview(q, o, plan);
    const first = objectivePreview(q, o, plan, "alternative");
    assert.equal(first.route.history.category, group);
    const run = (resume = false) =>
      q.run(
        o,
        { employee, event: plan.event, chain: ["codex"] },
        resume,
        plan,
        false,
        undefined,
        undefined,
        resume ? view().digest : first.digest,
        resume ? "auto" : "alternative",
      );
    assert.equal((await run()).state, "Waiting for quota");
    assert.equal(view().route.blocked, "");
    const mock = t.mock.method(q, "scope", () => "changed");
    assert.match(view().route.blocked, /connection/);
    await assert.rejects(run(true));
    mock.mock.restore();
    q.settings.saveProfile(
      o,
      employee,
      primary,
      false,
      view().route.revision,
      null,
      { [group === "long" ? "referenced" : "long"]: alt },
    );
    assert.match(view().route.blocked, /no longer approved/);
    await assert.rejects(run(true));
    assert.equal(calls, 1);
  }
});

import { OfficeService } from "../../../server/operations/officeService.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { assignWriter } from "../../../server/projects/writerChoice.ts";
import { route } from "../../../server/projects/projects.ts";

function writerSetup() {
  const { r, calls } = setup();
  const d = new OfficeService(new Conversations(r));
  const scores = () => d.view(o).comparisons[employee];
  const id = crypto.randomUUID(),
    goal = spec.goal;
  assert.equal(scores().workProof, undefined);
  history(r);
  const proof = scores().workProof;
  assert.ok(proof);
  const a = {
    id,
    goal,
    employee,
    attachment: "",
    limit: 4,
    due: "",
    recall: false,
    writerChoice: { id, goal, employee, attachment: "", proof },
  };
  return { d, r, a, calls, project: () => d.list(o)[0] };
}

test("Work recommendation applies only to the approved first writer", async () => {
  const { d, r, a, calls, project } = writerSetup();
  for (const extra of [
    { employee: "other" },
    { goal: "Different goal" },
    { attachment: "new" },
    { backup: {} },
    { settings: primary },
    { routing: { Assigned: alt } },
    { recall: true },
  ])
    assert.throws(() => assignWriter(d, o, { ...a, ...extra }));
  assert.equal(project(), undefined);
  assignWriter(d, o, a);
  assert.throws(() => assignWriter(d, o, a), /already exists/);
  assert.equal(route(project()).effort, "low");
  await d.advance(o, project());
  assert.deepEqual(calls, ["low"]);
  assert.equal(project().state, "Review");
  assert.equal(route(project()).effort, undefined);
  assert.equal(r.settings.get(o, employee).effort, "high");
  r.db.close();
});
test("Work rejects expired evidence and a revoked suggestion before execution", async () => {
  const { d, r, a, calls, project } = writerSetup();
  r.db.exec("UPDATE objective_trials SET stamp=0");
  assert.throws(() => assignWriter(d, o, a), /suggestion changed/);
  assert.equal(project(), undefined);
  r.db.exec("UPDATE objective_trials SET stamp=" + Date.now());
  assignWriter(d, o, a);
  r.settings.saveProfile(o, employee, primary, true, 1);
  await d.advance(o, project());
  assert.deepEqual(calls, []);
  assert.equal(project().state, "Needs input");
  assert.equal(route(project()).effort, undefined);
  r.db.close();
});

test("Revocation discards an in-flight Work draft and retains its usage", async () => {
  const { d, r, a, calls, project } = writerSetup();
  assignWriter(d, o, a);
  const pending = d.advance(o, project());
  assert.equal(calls.length, 1);
  r.settings.saveProfile(o, employee, primary, false, 1);
  await pending;
  assert.equal(project().state, "Needs input");
  assert.equal(project().tickets[0].output, undefined);
  assert.equal(project().used, 1);
  assert.equal(r.list(o).jobs[0].output, undefined);
  r.db.close();
});
test("Quota holds the selected Work step until its approval is checked again", async () => {
  const { d, r, a, calls, project } = writerSetup();
  assignWriter(d, o, a);
  r.db.prepare("INSERT INTO holds VALUES('codex',?)").run(Date.now() + 90000);
  await d.advance(o, project());
  assert.equal(project().state, "Assigned");
  assert.equal(r.list(o).jobs.length, 0);
  assert.equal(route(project()).effort, "low");
  r.settings.saveProfile(o, employee, primary, false, 1);
  r.db.exec("DELETE FROM holds");
  await d.advance(o, project());
  assert.equal(project().state, "Needs input");
  assert.deepEqual(calls, []);
  r.db.close();
});
test("A quota response keeps the recommendation scoped and never substitutes another model", async () => {
  const { d, r, a, project } = writerSetup();
  const attempts: string[] = [];
  const q = new Runner(r.lab, async (_e, _p, _s, settings) => {
    attempts.push(settings!.effort!);
    return { status: "quota", tokens: 0, reset: Date.now() + 300000 };
  });
  const work = new OfficeService(new Conversations(q));
  assignWriter(d, o, a);
  await work.advance(o, project());
  assert.equal(project().state, "Assigned");
  assert.equal(q.list(o).jobs[0].state, "Waiting for quota");
  q.settings.saveProfile(o, employee, primary, false, 1);
  q.db.exec("DELETE FROM holds");
  await work.advance(o, project());
  assert.equal(project().state, "Needs input");
  assert.deepEqual(attempts, ["low"]);
  assert.equal(project().used, 1);
  r.db.close();
});
test("A new rating affects later suggestions without interrupting an approved running draft", async () => {
  const { d, r, a, calls, project } = writerSetup();
  assignWriter(d, o, a);
  const pending = d.advance(o, project());
  assert.equal(calls.length, 1);
  r.db.exec("UPDATE objective_trials SET accepted=1");
  await pending;
  assert.equal(project().state, "Review");
  assert.equal(project().used, 1);
  r.db.close();
});
