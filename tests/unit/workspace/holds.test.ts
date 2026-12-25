import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { serve } from "../../../server/http.ts";
import { once } from "node:events";
test("holds fence late results, reject stale resume, and survive service recreation", async () => {
  const l = new Lab(":memory:");
  let finish!: () => void;
  const r = new Runner(l, async () => {
    await new Promise<void>((resolve) => (finish = resolve));
    return { status: "ok", tokens: 100, text: "ignored" };
  });
  const task = {
    employee: "studio-researcher",
    event: "one",
    chain: ["codex" as const],
  };
  const job = r.run("studio", task);
  const second = new Runner(l);
  second.holds.change("studio", true, 0);
  assert.equal(second.holds.running("studio"), 1);
  assert.throws(() => second.holds.change("studio", false, 1));
  finish();
  const result = await job;
  assert.equal(result.state, "Canceled");
  assert.equal(result.output, undefined);
  assert.equal(second.holds.evidence("studio")[0].state,"Result closed");
  assert.equal(new Runner(l).holds.state("studio").held, true);
  assert.equal(r.holds.state("apps").held, false);
  await assert.rejects(r.run("studio", task), /paused/);
  assert.throws(() => r.holds.change("studio", false, 0));
  r.holds.change("*", true, 0);
  r.holds.change("studio", false, 1);
  assert.equal(r.holds.state("studio").held, true);
  r.holds.change("*", false, 2);
  assert.equal(r.holds.state("studio").held, false);
  l.db.close();
});
test("hold API requires owner, origin, valid scope and current revision", async () => {
  const l = new Lab(":memory:"),
    server = serve(l, "fixture");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error();
    const origin = "http://127.0.0.1:" + addr.port,
      url = origin + "/api/holds";
    const send = (scope: string, site = origin) =>
      fetch(url, {
        method: "POST",
        headers: {
          origin: site,
          authorization: "Bearer fixture",
          "content-type": "application/json",
        },
        body: JSON.stringify({ scope, revision: 0, held: true }),
      });
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await send("*", "https://example.invalid")).status, 403);
    assert.equal((await send("unknown")).status, 404);
    assert.equal((await send("studio")).status, 200);
    assert.equal((await send("studio")).status, 409);
  } finally {
    await server.drain();
    l.db.close();
  }
});
