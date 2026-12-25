import { chromium } from "playwright-core";
import { once } from "node:events";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { destinations } from "../../../src/app/routes.ts";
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
    calls++;
    throw Error("Unexpected model call");
  },
);
const browser = await chromium.launch({ channel: "chrome" });
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const base = "http://127.0.0.1:" + addr.port + "/workspace/studio/";
  const failures: string[] = [];
  for (const width of [1440, 1060, 375]) {
    const page = await browser.newPage({
      viewport: { width, height: 940 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4500);
    page.on("pageerror", (e) => failures.push(e.message));
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    for (const path of [
      "portfolio",
      ...destinations.map(([id]) => id).filter((id) => id !== "portfolio"),
      "manager?view=workflows",
    ]) {
      await page.goto(base + path);
      await page.locator("main").first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
      const info = await page.evaluate(() => {
        const summaries = Array.from(
          document.querySelectorAll("main summary"),
        ).filter(
          (s) => s.checkVisibility() && s.getBoundingClientRect().height,
        );
        return {
          overflow: document.documentElement.scrollWidth - innerWidth,
          labels: summaries.map((s) => [
            s.textContent?.trim().slice(0, 22),
            Math.round(s.getBoundingClientRect().height),
            getComputedStyle(s).fontSize,
            s.parentElement?.className,
          ]),
        };
      });
      if (width === 1440 || info.overflow > 1)
        console.log(width, path, JSON.stringify(info));
      for (const [label, height] of info.labels)
        if (Number(height) < 40)
          failures.push(path + " " + label + " " + height);
      if (info.overflow > 1) failures.push(width + " " + path);
      if (
        [
          "portfolio",
          "runner",
          "team",
          "memory",
          "extensions",
          "progress",
          "manager?view=workflows",
          "automations",
          "history",
          "usage",
        ].includes(path)
      )
        await page.screenshot({
          path: ".data/sweep-" + width + "-" + path.split("?")[0] + ".png",
        });
    }
    await page.goto(base + "portfolio");
    const create = page.getByRole("button", {
      name: "Create a company",
      exact: true,
    });
    await create.click();
    const form = page.locator("#portfolioCreate");
    assert(
      await form
        .locator("input")
        .first()
        .evaluate((s) => document.activeElement === s),
    );
    await page.screenshot({ path: ".data/create-" + width + ".png" });
    await page.keyboard.press("Escape");
    await create.evaluate(
      (el) =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    assert(await create.evaluate((el) => document.activeElement === el));
    await create.click();
    for (const field of await form.locator("input").all())
      await field.fill("Alder Studio");
    await form.getByRole("button", { name: "Create workspace" }).click();
    await form.getByRole("alert").waitFor();
    await form.getByLabel("Business name").fill("Orchard " + width);
    await form.getByRole("button", { name: "Create workspace" }).click();
    await page.getByRole("heading", { name: "Orchard " + width }).waitFor();
    await page.goto(base + "progress");
    const row = page.locator("summary").first();
    await row.focus();
    await page.keyboard.press("Enter");
    assert(await row.evaluate((s) => s.parentElement?.hasAttribute("open")));
    await page.keyboard.press("Space");
    assert(!(await row.evaluate((s) => s.parentElement?.hasAttribute("open"))));
    await page.close();
  }
  assert.equal(calls, 0);
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
