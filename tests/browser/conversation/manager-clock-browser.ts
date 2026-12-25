import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Runner } from "../../../server/runtime/runner.ts";
import { Heartbeats } from "../../../server/operations/heartbeats.ts";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0,
      posts = 0;
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        calls++;
        throw Error("No inference");
      },
      undefined,
      true,
    );
    const h = new Heartbeats(new Runner(lab));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const page = await browser.newPage({ viewport: { width, height: 920 } });
    page.setDefaultTimeout(6000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (r.method() === "POST") posts++;
    });
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    try {
      const panel = page.locator(".autoDesk");
      const btn = (name: string) =>
        panel.getByRole("button", { name, exact: true });
      const input = panel.getByLabel("Check assignments");
      const person = "studio-researcher";
      const open = async () => {
        await panel
          .getByRole("combobox", { name: "Employee", exact: true })
          .selectOption(person);
        await btn("Heartbeats").click();
        await input.waitFor();
      };
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/automations",
      );
      await open();
      await input.selectOption("manager");
      await panel.getByText(/Check hourly with open work/).waitFor();
      assert.equal(posts, 0);
      await btn("Allow manager rule").press("Enter");
      await panel.getByText(/Next due/).waitFor();
      const first = h.list("studio")[person];
      assert.equal(first.minutes, 60);
      assert.equal(h.tick(first.due), 1);
      await page.reload();
      await open();
      await panel.getByText(/Now every 4 hours/).waitFor();
      assert.equal(await input.inputValue(), "manager");
      assert(await btn("Manager rule saved").isDisabled());
      const card = panel.locator('[data-profile="heartbeat"]');
      assert(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await card.screenshot({ path: ".data/manager-clock-" + width + ".png" });
      await input.selectOption("240");
      await btn("Save heartbeat").press("Enter");
      await panel.locator(".heartbeatPolicy").waitFor({ state: "detached" });
      await panel.getByText(/Saving will end/).waitFor({ state: "detached" });
      assert.equal(h.list("studio")[person].delegation, undefined);
      assert.equal(posts, 2);
      assert.equal(calls, 0);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "opt-in, change explanation, reload, revoke to same fixed interval, no inference passed",
      );
    } catch (e) {
      console.log((await page.locator("body").innerText()).slice(-600));
      throw e;
    } finally {
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
