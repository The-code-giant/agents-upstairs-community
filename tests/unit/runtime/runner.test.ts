import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner, type Request } from "../../../server/runtime/runner.ts";
import { runnerFailureMessage } from "../../../server/runtime/runnerFailures.ts";
import {
  parse,
  subscribed,
  child,
  cleanEnv,
  type Outcome,
} from "../../../server/runtime/cli.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const request: Request = {
  employee: "studio-researcher",
  event: "one",
  chain: ["codex"],
};
const ok: Outcome = {
  status: "ok",
  tokens: 320,
  text: "Ask about the budget.",
};
const raw = (out: string) => ({ out, err: "", code: 0 });
const lab = () => new Lab(":memory:");
test("only explicit limit records trigger handoff, never ordinary text or unsafe tool events", () => {
  const line = JSON.stringify({
    type: "item.completed",
    item: { type: "agent_message", text: "usage limit reached" },
  });
  assert.equal(parse("codex", raw(line)).status, "error");
  assert.equal(
    parse(
      "codex",
      raw(
        line +
          "\n" +
          JSON.stringify({
            type: "turn.completed",
            usage: { input_tokens: 7, output_tokens: 2 },
          }),
      ),
    ).tokens,
    9,
  );
  assert.equal(
    parse(
      "codex",
      { ...raw('{"type":"turn.failed","error":{"code":"usage_limit_reached"}}'), code: 1 },
    ).status,
    "quota",
  );
  assert.equal(
    parse(
      "codex",
      raw('{"type":"item.completed","item":{"type":"command_execution"}}'),
    ).status,
    "unsafe",
  );
  assert.equal(parse("codex", raw("no json")).status, "error");
});
test("subscription identity checks fail closed, subprocess environment excludes API secrets", () => {
  assert.equal(subscribed("codex", raw("Logged in using ChatGPT")), true);
  assert.equal(subscribed("codex", raw("Logged in using API key")), false);
  assert.equal(cleanEnv().OPENAI_API_KEY, undefined);
});
test("runner receipts persist actionable categories without provider diagnostics", async () => {
  const privateDiagnostic = "private fault context";
  const typed = JSON.stringify({
    type: "turn.failed",
    error: { status_code: 503, message: privateDiagnostic },
  });
  const transient = parse("codex", { ...raw(typed), code: 1 });
  assert.equal(transient.failure, "provider-transient");
  assert.equal(parse("codex", {
    ...raw(typed + '\n{"type":"turn.failed","error":{"code":"invalid_request"}}'),
    code: 1,
  }).failure, "provider-error");
  assert.equal(parse("codex", raw("broken stream")).failure, "malformed-output");
  assert.equal(parse("codex", { ...raw(""), code: null }).failure, "process-exit");

  const workspace = lab();
  const runner = new Runner(workspace, async () => transient);
  const job = await runner.run("studio", request);
  const saved = workspace.db.prepare("SELECT body FROM work WHERE office=? AND event=?")
    .get("studio", request.event)?.body;
  assert.equal(job.attempts[0]?.failure, "provider-transient");
  assert.equal(job.attempts[0]?.retryable, true);
  assert.equal(JSON.parse(String(saved)).attempts[0].failure, "provider-transient");
  assert.doesNotMatch(String(saved), new RegExp(privateDiagnostic));
  assert.match(runnerFailureMessage(job) ?? "", /temporary failure/);
});
test("real child isolation handles untrusted text, timeouts and cancellation without AI", async () => {
  const controller = new AbortController();
  const r = await child(
    process.execPath,
    ["-e", "process.stdin.pipe(process.stdout)"],
    "hello; $(echo one)",
    controller.signal,
  );
  assert.equal(r.out, "hello; $(echo one)");
  const code = ["-e", "setTimeout(()=>{},5000)"];
  assert.equal(
    (await child(process.execPath, code, "", controller.signal, 30)).stop,
    "timeout",
  );
  const pending = child(process.execPath, code, "", controller.signal);
  controller.abort();
  assert.equal((await pending).stop, "canceled");
});
test("Codex-only routing rejects other engines and pauses without fallback across offices", async () => {
  let calls = 0;
  const r = new Runner(lab(), async () => {
    calls++;
    return { status: "quota" };
  });
  await assert.rejects(
    r.run("studio", { ...request, chain: ["claude" as never] }),
  );
  await assert.rejects(
    r.run("studio", { ...request, chain: ["codex", "claude" as never] }),
  );
  assert.equal(calls, 0);
  assert.equal((await r.run("studio", request)).state, "Waiting for quota");
  assert.equal(
    (await r.run("cloud", { ...request, employee: "cloud-researcher" }))
      .attempts.length,
    0,
  );
  assert.equal(calls, 1);
  assert.equal(r.list("studio").reserved, 24000);
});
test("concurrent duplicate requests consume a single admission and equivalent prompts do not replay", async () => {
  const r = new Runner(lab(), async () => ok);
  await Promise.all([r.run("studio", request), r.run("studio", request)]);
  await assert.rejects(
    r.run("studio", { ...request, event: "other" }),
    /Equivalent/,
  );
  assert.equal(r.list("studio").used, 1);
  assert.equal(r.list("studio").reported, 320);
  assert.throws(() => r.review("local", "one", true));
  r.review("studio", "one", true);
  assert.throws(() => r.review("studio", "one", true));
});
test("auth failure stops chain and revoked workers cannot commit results", async () => {
  const a = new Runner(lab(), async () => ({ status: "auth" }));
  assert.equal((await a.run("studio", request)).attempts.length, 1);
  const r = new Runner(lab(), async () => {
    r.team.apply("studio", { kind: "retire", employee: request.employee });
    return ok;
  });
  const j = await r.run("studio", request);
  assert.equal(j.state, "Canceled");
  assert.equal(j.output, undefined);
  await assert.rejects(r.run("studio", request), /Active/);
});
test("capacity and usage limits prevent a second call even when switching providers", async () => {
  for (const [cap, tokens] of [
    [1, 48000],
    [3, 24000],
  ]) {
    const r = new Runner(lab(), async () => ({ status: "quota" }), cap, tokens);
    const j = await r.run("studio", request);
    assert.equal(j.state, "Waiting for quota");
    assert.equal(j.attempts.length, 1);
  }
});
test("all limited, restart, resume after reset with persistent job identity", async () => {
  const dir = mkdtempSync(join(tmpdir(), "companyos-test-"));
  try {
    const db = join(dir, "lab.sqlite");
    const first = new Runner(new Lab(db), async () => ({ status: "quota" }));
    const paused = await first.run("studio", request);
    assert.equal(paused.state, "Waiting for quota");
    first.db.close();
    const r = new Runner(new Lab(db), async () => ok, 5, 100000);
    assert.equal((await r.run("studio", request, true)).attempts.length, 1);
    r.db.exec("UPDATE holds SET until_ms=0");
    const done = await r.run("studio", request, true);
    assert.equal(done.id, paused.id);
    assert.equal(done.state, "Awaiting review");
    r.db.exec(
      "UPDATE work SET body=json_set(body,'$.state','Running','$.pid',99999999)",
    );
    r.recover();
    assert.match(r.list("studio").jobs[0].state, /Interrupted/);
    r.db.close();
  } finally {
    rmSync(dir, { recursive: true });
  }
});
test("local work requires scoped role, deduplicates and uses zero providers", () => {
  const r = new Runner(lab(), async () => {
    throw Error("unexpected");
  });
  assert.throws(() => r.local("local", request.employee));
  r.local("studio", request.employee);
  r.local("studio", request.employee);
  assert.equal(r.list("studio").jobs.length, 1);
  assert.equal(r.list("studio").used, 0);
});
test("a budget pause is unique and cannot be evaded with another event", async () => {
  const r = new Runner(lab(), async () => ok, 0);
  assert.equal((await r.run("studio", request)).state, "Budget paused");
  await assert.rejects(
    r.run("studio", { ...request, event: "duplicate" }),
    /Equivalent/,
  );
  assert.equal(r.list("studio").used, 0);
});
test("a peer cannot resume an active Codex job", async () => {
  const db = lab();
  const peer = new Runner(db, async () => {
    throw Error("unexpected");
  });
  let observed = "";
  const r = new Runner(db, async () => {
    observed = (await peer.run("studio", request, true)).state;
    return ok;
  });
  await r.run("studio", request);
  assert.equal(observed, "Running");
  assert.equal(r.list("studio").used, 1);
  db.db.exec(
    "UPDATE work SET body=json_set(body,'$.pid',99999999,'$.state','Running')",
  );
  assert.match(peer.list("studio").jobs[0].state, /Interrupted/);
});

test("inherited API keys refuse subscription probe before launch", async () => {
  const { probe } = await import("../../../server/runtime/cli.ts");
  for (const key of ["OPENAI_API_KEY", "CODEX_API_KEY"]) {
    const prior = process.env[key];
    try {
      process.env[key] = "fixture";
      assert.equal(
        await probe("codex", new AbortController().signal),
        "unsafe",
      );
    } finally {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    }
  }
});
test("split streamed tool start kills a hanging child", async () => {
  const code =
    'process.stdout.write(\'{"type":"item.\');setTimeout(()=>console.log(\'started","item":{"type":"command_execution"}}\'),30);setInterval(()=>{},1000)';
  const raw = await child(
    process.execPath,
    ["-e", code],
    "",
    new AbortController().signal,
    3500,
    true,
  );
  assert.equal(raw.stop, "unsafe");
});
test("unknown survives daily rollover until verified once in original office", async () => {
  const r = new Runner(lab(), async () => ({ status: "timeout" }), 3, 24000);
  const job = await r.run("studio", request);
  const stamp = (job.attempts[0].at -= 90000000);
  r.db
    .prepare("UPDATE work SET body=? WHERE id=?")
    .run(JSON.stringify(job), job.id);
  r.db.prepare("UPDATE reservations SET at_ms=?").run(stamp);
  assert.equal(r.admission("studio").slots, 0);
  assert.equal(r.list("studio").pendingUsage.length, 1);
  assert.equal(r.list("cloud").pendingUsage.length, 0);
  const record = () => r.reconcileUsage("studio", "one", 0, stamp, 120);
  assert.throws(() => r.reconcileUsage("cloud", "one", 0, stamp, 120));
  assert.throws(() => r.reconcileUsage("studio", "one", 0, stamp, -1));
  record();
  assert.throws(record);
  assert.equal(r.admission("studio").slots, 1);
  assert.equal(
    r.db
      .prepare("SELECT count(*) n FROM journal WHERE action LIKE 'Reconciled%'")
      .get()?.n,
    1,
  );
});
test("expired worker cannot publish over recovered checkpoint despite a live PID", async () => {
  const db = lab();
  let resolve!: (o: Outcome) => void;
  const gate = new Promise<Outcome>((done) => {
    resolve = done;
  });
  const worker = new Runner(db, () => gate);
  const peer = new Runner(db);
  const result = worker.run("studio", request);
  db.db.exec("UPDATE work SET body=json_set(body,'$.deadline',1)");
  peer.recover();
  resolve(ok);
  await assert.rejects(result, /owns checkpoint/);
  const receipt = peer.list("studio").jobs[0];
  assert.match(receipt.state, /Interrupted/);
  assert.equal(receipt.output, undefined);
  assert.equal(peer.usage().unknown, 1);
});
test("cooldown hides slots and conflicts preserve original receipt", async () => {
  const r = new Runner(lab(), async () => ({ status: "quota", tokens: 0 }));
  await r.run("studio", request);
  assert.equal(r.admission("cloud").slots, 0);
  const job = r.list("studio").jobs[0];
  r.db
    .prepare("UPDATE work SET body=? WHERE id=?")
    .run(JSON.stringify({ ...job, employee: "different" }), job.id);
  await assert.rejects(r.run("studio", request), /Conflicting/);
  assert.equal(r.db.prepare("SELECT count(*) n FROM conflicts").get()?.n, 1);
  assert.equal(r.list("studio").jobs[0].employee, "different");
});

test("portable fixture can change provider only before any uncertain effect", async () => {
  const { continuation } = await import("../../../server/projects/checkpoint.ts");
  const c = {
    approved: ["A", "B"],
    tried: ["A"],
    portable: true,
    effect: "none" as const,
  };
  assert.deepEqual(continuation(c, "auth"), { state: "resume", next: "B" });
  assert.equal(
    continuation({ ...c, tried: ["A", "B"] }, "quota").state,
    "paused",
  );
  assert.equal(
    continuation({ ...c, portable: false }, "auth").state,
    "blocked",
  );
  assert.equal(continuation(c, "denied").state, "blocked");
  const restarted = JSON.parse(JSON.stringify({ ...c, effect: "uncertain" }));
  assert.equal(continuation(restarted, "quota").state, "needs_reconciliation");
  assert.equal(
    continuation({ ...restarted, effect: "confirmed" }, "quota").state,
    "complete",
  );
});
test("usage cannot be discounted by negative provider counts", () => {
  assert.equal(
    parse(
      "codex",
      raw(
        '{"type":"turn.completed","usage":{"input_tokens":-80,"output_tokens":90}}',
      ),
    ).tokens,
    undefined,
  );
});
test("next office check ignores earlier unrelated usage", async () => {
  const r = new Runner(lab(), async () => ok);
  r.limits("studio", 1, 0);
  r.db.prepare("INSERT INTO prior_usage VALUES(?,1)").run(Date.now() - 100000);
  const job = await r.run("studio", request);
  assert.equal(r.admission("studio").nextCheck, job.attempts[0].at + 86400000);
});
test("quarantine survives restart and blocks resume and approval until scoped owner resolution", async () => {
  const db = lab();
  const r = new Runner(db, async () => ok);
  const job = await r.run("studio", request);
  db.db
    .prepare("UPDATE work SET body=? WHERE id=?")
    .run(JSON.stringify({ ...job, employee: "different" }), job.id);
  await assert.rejects(r.run("studio", request), /Conflicting/);
  const peer = new Runner(db, async () => ok);
  const [{ stamp }] = peer.list("studio").conflicts;
  assert.equal(peer.list("cloud").conflicts.length, 0);
  db.db
    .prepare("UPDATE work SET body=? WHERE id=?")
    .run(JSON.stringify(job), job.id);
  await assert.rejects(peer.run("studio", request, true), /Conflicting/);
  assert.throws(() => peer.review("studio", "one", true));
  assert.throws(() => peer.keepOriginal("cloud", "one", stamp));
  assert.throws(() => peer.keepOriginal("studio", "one", stamp + 1));
  peer.keepOriginal("studio", "one", stamp);
  assert.throws(() => peer.keepOriginal("studio", "one", stamp));
  peer.review("studio", "one", true);
  assert.equal(peer.list("studio").jobs[0].state, "Accepted");
});

test("cached input is contained in input and unknown cache stays unknown", () => {
  const run = (cached_input_tokens?: number) =>
    parse(
      "codex",
      raw(
        [
          {
            type: "item.completed",
            item: { type: "agent_message", text: "ok" },
          },
          {
            type: "turn.completed",
            usage: {
              input_tokens: 1100,
              output_tokens: 10,
              cached_input_tokens,
            },
          },
        ]
          .map((x) => JSON.stringify(x))
          .join("\n"),
      ),
    );
  assert.equal(run(1000).tokens, 1110);
  assert.equal(run(1000).usage?.cachedInput, 1000);
  assert.equal(run().usage?.cachedInput, undefined);
  assert.equal(run(1101).status, "error");
  assert.equal(run(-1).status, "error");
});

test("mixed cache fields never silently impute missing usage", () => {
  const run = (...turns: object[]) =>
    parse(
      "codex",
      raw(
        [
          {
            type: "item.completed",
            item: { type: "agent_message", text: "ok" },
          },
          ...turns.map((usage) => ({ type: "turn.completed", usage })),
        ]
          .map((e) => JSON.stringify(e))
          .join("\n"),
      ),
    );
  assert.equal(
    run({ cached_input_tokens: 9, output_tokens: 4 }).status,
    "error",
  );
  const turn = {
    input_tokens: 10,
    cached_input_tokens: 8,
    output_tokens: 2,
    cache_read_input_tokens: 3,
    cache_creation_input_tokens: 1,
  };
  assert.equal(run(turn, turn).tokens, 32);
  assert.equal(run(turn, turn).usage?.cachedInput, 16);
  const mixed = run(turn, { input_tokens: 12, output_tokens: 1 });
  assert.equal(mixed.usage?.cachedInput, undefined);
  assert.equal(mixed.tokens, 29);
});
