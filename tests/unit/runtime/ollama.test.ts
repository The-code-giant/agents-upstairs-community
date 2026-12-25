import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { ollama, loaded, reply, serveOllama } from "../../fixtures/ollamaFixture.ts";
import { configured, loopback, type Transport } from "../../../server/runtime/lmStudio.ts";
import { adapter } from "../../../server/runtime/ollama.ts";
import { LocalDesk } from "../../../server/conversation/localDesk.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
const signal = new AbortController().signal;
test("opt-in is per office, one server, explicitly trusted, pinned, tagged and never cloud", () => {
  delete process.env.COMPANYOS_LM_STUDIO;
  for (const change of [
    { model: "a:cloud" },
    { model: "a:latest" },
    { model: "a" },
    { model: "https://remote/a:3b" },
    { trustedOffline: false },
    { digest: "bad" },
    { port: 8080 },
    {},
  ]) {
    process.env.COMPANYOS_OLLAMA = JSON.stringify({
      studio: { ...ollama, ...change },
    });
    assert.deepEqual(
      configured("studio"),
      Object.keys(change).length ? undefined : ollama,
    );
    assert.equal(configured("cloud"), undefined);
  }
  process.env.COMPANYOS_LM_STUDIO = '{"studio":{}}';
  assert.equal(configured("studio"), undefined);
  delete process.env.COMPANYOS_LM_STUDIO;
  delete process.env.COMPANYOS_OLLAMA;
});
test("native Ollama HTTP sends schema only on generation and refuses redirects", async (t) => {
  const paths: string[] = [];
  const server = createServer(async (req, res) => {
    paths.push(req.method + " " + req.url);
    if (paths.length > 2) {
      res.writeHead(302, { Location: "/other" });
      res.end();
      return;
    }
    let body = "";
    for await (const data of req) body += data;
    if (body) {
      const request = JSON.parse(body);
      assert.equal(request.stream, false);
      assert.equal(request.think, false);
      assert.equal(request.format.additionalProperties, false);
      assert.equal(request.options.num_predict, 64);
      assert(!request.tools);
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(body ? reply() : loaded()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const a = adapter(ollama, loopback(addr.port, true));
  await a.inspect(signal);
  assert.deepEqual(await a.generate(undefined, signal), {
    tokens: 34,
    output: "WAIT",
  });
  await assert.rejects(a.inspect(signal));
  assert.deepEqual(paths, ["GET /api/ps", "POST /api/chat", "GET /api/ps"]);
});
test("metadata rejects remote, alias, wrong digest, duplicates or insufficient context", async () => {
  for (const change of [
    { remote_host: "remote" },
    { remote_model: "remote" },
    { digest: "b".repeat(64) },
    { context_length: 1024 },
    { name: "other" },
    { details: { format: "remote" } },
  ]) {
    const row = { ...loaded().models[0], ...change };
    await assert.rejects(
      adapter(ollama, async () => ({ models: [row] })).inspect(signal),
    );
  }
  await assert.rejects(
    adapter(ollama, async () => ({
      models: [...loaded().models, ...loaded().models],
    })).inspect(signal),
  );
});
test("incomplete, unexpected and unmetered answers never pass", async () => {
  for (const change of [
    { message: { ...reply().message, content: "{" } },
    {
      message: {
        ...reply().message,
        content: '{"decision":"WAIT","action":"send"}',
      },
    },
    { message: { ...reply().message, content: '{"decision":"RELEASE"}' } },
    { prompt_eval_count: 0 },
    { done: false },
    { done_reason: "length" },
    { model: "other" },
    { eval_count: undefined },
    { eval_count: 1234 },
    { remote_host: "remote" },
    { message: { ...reply().message, tool_calls: [{}] } },
    { message: { ...reply().message, thinking: "hidden" } },
  ]) {
    const result = await adapter(ollama, async () => ({
      ...reply(),
      ...change,
    })).generate(undefined, signal);
    assert.equal(result.output, undefined);
  }
});
test("replacement, eviction, provider change and Stop preserve single-use approvals and usage", async (t) => {
  for (const problem of [
    "swap",
    "evict",
    "change",
    "after-trial",
    "stop",
    "missing",
  ]) {
    const lab = new Lab(":memory:");
    t.after(() => lab.db.close());
    const runner = new Runner(lab, async () => {
      throw Error("No CLI");
    });
    const c = new AbortController();
    let calls = 0,
      switched = false;
    const send: Transport = async (body, s) => {
      if (body) {
        calls++;
        if (problem === "stop") c.abort();
        if (problem === "missing") return { ...reply(), eval_count: undefined };
      }
      if (!body && calls) {
        if (problem === "swap")
          return {
            models: [{ ...loaded().models[0], digest: "b".repeat(64) }],
          };
        if (problem === "evict") return { models: [] };
      }
      return serveOllama(body, s);
    };
    const desk = new LocalDesk(runner, false, send, () =>
      switched
        ? {
            model: ollama.model,
            employee: ollama.employee,
            trustedOffline: true,
          }
        : ollama,
    );
    const run = (v: unknown) => desk.run("studio", v, c.signal, () => true);
    const { ticket } = await run({ kind: "check" });
    const request = { kind: "trial", ticket, confirm: true };
    if (problem === "after-trial") {
      const proof = await run(request);
      assert.equal(proof.state, "passed");
      switched = true;
      const draft = {
        kind: "draft",
        ticket: proof.ticket,
        confirm: true,
        brief: "Write a fictional shipping note.",
      };
      await assert.rejects(run(draft));
      switched = false;
      await assert.rejects(run(draft));
      assert.equal(calls, 1);
      continue;
    }
    if (problem === "change") {
      switched = true;
      await assert.rejects(run(request));
      assert.equal(calls, 0);
      continue;
    }
    assert.equal((await run(request)).state, "failed");
    await assert.rejects(run(request));
    assert.equal(calls, 1);
    const j = runner.list("studio").jobs[0];
    assert.equal(j.attempts[0].path, "ollama");
    assert.equal(j.localModel?.digest, ollama.digest);
    assert.equal(j.output, undefined);
    assert.equal(runner.usage().reserved, problem === "missing" ? 24000 : 0);
  }
});
