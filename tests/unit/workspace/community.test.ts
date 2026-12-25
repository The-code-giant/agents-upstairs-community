import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { readFileSync } from "node:fs";
test("independent Community install and revocation with no provider or CRM credentials", async () => {
  const lab = new Lab(":memory:");
  const s = serve(lab, "test");
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  try {
    const a = s.address();
    if (!a || typeof a === "string") throw Error();
    const origin = "http://127.0.0.1:" + a.port;
    const query = async (path: string, data?: object) => {
      const r = await fetch(origin + "/api/" + path, {
        method: data ? "POST" : "GET",
        headers: {
          authorization: "Bearer test",
          origin,
          "content-type": "application/json",
        },
        body: data ? JSON.stringify(data) : undefined,
      });
      assert.ok(r.ok, path + " " + r.status);
      return r.json();
    };
    const { id } = await query("portfolio", {
      kind: "create",
      template: {
        name: "River",
        type: "Publishing",
        job: "Review releases",
        role: "Writer",
        employee: "Editor",
        contact: "verified author",
        signal: "current draft",
      },
    });
    const wf = id + "/workflows";
    const bundle = JSON.parse(readFileSync("sdk/example.json", "utf8"));
    const p = await query(wf, { kind: "inspect", bundle });
    assert.equal((await query(wf)).grants.length, 0);
    const [g] = (
      await query(wf, {
        kind: "install",
        bundle,
        pin: p.publisherKey,
        confirm: true,
        employees: Array(2).fill(id + "-researcher"),
      })
    ).grants;
    const m = await query(wf, {
      kind: "plan",
      generation: g.generation,
      objective: "Review next release",
    });
    assert.equal(m.office, id);
    assert.equal((await query("studio/workflows")).grants.length, 0);
    await query(wf, { kind: "remove", generation: g.generation });
    assert.equal((await query(wf)).grants.length, 0);
    const report = await query("progress");
    assert.equal(report.insights, undefined);
    assert.equal(report.used, 0);
    assert.equal(report.businesses.filter((b: any) => b.source).length, 0);
  } finally {
    s.close();
    lab.db.close();
  }
});
