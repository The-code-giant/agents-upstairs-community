import { test } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { prospects } from "../../../plugins/prospects/prospects.ts";
import { once } from "node:events";

test("owner review counts stay local, enforce company grants and distinguish broken sources from zero", async () => {
  const lab = new Lab(":memory:"),
    host = serve(lab, "fixture");
  try {
    host.listen(0, "127.0.0.1");
    await once(host, "listening");
    const address = host.address();
    assert(address && typeof address !== "string");
    const url = (o: string) =>
      "http://127.0.0.1:" + address.port + "/api/" + o + "/owner-brief";
    const headers = { authorization: "Bearer fixture" };
    const read = async (o = "studio") => {
      const res = await fetch(url(o), { headers });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-store");
      return await res.json();
    };
    assert.equal((await fetch(url("studio"))).status, 401);
    assert.equal((await fetch(url("unknown"), { headers })).status, 403);
    assert.equal((await read()).sales, "disabled");
    prospects(lab.db, "studio", { kind: "enable" });
    assert.deepEqual((await read()).sales, { replies: 0, decisions: 0 });
    const before = lab.db.prepare("SELECT total_changes() AS n").get();
    lab.db.exec(
      "INSERT INTO prospects VALUES('studio','sensitive.invalid','invalid')",
    );
    const invalid = await read();
    assert.equal(invalid.sales, "unavailable");
    assert(!JSON.stringify(invalid).includes("sensitive"));
    assert.equal((await read("cloud")).sales, "disabled");
    assert.equal(
      Number(lab.db.prepare("SELECT total_changes() AS n").get()?.n),
      Number(before?.n) + 1,
    );
  } finally {
    await host.drain();
    lab.db.close();
  }
});
