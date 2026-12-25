import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { once } from "node:events";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        return {
          status: "ok",
          tokens: 5,
          text:
            ++calls === 1
              ? "Sample draft"
              : JSON.stringify({
                  action: "finish",
                  reason: "Reviewed by manager",
                }),
        };
      },
    );
    const runner = new Runner(lab);
    const desk = new OfficeService(new Conversations(runner));
    runner.holds.change("studio", true, 0);
    desk.start("studio", {
      goal: "Review starter project",
      id: randomUUID(),
      employee: "studio-researcher",
      limit: 2,
      due: "",
      recall: false,
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const p = await browser.newPage({ viewport: { width, height: 920 } });
    const errors: string[] = [];
    try {
      const a = server.address();
      assert(a && typeof a === "object");
      p.on("pageerror", (e) => errors.push(e.message));
      p.setDefaultTimeout(6500);
      await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
      await p.goto("http://127.0.0.1:" + a.port + "/workspace/studio/work");
      const btn = (name: string) =>
        p.getByRole("button", { name, exact: true });
      await btn("AI runs paused").click();
      const dialog = p.getByRole("dialog", { name: "Run controls" });
      await dialog.getByText("In queue · 1 project · 0 workflows").waitFor();
      assert(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      await dialog.screenshot({ path: ".data/dispatch-" + width + ".png" });
      p.once("dialog", (d) => d.dismiss());
      await btn("Resume this company").press("Enter");
      assert(runner.holds.state("studio").held);
      assert.equal(calls, 0);
      p.once("dialog", (d) => d.accept());
      await btn("Resume this company").press("Enter");
      await btn("Pause this company").waitFor();
      await btn("Close").click();
      await btn("Review and accept").press("Enter");
      await btn("Accept internal result").waitFor();
      const expiry = desk.list("studio")[0].reviewUntil;
      assert(expiry);
      await p.clock.setFixedTime(new Date(expiry));
      await btn("Accept internal result").click();
      await p.getByText(/This review expired/).waitFor();
      assert.equal(await btn("Accept internal result").count(),0);
      assert.equal(calls, 2);
      assert.equal(desk.list("studio")[0].state, "Ready");
      assert.deepEqual(errors, []);
      console.log(
        width,
        "queue count, declined resume, confirmed dispatch, draft and review, owner decision waiting passed",
      );
    } finally {
      await p.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
