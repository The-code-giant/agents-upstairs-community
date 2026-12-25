import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("empty dashboard stays empty on restart and lists only owner-created companies", async () => {
  const dir = mkdtempSync(join(tmpdir(), "companyos-reset-"));
  try {
    for (let i = 0; i < 3; i++) {
      const lab = new Lab(join(dir, "test.sqlite"), false);
      const server = serve(lab, "fixture");
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      try {
        const addr = server.address();
        if (!addr || typeof addr === "string") throw Error();
        const origin = "http://127.0.0.1:" + addr.port,
          headers = {
            authorization: "Bearer fixture",
            origin,
            "content-type": "application/json",
          };
        const get = async (path: string) =>
          fetch(origin + "/api/" + path, { headers });
        const list = await (await get("portfolio")).json();
        assert.equal(
          (await (await get("progress")).json()).businesses.length,
          list.length,
        );
        assert.equal(list.length, i === 2 ? 1 : 0);
        assert.equal(
          lab.db.prepare("select count(*) n from staff_rosters").get()?.n,
          list.length,
        );
        assert.equal((await get("studio")).status, 404);
        if (i === 1) {
          const response = await fetch(origin + "/api/portfolio", {
            method: "POST",
            headers,
            body: JSON.stringify({
              kind: "create",
              template: {
                name: "Example",
                type: "Shop",
                job: "Manage stock",
                employee: "Researcher",
                role: "Analyst",
                contact: "Contact",
                signal: "Stock report",
              },
            }),
          });
          assert.equal(response.status, 201);
        }
        if (i === 2) assert.equal(list[0].name, "Example");
      } finally {
        server.close();
        lab.db.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
