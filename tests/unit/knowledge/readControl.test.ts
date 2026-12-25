import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { test } from "node:test";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { PatchDesk } from "../../../server/research/patchDesk.ts";
import { PageReader } from "../../../server/research/publicPage.ts";
import { WebsiteEvidence } from "../../../plugins/prospects/websiteEvidence.ts";
import { Positioning } from "../../../plugins/prospects/positioning.ts";
import { ReportPacks } from "../../../server/reports/reportPacks.ts";
import { AnalyticsDesk } from "../../../server/reports/analyticsDesk.ts";

const page = {
  kind: "readPage",
  employee: "studio-researcher",
  confirm: true,
  url: "https://juniper.example/services",
};
const cases = [
  ["patches", { kind: "open" }],
  ["desk", page],
  ["website-evidence", { kind: "preview" }],
  ["positioning", { kind: "preview" }],
  ["extensions", { kind: "reportPack", input: { op: "read" } }],
  ["extensions", { kind: "analyticsDesk", input: { op: "inspect" } }],
  ["drain", page],
  ["slow", page],
] as const;
for (const [route, body] of cases)
  test(
    "Tool read lifetime · " + route + " " + body.kind,
    { timeout: 6000 },
    async (t) => {
      const lab = new Lab(":memory:", true);
      const server = serve(lab, "fixture");
      let start!: (signal: AbortSignal) => void,
        finish!: () => void,
        attempts = 0;
      const entered = new Promise<AbortSignal>((r) => (start = r));
      const gate = new Promise<void>((r) => (finish = r));
      const stub = async (...args: unknown[]) => {
        attempts++;
        const signal = args.find((a) => a instanceof AbortSignal);
        assert(signal instanceof AbortSignal);
        start(signal);
        await gate;
        return { value: "discard-late-result" };
      };
      t.mock.method(PatchDesk.prototype, "run", stub);
      t.mock.method(PageReader.prototype, "preview", stub);
      t.mock.method(WebsiteEvidence.prototype, "run", stub);
      t.mock.method(Positioning.prototype, "run", stub);
      t.mock.method(ReportPacks.prototype, "read", stub);
      t.mock.method(AnalyticsDesk.prototype, "act", stub);
      t.after(async () => {
        finish();
        await server.drain();
        lab.db.close();
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert(address && typeof address !== "string");
      const origin = "http://127.0.0.1:" + address.port;
      const headers = {
        origin,
        authorization: "Bearer fixture",
        "content-type": "application/json",
      };
      const post = (route: string, data: unknown) =>
        fetch(origin + "/api/" + route, {
          method: "POST",
          headers,
          body: JSON.stringify(data),
        });
      const change = (scope: string, held = true, revision = 0) =>
        post("holds", { scope, held, revision });
      if (route === "slow") {
        const received = once(server, "request");
        const req = request(origin + "/api/studio/desk", {
          method: "POST",
          headers,
        });
        const response = once(req, "response");
        req.write("{");
        await received;
        const pause = await change("studio");
        const row = (await pause.json()).find(
          (r: { scope: string }) => r.scope === "studio",
        );
        assert.equal((await change("studio", false, row.revision)).status, 200);
        req.end(JSON.stringify(body).slice(1));
        const [reply] = await response;
        reply.resume();
        assert.equal(reply.statusCode, 400);
        assert.equal(attempts, 0);
        return;
      }
      const result = post(
        "studio/" + (route === "drain" ? "desk" : route),
        body,
      ).catch(() => null);
      const signal = await Promise.race([
        entered,
        result.then((res) => {
          throw Error("Early response " + res?.status);
        }),
      ]);
      if (route === "drain") {
        assert.equal(await server.drain(20), false);
        assert(signal.aborted);
        assert.equal(await result, null);
        finish();
        assert.equal(await server.drain(1000), true);
        return;
      }
      const other = await change("cloud");
      assert.equal(other.status, 200);
      assert(!signal.aborted);
      const pause = await change("studio");
      assert(signal.aborted);
      const rows = await pause.json();
      const row = rows.find((r: { scope: string }) => r.scope === "studio");
      assert.equal(row.pendingReads, route === "patches" ? 0 : 1);
      assert.equal(row.pendingPatches, route === "patches" ? 1 : 0);
      assert.equal(row.pendingRequests, 1);
      assert.equal(
        rows.find((r: { scope: string }) => r.scope === "cloud").pendingReads,
        0,
      );
      assert.equal((await change("studio", false, row.revision)).status, 409);
      finish();
      const reply = await result;
      assert(reply && !reply.ok);
      assert.doesNotMatch(await reply.text(), /discard-late-result/);
      assert.equal((await change("studio", false, row.revision)).status, 200);
      assert.equal(attempts, 1);
    },
  );
