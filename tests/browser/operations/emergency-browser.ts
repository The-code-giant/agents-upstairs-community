import { ReceiptHooks } from "../../../server/extensions/receiptHooks.ts";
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
    const hooks = new ReceiptHooks(
      lab.db,
      (o) => runner.holds.state(o).held,
      runner.holds.recovery,
    );
    const { digest, publisher } = hooks.preview("starter");
    hooks.act("studio", { op: "install", file: "starter", digest, publisher });
    const journal = () => hooks.list("studio").items[0];
    hooks.act("studio", { op: "enable", generation: journal().generation });
    runner.holds.change("studio", true, 0);
    const refs = [randomUUID(), randomUUID()];
    for (const ref of refs) {
      lab.db
        .prepare("INSERT INTO receipt_events VALUES(?,?,?,?,?,?,'pending')")
        .run("studio", journal().id, journal().generation, ref, 2, Date.now());
    }
    desk.start("studio", {
      goal: "Review starter project",
      id: randomUUID(),
      employee: "studio-researcher",
      limit: 2,
      due: "",
      recall: false,
    });
    desk.start("studio", {
      goal: "Keep on hold",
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
      await dialog.getByText("In queue · 2 projects · 0 workflows").waitFor();
      p.on("dialog", (d) => d.accept());
      await dialog.locator(".stopNow").last().press("Enter");
      const review = btn("Record review and stay paused");
      await review.waitFor();
      assert(await review.isDisabled());
      await dialog.getByRole("checkbox").press("Space");
      await review.press("Enter");
      await btn("Run local check").press("Enter");
      await dialog.getByText("Local check passed").waitFor();
      assert.equal(calls, 0);
      assert.equal(
        await dialog.getByRole("checkbox", { checked: true }).count(),
        0,
      );
      await dialog
        .getByRole("checkbox", { name: /Review starter/ })
        .press("Space");
      const entries = dialog.getByRole("checkbox", { name: /Journal entry/ });
      assert.equal(await entries.count(), 2);
      await entries.last().press("Space");
      await btn("Lift pause · 2 selected").scrollIntoViewIfNeeded();
      assert(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      await p.screenshot({ path: ".data/emergency-" + width + ".png" });
      await btn("Lift pause · 2 selected").press("Enter");
      await dialog.getByText(/Held separately/).waitFor();
      assert.equal(journal().deferred, 1);
      assert.equal(journal().recent[0].project, refs[1]);
      await btn("Close").click();
      await p.reload();
      await p
        .getByText(/Recovery hold/)
        .first()
        .waitFor();
      await p.locator('button[title="Review starter project"]').click();
      await p.getByText("Review and accept").first().waitFor();
      await desk.resume("studio");
      assert.equal(calls, 2);
      assert.equal(
        desk.list("studio").find((p) => p.goal === "Review starter project")!
          .state,
        "Ready",
      );
      await p.goto(
        "http://127.0.0.1:" + a.port + "/workspace/studio/extensions",
      );
      await p
        .locator("summary")
        .filter({ hasText: "Decision journals" })
        .press("Enter");
      await p.getByText(/One entry is on recovery hold/).waitFor();
      assert.equal(journal().pending, 1);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "keyboard check, explicit release and deferred project passed",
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
