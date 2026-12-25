import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { createCompany } from "../../../server/team/companies.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Vault } from "../../../server/workspace/vault.ts";
test("offline HTTP workflow survives restart with separate policy and knowledge exports", async () => {
  const dir = mkdtempSync(join(tmpdir(), "offline-test-"));
  let calls = 0;
  async function boot() {
    const lab = new Lab(join(dir, "fixture.sqlite"));
    const server = serve(
      lab,
      "offline",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        calls++;
        throw Error("Offline only");
      },
    );
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const a = server.address();
    assert(a && typeof a !== "string");
    const base = "http://127.0.0.1:" + a.port;
    const request = (path: string, action?: object, auth = true) =>
      fetch(base + "/api/" + path, {
        headers: {
          origin: base,
          "content-type": "application/json",
          ...(auth ? { authorization: "Bearer offline" } : {}),
        },
        method: action ? "POST" : "GET",
        body: JSON.stringify(action),
      });
    return {
      lab,
      request,
      close: async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        lab.db.close();
      },
    };
  }
  let app = await boot();
  try {
    const id = createCompany(new Runner(app.lab), {
      name: "Tea Shop",
      type: "Retail",
      job: "Stock check",
      employee: "Rae",
      role: "Buyer",
      signal: "confirmed inventory",
      contact: "verified supplier",
    });
    new Vault(app.lab).handle(id, {
      kind: "save",
      draft: { source: "Owner", text: "Private source" },
    });
    const send = async (action?: object) => {
      const response = await app.request(id, action);
      assert.equal(response.status, 200);
      return response.json();
    };
    const run = { kind: "run", event: "first", mode: "handoff" };
    const saved = await send(run);
    assert.equal(saved.used, 2);
    assert.deepEqual(
      saved.runs[0].attempts.map((x: { provider: string }) => x.provider),
      ["Codex", "Codex", "Test slot B"],
    );
    assert.deepEqual(await send(run), saved);
    await send({ kind: "refresh" });
    const paused = await send({ ...run, event: "second", mode: "exhausted" });
    assert.equal(paused.runs[0].reason, "All routes cooling down");
    await app.close();
    app = await boot();
    assert.deepEqual(await send(), paused);
    await send({ kind: "refresh" });
    const resumed = await send({ kind: "resume", event: "second" });
    assert.equal(resumed.used, 1);
    const adopted = await send({ kind: "adopt", event: "second" });
    assert.equal(adopted.runs[1].status, "Superseded");
    assert.equal(
      (await app.request(id, { kind: "adopt", event: "first" })).status,
      400,
    );
    const file = id + "/simulation.md";
    assert.equal((await app.request(file, undefined, false)).status, 401);
    const history = await (await app.request(file)).text();
    assert.match(history, /Tea Shop/);
    assert.match(history, /confirmed inventory/);
    assert.doesNotMatch(history, /Private source/);
    const knowledge = await (await app.request(id + "/memory.md")).text();
    assert.match(knowledge, /Private source/);
    assert.doesNotMatch(knowledge, /confirmed inventory/);
    assert.doesNotMatch(
      await (await app.request("cloud/simulation.md")).text(),
      /Tea Shop|confirmed inventory|Private source/,
    );
    const rolled = await send({ kind: "rollback", event: "second" });
    assert.equal(rolled.history.at(-1).policy, "contact");
    assert.equal(calls, 0);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
