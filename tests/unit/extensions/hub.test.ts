import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Hub } from "../../../plugins/pilots/hub.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { serve } from "../../../server/http.ts";
test("temporary reviewer requires permission, isolates decisions and rejects stale or duplicate approvals", () => {
  const r = new Runner(new Lab(":memory:"));
  const h = new Hub(r);
  const a = {
    kind: "assess",
    input: {
      event: "new",
      identity: true,
      current: true,
      suppressed: false,
      duplicate: false,
    },
  };
  assert.throws(() => h.handle("studio", a), /reviewer/);
  r.team.apply("studio", { kind: "policy", allowHiring: true });
  h.handle("studio", a);
  h.handle("studio", a);
  assert.equal(h.list("studio").length, 1);
  const t = h.list("studio")[0];
  assert.notEqual(t.owner, t.reviewer);
  const d = { kind: "decide", accept: true, event: "new", hash: t.hash };
  assert.throws(() => h.handle("cloud", d));
  assert.throws(() => h.handle("studio", { ...d, hash: "stale" }));
  h.handle("studio", d);
  assert.throws(() => h.handle("studio", d));
  assert.equal(h.list("studio")[0].state, "Accepted");
  assert.equal(r.list("studio").used, 0);
});
test("owner API requires correct server key", async () => {
  const s = serve(new Lab(":memory:"), "key");
  await new Promise<void>((res) => s.listen(0, "127.0.0.1", res));
  try {
    const a = s.address();
    if (!a || typeof a === "string") throw Error();
    const url = "http://127.0.0.1:" + a.port + "/api/cloud/inbox";
    assert.equal((await fetch(url)).status, 401);
    assert.equal(
      (await fetch(url, { headers: { authorization: "Bearer key" } })).status,
      200,
    );
  } finally {
    s.close();
  }
});
test("desktop cancellation cannot consume subscription capacity", async () => {
  const lab = new Lab(":memory:");
  let requests = 0;
  const s = serve(
    lab,
    "owner",
    "dist",
    () => false,
    async () => {
      requests++;
      return false;
    },
  );
  await new Promise<void>((res) => s.listen(0, "127.0.0.1", res));
  try {
    const a = s.address();
    if (!a || typeof a === "string") throw Error();
    const origin = "http://127.0.0.1:" + a.port;
    const run = (order: string) =>
      fetch(origin + "/api/studio/crew", {
        method: "POST",
        headers: {
          origin,
          authorization: "Bearer owner",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          kind: "native",
          employee: "studio-researcher",
          order,
        }),
      });
    assert.equal((await run("unknown")).status, 403);
    assert.equal((await run("codex")).status, 409);
    assert.equal(requests, 1);
    assert.equal(new Runner(lab).list("studio").used, 0);
  } finally {
    s.close();
  }
});
