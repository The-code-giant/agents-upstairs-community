import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { once } from "node:events";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
async function fixture() {
  const lab = new Lab(":memory:");
  let paused = false;
  const server = serve(lab, "sample", "dist", () => paused);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const a = server.address();
  assert(a && typeof a === "object");
  const origin = "http://127.0.0.1:" + a.port;
  const headers = {
    origin,
    authorization: "Bearer sample",
    "content-type": "application/json",
  };
  const partial = async () => {
    const incoming = once(server, "request");
    const req = request(origin + "/api/studio/prototype", {
      headers,
      method: "POST",
    });
    req.on("error", () => {});
    req.write('{"kind":');
    await incoming;
    return req;
  };
  return {
    lab,
    server,
    origin,
    headers,
    partial,
    pause() {
      paused = true;
      server.pauseRuns();
    },
    resume() {
      paused = false;
    },
  };
}
test("a suspended request cannot write after resume and shutdown waits for pending bodies", async () => {
  const f = await fixture();
  const req = await f.partial();
  f.pause();
  const read = () => fetch(f.origin + "/api/portfolio", { headers: f.headers });
  assert.equal((await read()).status, 423);
  f.resume();
  assert.equal((await read()).status, 200);
  const response = once(req, "response");
  req.end('"read"}');
  assert.equal((await response)[0].statusCode, 409);
  const req2 = await f.partial();
  const pending = f.server.drain(1000);
  req2.end('"read"}');
  assert.equal(await pending, true);
  assert.equal(
    f.lab.db
      .prepare("SELECT name FROM sqlite_master WHERE name='app_practice'")
      .get(),
    undefined,
  );
  f.lab.db.close();
});
test("a stuck client cannot indefinitely block shutdown", async () => {
  const f = await fixture();
  const req = await f.partial();
  assert.equal(await f.server.drain(25), false);
  req.destroy();
  await new Promise((done) => setTimeout(done, 40));
  assert.equal(await f.server.drain(), true);
  f.lab.db.close();
});
test("parallel local dashboard reads remain isolated under load", async () => {
  const f = await fixture();
  try {
    const results = await Promise.all(
      Array.from({ length: 100 }, async (_, i) => {
        const r = await fetch(f.origin + "/api/portfolio", {
          headers: i % 2 ? f.headers : {},
        });
        const text = await r.text();
        assert.equal(r.status, i % 2 ? 200 : 401);
        assert.equal(text.includes("Alder Studio"), Boolean(i % 2));
        return r.status;
      }),
    );
    assert.equal(results.length, 100);
  } finally {
    await f.server.drain();
    f.lab.db.close();
  }
});

test("only a paired example server identifies the sample unlock flow", async () => {
  for (const [examples, pair] of [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ]) {
    const lab = new Lab(":memory:", examples);
    const s = serve(
      lab,
      "private-value",
      "dist",
      undefined,
      undefined,
      pair ? () => false : undefined,
    );
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    try {
      const a = s.address();
      assert(a && typeof a !== "string");
      const r = await fetch("http://127.0.0.1:" + a.port + "/api/portfolio");
      assert.equal(r.status, 401);
      assert.equal(
        r.headers.get("x-companyos-mode"),
        examples && pair ? "paired-sample" : null,
      );
      assert.doesNotMatch(await r.text(), /private-value/);
    } finally {
      await s.drain();
      lab.db.close();
    }
  }
});
