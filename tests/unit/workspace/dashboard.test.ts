import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
test("paired service shares the desktop DB, rejects replay, bad origins and workspace pause", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "dashboard-")), "data.sqlite");
  const desktop = new Lab(path),
    web = new Lab(path);
  let valid = true;
  const server = serve(
    web,
    "session",
    "dist",
    () => !!web.db.prepare("SELECT paused FROM duty_control").get()?.paused,
    undefined,
    (t) => {
      if (!valid || t !== "good") return false;
      valid = false;
      return true;
    },
  );
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error();
    const base = "http://127.0.0.1:" + addr.port;
    const pair = (origin: string) =>
      fetch(base + "/api/pair", {
        method: "POST",
        headers: { origin, "x-pair": "good" },
      });
    assert.equal((await pair("http://example.org")).status, 403);
    assert.equal((await fetch(base + "/api/portfolio")).status, 401);
    const key = await (await pair(base)).text();
    assert.equal(key, "session");
    assert.equal((await pair(base)).status, 403);
    const get = () =>
      fetch(base + "/api/portfolio", {
        headers: { authorization: "Bearer " + key },
      });
    desktop.db
      .prepare("INSERT INTO profiles VALUES(?,?,?)")
      .run("studio", "Shared", "Review");
    assert.equal((await (await get()).json())[0].name, "Shared");
    desktop.db.exec("UPDATE duty_control SET paused=1");
    assert.equal((await get()).status, 423);
  } finally {
    server.close();
    web.db.close();
    desktop.db.close();
  }
});

import { chromePair } from "../../../server/workspace/chromePair.ts";
test("Chrome launch uses the selected loopback port and one short-lived ticket", () => {
  let now = 1;
  const opened: { url: URL; fail: () => void }[] = [];
  const pair = chromePair(4398, (url, fail) => opened.push({ url: new URL(url), fail }), () => now);
  assert.equal(pair.consume(""), false);
  const show = () => {
    pair.show();
    const { url } = opened.at(-1)!;
    assert.equal(url.origin + url.pathname + url.search, "http://127.0.0.1:4398/");
    assert.match(url.hash, /^#pair=[a-zA-Z0-9_-]{32}$/);
    return url.hash.slice(6);
  };
  const first = show();
  const second = show();
  opened[0].fail();
  assert.equal(pair.consume(first), false);
  assert.equal(pair.consume(second), true);
  assert.equal(pair.consume(second), false);
  const expired = show();
  now += 60_000;
  assert.equal(pair.consume(expired), false);
  const failed = show();
  opened.at(-1)!.fail();
  assert.equal(pair.consume(failed), false);
});
