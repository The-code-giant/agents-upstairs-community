import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { setup, target, answer, models, respond } from "../../fixtures/lmFixture.ts";
import { loopback, normalize, identify } from "../../../server/runtime/lmStudio.ts";
const draft = (ticket?: string) => ({
  kind: "draft",
  ticket,
  brief: "Summarize the order.",
  confirm: true,
});
test("check is read only, trial and draft are distinct, scoped, metered, single use and reviewable", async () => {
  const { check, test: trial, r, run, calls, desk } = setup();
  const inspected = await check();
  assert.deepEqual(calls, [null]);
  assert.equal(r.usage().used, 0);
  await assert.rejects(
    desk.run(
      "cloud",
      { kind: "trial", ticket: inspected.ticket, confirm: true },
      new AbortController().signal,
      () => true,
    ),
  );
  await assert.rejects(
    run({
      kind: "trial",
      ticket: inspected.ticket,
      brief: "extra",
      confirm: true,
    }),
  );
  const proof = await trial(inspected.ticket);
  assert.equal(proof.state, "passed");
  await assert.rejects(trial(inspected.ticket));
  const result = await run(draft(proof.ticket));
  assert.equal(result.state, "draft");
  assert.equal(r.usage().reported, 100);
  assert.equal(r.list("studio").jobs[0].attempts[0].reportedModel, target.model);
  const [endpoint] = r.list("studio").officeUsage.accounts;
  assert.equal(endpoint.pool, "Local server");
  assert.equal(endpoint.account, "Local endpoint");
  assert.equal(endpoint.timed, 2);
  assert.equal(endpoint.tokens, 100);
  assert.equal(endpoint.reserved, 0);
  assert.equal(r.capacity("studio").used, 2);
  assert.equal(r.list("studio").jobs[0].integrity, "verified");
  await assert.rejects(run(draft(proof.ticket)));
  assert.equal(calls.filter(Boolean).length, 2);
  assert.doesNotMatch(
    JSON.stringify(calls),
    /studio-researcher|Maya Chen|Alder|"tools":|office|companyos/i,
  );
  r.review("studio", result.event!, true);
  assert.equal(r.list("studio").jobs[0].state, "Accepted");
  assert.deepEqual(r.list("cloud").jobs, []);
});
test("cap, lock, pause and expiry block dispatch", async () => {
  for (const issue of ["cap", "lock", "hold", "expired"]) {
    const { check, test: trial, r, calls } = setup();
    const { ticket } = await check();
    if (issue === "cap")
      r.db.exec("INSERT INTO office_caps VALUES('studio',0)");
    if (issue === "lock")
      r.db
        .prepare(
          "INSERT INTO model_policies(office,person,model,effort,changed) VALUES('studio',?,?,?,?)",
        )
        .run(target.employee, "named", "low", Date.now());
    if (issue === "hold") r.holds.change("studio", true, 0);
    const now = Date.now;
    try {
      if (issue === "expired") Date.now = () => now() + 600001;
      await assert.rejects(trial(ticket));
      assert.equal(calls.filter(Boolean).length, 0);
    } finally {
      Date.now = now;
    }
  }
});
test("usage retained for withheld replies, unknown usage reserved and no fallback", async () => {
  for (const issue of ["drift", "stop", "missing", "invalid", "tools"]) {
    let sent = false;
    const {
      check,
      test: trial,
      r,
      calls,
    } = setup(async (b) => {
      if (!b) return models(sent && issue === "drift" ? 8192 : 4096);
      sent = true;
      if (issue === "stop") {
        r.holds.change("studio", true, 0);
        assert.throws(
          () =>
            r.holds.change("studio", false, r.holds.state("studio").revision),
          /running jobs/,
        );
      }
      const reply = answer();
      if (issue === "invalid")
        reply.choices[0].message.content = '{"decision":"RELEASE"}';
      if (issue === "tools")
        Object.assign(reply.choices[0].message, { tool_calls: [{}] });
      return issue === "missing" ? { ...reply, usage: null } : reply;
    });
    const out = await trial((await check()).ticket);
    assert.equal(out.state, "failed");
    assert.equal(calls.filter(Boolean).length, 1);
    assert.equal(r.usage().reserved, issue === "missing" ? 24000 : 0);
    assert.equal(
      r.list("studio").officeUsage.accounts[0].reserved,
      issue === "missing" ? 24000 : 0,
    );
    assert.equal(r.usage().reported, issue === "missing" ? 0 : 50);
    assert.equal(r.list("studio").jobs[0].output, undefined);
  }
});
test("changed metadata and invalid choice cannot reach inference", async () => {
  let count = 0;
  const {
    check,
    test: trial,
    calls,
  } = setup(async () => models(count++ ? 8000 : 4096));
  await assert.rejects(trial((await check()).ticket));
  assert.equal(calls.filter(Boolean).length, 0);
  for (const reply of [
    { ...answer(), model: "different" },
    { ...answer(), choices: [] },
    {
      ...answer(),
      usage: { total_tokens: 90, prompt_tokens: 10, completion_tokens: 80 },
    },
  ])
    assert.equal(normalize(reply, target.model, false).output, undefined);
  await assert.rejects(
    identify(
      async () => ({ models: [] }),
      target.model,
      new AbortController().signal,
    ),
  );
});
test("provider ignores a canceled run and cannot deliver it", async () => {
  const c = new AbortController();
  const { check, run, r } = setup(async (b, s) => {
    if (b) c.abort();
    return respond(b, s);
  });
  const out = await run(
    { kind: "trial", ticket: (await check()).ticket, confirm: true },
    c.signal,
  );
  assert.equal(out.state, "failed");
  assert.equal(r.list("studio").jobs[0].state, "Canceled");
});
test("real loopback transport has fixed paths, no auth, no redirects and bounded output", async (t) => {
  const paths: string[] = [];
  for (const k of ["HTTP_PROXY", "http_proxy", "ALL_PROXY", "NO_PROXY"]) {
    const prev = process.env[k];
    process.env[k] = k === "NO_PROXY" ? "" : "http://127.0.0.1:1";
    t.after(() => {
      if (prev === undefined) delete process.env[k];
      else process.env[k] = prev;
    });
  }
  const s = createServer((req, res) => {
    paths.push(req.url!);
    assert.equal(req.headers.authorization, undefined);
    if (paths.length === 1) res.writeHead(307, { Location: "/other" }).end();
    else if (paths.length === 2)
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end("x".repeat(40000));
    else
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(models()));
  });
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  t.after(() => {
    s.closeAllConnections();
    s.close();
  });
  const a = s.address();
  assert(a && typeof a === "object");
  const send = loopback(a.port),
    signal = new AbortController().signal;
  await assert.rejects(send(null, signal));
  await assert.rejects(send({}, signal));
  assert.deepEqual(await send(null, signal), models());
  assert.deepEqual(paths, [
    "/api/v1/models",
    "/v1/chat/completions",
    "/api/v1/models",
  ]);
});
test("deadline expiry closes the lease, preserves reported usage and discards output", async () => {
  const clock = Date.now;
  let now = clock();
  Date.now = () => now;
  try {
    const {
      r,
      test: trial,
      check,
    } = setup(async (body, s) => {
      if (body) now += 55000;
      return respond(body, s);
    });
    const out = await trial((await check()).ticket);
    assert.equal(out.state, "failed");
    const row = r.db.prepare("SELECT outcome,ended FROM worker_claims").get();
    assert.equal(row?.outcome, "Canceled");
    assert.ok(row?.ended);
    assert.equal(r.usage().reported, 50);
    assert.equal(r.usage().reserved, 0);
    assert.equal(r.list("studio").jobs[0].output, undefined);
  } finally {
    Date.now = clock;
  }
});
test("lost writer cannot replace a newer generation", async () => {
  const {
    r,
    test: trial,
    check,
  } = setup(async (body, s) => {
    if (body)
      r.db.exec(
        "UPDATE work SET body=json_set(body,'$.lease','replacement','$.state','Reassigned')",
      );
    return respond(body, s);
  });
  await assert.rejects(trial((await check()).ticket), /Worker changed/);
  assert.equal(r.list("studio").jobs[0].state, "Reassigned");
  assert.equal(r.usage().reserved, 24000);
});
test("expired or altered proof, credential text, and insufficient budget never dispatch", async () => {
  for (const issue of ["proof", "credentials", "budget"]) {
    const { r, check, run, test: trial, calls } = setup();
    const proof = await trial((await check()).ticket);
    if (issue === "proof")
      r.db.exec("UPDATE work SET body=json_set(body,'$.state','Canceled')");
    if (issue === "budget")
      r.db.exec("INSERT OR REPLACE INTO shared_budget VALUES(1,100)");
    await assert.rejects(
      run({
        ...draft(proof.ticket),
        ...(issue === "credentials"
          ? { brief: "password=example-fixture" }
          : {}),
      }),
    );
    assert.equal(calls.filter(Boolean).length, 1);
    assert.equal(r.usage().reported, 50);
    assert.equal(r.usage().used, 1);
  }
});
test("overrun is recorded and refused and a locked researcher is unavailable before check", async () => {
  const {
    r,
    check,
    test: trial,
    desk,
    calls,
  } = setup(async (body) =>
    body
      ? {
          ...answer(),
          usage: {
            prompt_tokens: 2400,
            completion_tokens: 20,
            total_tokens: 2420,
          },
        }
      : models(),
  );
  assert.equal((await trial((await check()).ticket)).state, "failed");
  assert.equal(r.usage().reported, 2420);
  assert.equal(
    r.db.prepare("SELECT outcome FROM worker_claims").get()?.outcome,
    "Stopped · check failed",
  );
  r.db
    .prepare(
      "INSERT INTO model_policies(office,person,model,effort,changed) VALUES('studio',?,?,?,?)",
    )
    .run(target.employee, "named", "low", Date.now());
  assert.match(desk.status("studio")!.blocked, /lock/);
  assert.equal(desk.status("cloud"), null);
  assert.equal(calls.filter(Boolean).length, 1);
});
