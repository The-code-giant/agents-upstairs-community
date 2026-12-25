import { test } from "node:test";
import { once } from "node:events";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { models, target } from "../../fixtures/lmFixture.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

for (const reason of ["studio", "*", "host", "disconnect"]) {
  test(
    "Unsettled model checks survive cancellation accounting · " + reason,
    { timeout: 10000 },
    async (t) => {
      const lab = new Lab(":memory:", true);
      const key = "COMPANYOS_LM_STUDIO";
      const original = process.env[key];
      const ollama = process.env.COMPANYOS_OLLAMA;
      delete process.env.COMPANYOS_OLLAMA;
      process.env[key] = JSON.stringify({ studio: target });
      const started = deferred<AbortSignal>();
      const finish = deferred<void>();
      let checks = 0;
      const server = serve(
        lab,
        "fixture",
        "dist",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        async (body, signal) => {
          assert.equal(body, null);
          checks++;
          started.resolve(signal);
          await finish.promise;
          return models();
        },
      );
      t.after(async () => {
        finish.resolve();
        if (original === undefined) delete process.env[key];
        else process.env[key] = original;
        if (ollama !== undefined) process.env.COMPANYOS_OLLAMA = ollama;
        await server.drain();
        lab.db.close();
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const a = server.address();
      assert(a && typeof a !== "string");
      const origin = "http://127.0.0.1:" + a.port;
      const headers = {
        origin,
        authorization: "Bearer fixture",
        "content-type": "application/json",
      };
      const post = (route: string, body: unknown, signal?: AbortSignal) =>
        fetch(origin + "/api/" + route, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal,
        });
      const status = async (scope: string) => {
        const response = await fetch(origin + "/api/holds", { headers });
        assert.equal(response.status, 200);
        return (await response.json()).find(
          (r: { scope: string }) => r.scope === scope,
        );
      };
      const hold = (scope: string, held = true, revision = 0) =>
        post("holds", { scope, held, revision });
      const client = new AbortController();
      const check = post(
        "studio/lm-studio",
        { kind: "check" },
        client.signal,
      ).catch(() => null);
      const signal = await Promise.race([
        started.promise,
        check.then((r) => {
          throw Error("Early response " + r?.status);
        }),
      ]);
      assert.equal((await status("studio")).pendingRequests, 1);
      assert.equal((await status("cloud")).pendingRequests, 0);
      assert.equal((await hold("cloud")).status, 200);
      assert(!signal.aborted);
      const scope = reason === "*" ? "*" : "studio";
      if (reason === "host") server.pauseRuns();
      if (reason === "disconnect") {
        const stopped = once(signal, "abort");
        client.abort();
        await stopped;
      }
      if (reason === "host" || reason === "disconnect") assert(signal.aborted);
      assert.equal((await hold(scope)).status, 200);
      assert(signal.aborted);
      const state = await status(scope);
      assert(state.held);
      assert.equal(state.pendingRequests, 1);
      assert.equal((await hold(scope, false, state.revision)).status, 409);
      finish.resolve();
      const result = await check;
      if (reason === "disconnect") assert.equal(result, null);
      else {
        assert.equal(result?.status, 409);
        assert.doesNotMatch(await result!.text(), /ticket|fixture-model/);
      }
      for (let i = 0; i < 25 && (await status(scope)).pendingRequests; i++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal((await status(scope)).pendingRequests, 0);
      assert.equal(
        (await post("studio/lm-studio", { kind: "check" })).status,
        409,
      );
      assert.equal(checks, 1);
      assert.equal((await hold(scope, false, state.revision)).status, 200);
      assert((await status("cloud")).held);
    },
  );
}
