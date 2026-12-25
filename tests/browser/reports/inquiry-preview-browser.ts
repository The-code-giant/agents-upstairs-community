import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import type { Page } from "playwright-core";
const browser = await chromium.launch({ channel: "chrome" });
const failures: string[] = [];
try {
  for (const [width, height] of [
    [1440, 900],
    [375, 800],
  ]) {
    const lab = new Lab(":memory:", true);
    let calls = 0;
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        calls++;
        throw Error("no provider");
      },
      undefined,
      true,
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr === "object");
    const page = await browser.newPage({
      viewport: { width, height },
      timezoneId: "America/Vancouver",
      reducedMotion: "reduce",
    });
    try {
      page.setDefaultTimeout(4500);
      page.on("pageerror", (e) => failures.push(e.message));
      await page.addInitScript({
        content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
      });
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/automations",
      );
      await testDuty(page);
      assert.equal(
        lab.db
          .prepare(
            "SELECT count(*) n FROM report_schedules WHERE status='Draft' AND json_extract(rule,'$.inquiries')=1",
          )
          .get()?.n,
        1,
      );
      assert.equal(calls, 0);
      console.log(width, failures);
    } finally {
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
assert.deepEqual(failures, []);

async function testDuty(page: Page) {
  const desk = page.locator(".autoDesk");
  await desk.waitFor();
  const type = desk.getByRole("combobox", { name: "Report type" });
  const time = desk.getByLabel("Local time");
  const preview = desk.getByRole("button", { name: "Preview schedule" });
  const save = desk.getByRole("button", { name: "Save report draft" });
  const ok = page.getByText("Test time offline");
  const vis = (l: ReturnType<Page["locator"]>) =>
    l.filter({ visible: true }).count();
  const gated = async () =>
    !(await vis(save)) ||
    (await save.isDisabled()) ||
    (await save.getAttribute("aria-disabled")) === "true";
  const fits = async () => {
    const vw = page.viewportSize()!.width;
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    );
    assert.ok(over <= 1, `page overflows ${over}px`);
    for (const c of [type, time, preview, save]) {
      if (!(await vis(c))) continue;
      const b = (await c.boundingBox())!;
      assert.ok(b && b.x >= 0 && b.x + b.width <= vw + 1, "control clipped");
    }
  };

  for (const c of [type, time, preview])
    assert.equal(await vis(c), 1, "one visible control");
  assert.equal(await vis(ok), 0, "no success before preview");
  assert.ok(await gated(), "save gated initially");
  await fits();

  await time.fill("");
  assert(await preview.isDisabled());
  assert.equal(await vis(ok), 0, "invalid preview must not succeed");
  assert.ok(await gated(), "save gated after failed preview");

  await type.selectOption("inquiries");
  assert.equal(await type.inputValue(), "inquiries");
  await time.fill("09:00");
  await preview.click();
  await ok.first().waitFor({ state: "visible" });
  assert.equal(await vis(ok), 1, "single success notice");
  assert.ok(!(await gated()), "save unlocked by preview");
  await fits();

  await time.fill("10:30");
  await ok.first().waitFor({ state: "hidden", timeout: 2000 });
  assert.ok(await gated(), "time change re-gates save");

  await preview.click();
  await ok.first().waitFor({ state: "visible" });
  await save.press("Enter");
  await desk.getByText(/Draft saved/).waitFor();
  await page.reload();
  await desk.waitFor();

  const saved = desk.locator(".reportSchedule");
  await saved.getByText(/Inquiry reviews and digest.*Draft/).waitFor();
  assert.equal(
    await vis(saved.getByRole("button", { name: "Enable reports" })),
    1,
  );
  assert.equal(
    await vis(saved.getByRole("button", { name: "Pause reports" })),
    0,
  );
  assert.match(await saved.innerText(), /10:30/);
}
