import { chromium } from "playwright-core";
import { once } from "node:events";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { serve } from "../../../server/http.ts";
import type { Outcome } from "../../../server/runtime/cli.ts";
import assert from "node:assert/strict";

const b = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        throw Error("Unexpected inference");
      },
    );
    const page = await b.newPage({ viewport: { width, height: 930 } });
    page.setDefaultTimeout(9500);
    let finish!: (o: Outcome) => void;
    const signal = new Promise<Outcome>((r) => (finish = r));
    const r = new Runner(lab, () => signal);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const a = server.address();
    assert(a && typeof a === "object");
    const origin = "http://127.0.0.1:" + a.port;
    const path = origin + "/api/studio/workers";
    const headers = {
      origin,
      authorization: "Bearer fixture",
      "content-type": "application/json",
    };
    const task = r.run("studio", {
      employee: "studio-researcher",
      event: "practice",
      chain: ["codex"],
    });
    const other = r.run("cloud", {
      employee: "cloud-researcher",
      event: "private-cloud",
      chain: ["codex"],
    });
    try {
      assert.equal((await fetch(path)).status, 401);
      const diagnostic=origin+"/api/studio/diagnostics";
      const bodyFor=JSON.stringify({person:"studio-researcher"});
      assert.equal((await fetch(diagnostic,{method:"POST",body:bodyFor})).status,401);
      assert.equal((await fetch(diagnostic,{method:"POST",headers:{...headers,origin:"https://example.invalid"},body:bodyFor})).status,403);
      assert.equal((await fetch(diagnostic,{method:"POST",headers,body:JSON.stringify({person:"cloud-researcher"})})).status,400);
      const response = await fetch(path, { headers });
      const [active] = await response.json();
      assert(!("lease" in active || "pid" in active || "checkpoint" in active));
      assert.equal(active.session,"peer");
      assert(!("binding" in active || "body" in active || "goal" in active));
      const body = JSON.stringify({ event: "practice", handle: active.handle });
      assert.equal(
        (
          await fetch(origin + "/api/cloud/workers", {
            method: "POST",
            headers,
            body,
          })
        ).status,
        409,
      );
      assert.equal(
        (
          await fetch(path, {
            method: "POST",
            headers: { ...headers, origin: "https://example.invalid" },
            body,
          })
        ).status,
        403,
      );
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(origin + "/workspace/studio/runner");
      const panel = page.getByRole("region", { name: "Worker activity" });
      await panel.getByText("Running", { exact: true }).waitFor();
      assert.equal(await panel.locator("li").count(), 1);
      await panel.getByText("Another runner in this session").waitFor();
      await page.route("**/studio/workers",route=>route.abort(),{times:1});
      await panel.getByRole("button",{name:"Refresh activity"}).click();
      await panel.getByText(/Couldn’t refresh worker/).waitFor();
      await panel.getByText(/Couldn’t refresh worker/).waitFor({state:"hidden"});
      assert(
        !(await page.locator("body").innerText()).includes("private-cloud"),
      );
      const cancel = panel.getByRole("button", { name: "Cancel this run" });
      await cancel.press("Enter");
      await panel.getByRole("button", { name: "Keep running" }).click();
      assert.equal(r.workers.list("studio")[0].requested, null);
      await cancel.click();
      await panel.screenshot({ path: ".data/worker-" + width + ".png" });
      assert(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await panel
        .getByRole("button", { name: "Confirm cancellation" })
        .press("Enter");
      await panel.getByText("Cancellation requested").waitFor();
      assert.equal(
        (await fetch(path, { method: "POST", headers, body })).status,
        409,
      );
      finish({ status: "ok", tokens: 50, text: "Late reply marker" });
      assert.equal((await task).state, "Canceled");
      assert.equal((await other).state, "Awaiting review");
      await panel.getByText(/Recent interruptions and cancellations/).press("Enter");
      await panel.getByText("Result blocked").waitFor();
      await page.reload();
      await panel.getByText(/Recent interruptions and cancellations/).click();
      await panel.getByText("Result blocked").waitFor();
      assert(
        !(await page.locator("body").innerText()).includes("Late reply marker"),
      );
      await panel.getByRole("button",{name:"Check employee usage"}).press("Enter");
      await panel.getByText("50 tokens reported").waitFor();
      const filter=panel.getByRole("combobox",{name:"Employee",exact:true});
      assert.equal(await filter.inputValue(),"studio-researcher");
      assert(await filter.evaluate(el=>document.activeElement===el));
      await filter.selectOption("studio-manager");
      await panel.getByText(/No recorded attempts/).waitFor();
      await filter.selectOption("studio-researcher");
      await panel.getByText("Canceled · result blocked",{exact:true}).waitFor();
      await panel.getByText("Redacted JSON").press("Enter");
      const json=await panel.locator(".diagnostics pre").innerText();
      assert.doesNotMatch(json,/Late reply|practice|cloud|studio|lease|fixture/);
      assert.equal(JSON.parse(json).rows.length,1);
      await panel.locator(".diagnostics").screenshot({path:".data/diag-"+width+".png"});
      assert(await panel.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
      await page.route("**/diagnostics",route=>route.abort(),{times:1});
      await panel.getByText("Refresh timeline").press("Enter");
      await panel.getByText(/Timeline unavailable/).waitFor();
      assert.equal(await panel.locator(".diagnostics pre").count(),0);
      await panel.getByText("Retry timeline").press("Enter");
      await panel.getByText("Canceled · result blocked",{exact:true}).waitFor();
      console.log(
        width,
        "worker scope, cancel confirmation, late result, restart view passed",
      );
    } finally {
      finish({ status: "canceled" });
      await Promise.allSettled([task, other]);
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await b.close();
}
