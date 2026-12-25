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
      async () => ({
        status: "ok",
        tokens: 3,
        text:
          ++calls === 1
            ? "Draft inventory"
            : JSON.stringify({ action: "finish", reason: "Reviewed" }),
      }),
    );
    const r = new Runner(lab),
      desk = new OfficeService(new Conversations(r));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const p = await browser.newPage({ viewport: { width, height: 900 } });
    const errors: string[] = [];
    try {
      const a = server.address();
      assert(a && typeof a === "object");
      const base = "http://127.0.0.1:" + a.port + "/workspace/studio/";
      p.setDefaultTimeout(6500);
      p.on("pageerror", (e) => errors.push(e.message));
      await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
      const worker = "studio-researcher";
      const name = desk.person("studio", worker).name;
      const inspect = () =>
        p
          .getByRole("button", { name: /^Inspect / })
          .filter({ hasText: name })
          .first()
          .press("Enter");
      const btn = (name: string) =>
        p.getByRole("button", { name, exact: true });
      await p.goto(base + "team");
      await inspect();
      p.once("dialog", (d) => d.dismiss());
      await btn("Pause employee").press("Enter");
      assert(!r.holds.employee("studio", worker).held);
      p.once("dialog", (d) => d.accept());
      await btn("Pause employee").click();
      await btn("Resume employee").waitFor();
      assert(await btn("Assign work").isDisabled());
      const dialog = p.locator(".orgInspector");
      assert.equal(await dialog.getByText(/Find skills for/).count(), 1);
      assert(
        await btn("Message").evaluate(
          (el) => getComputedStyle(el).whiteSpace === "nowrap",
        ),
      );
      assert(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      await p.screenshot({ path: ".data/employee-" + width + ".png" });
      await p.reload();
      await inspect();
      await btn("Resume employee").waitFor();
      await btn("Message").click();
      await p
        .getByText(/paused. Resume in Team to send/)
        .first()
        .waitFor();
      const held = r.holds.employee("studio", worker);
      r.holds.change(held.scope, false, held.revision);
      desk.start("studio", {
        goal: "Draft inventory",
        employee: worker,
        id: randomUUID(),
        due: "",
        recall: false,
        limit: 3,
      });
      r.holds.change(held.scope, true, r.holds.current(held.scope).revision);
      await p.goto(base + "work");
      await p.getByText(/is paused. Open Team/).waitFor();
      assert.equal(calls, 0);
      await p.goto(base + "team");
      await inspect();
      p.once("dialog", (d) => d.accept());
      await btn("Resume employee").press("Enter");
      await btn("Pause employee").waitFor();
      await p.waitForFunction(async () => {
        const res = await fetch("/api/studio/desk", {
          headers: { Authorization: "Bearer fixture" },
        });
        return (await res.json()).projects[0].state === "Ready";
      });
      assert.equal(calls, 2);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "declined pause, confirmed hold, reload, chat, queued project and explicit resume passed",
      );
    } finally {
      await p.close();
      server.closeAllConnections();
      server.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
