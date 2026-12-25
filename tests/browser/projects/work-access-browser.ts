import { chromium, type Locator } from "playwright-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { auditWork } from "../shared/workAccess";
const browser = await chromium.launch({ channel: "chrome" });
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
    throw Error("No provider");
  },
  undefined,
  true,
);
const failures: string[] = [];
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  for (const width of [375, 768, 1440]) {
    const page = await browser.newPage({
      viewport: { width, height: 800 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => failures.push(e.message));
    await page.addInitScript({
      content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
    });
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    const check = (label: string) => auditWork(page, width, label, failures);
    const focus = async (el: Locator) =>
      el.evaluate((e) => e === document.activeElement);
    const tabTo = async (el: Locator, reverse = false) => {
      for (let i = 0; i < 55; i++) {
        if (await focus(el)) return;
        await page.keyboard.press(reverse ? "Shift+Tab" : "Tab");
      }
      throw Error("Unreachable control " + el);
    };
    const enlarge = async (root: Locator, label: string) => {
      const overflow = await root.evaluate((el) => {
        const sizes = Array.from(el.querySelectorAll<HTMLElement>("*"))
          .filter(
            (n) =>
              n instanceof HTMLElement &&
              !!n.offsetWidth &&
              !n.matches(".workSr") &&
              (n.matches("button,input,textarea,select") ||
                Array.from(n.childNodes).some(
                  (c) => c.nodeType === 3 && c.textContent?.trim(),
                )),
          )
          .map((n) => [n, parseFloat(getComputedStyle(n).fontSize)] as const);
        for (const [n, size] of sizes) n.style.fontSize = size * 2 + "px";
        return [el, ...sizes.map(([n]) => n)]
          .filter(
            (e) =>
              e.clientWidth > 0 &&
              e.scrollWidth > e.clientWidth + 2 &&
              !e.matches("input,textarea,select"),
          )
          .map((e) => [e.tagName, e.className, e.scrollWidth, e.clientWidth])
          .slice(0, 12);
      });
      if (overflow.length)
        failures.push(JSON.stringify([width, label, overflow]));
      await page.screenshot({
        path: ".data/work-large-" + label + "-" + width + ".png",
      });
    };
    await page.goto(
      "http://127.0.0.1:" + address.port + "/workspace/studio/work",
    );
    const launch = page.getByRole("button", { name: "Explore a sample audit" });
    await launch.waitFor();
    await check("brief");
    await tabTo(launch);
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("region", { name: "Sample website audit" });
    const row = dialog.getByRole("button", { name: /Inspect task 2/ });
    await row.waitFor();
    await check("review");
    assert.match(
      await dialog
        .getByRole("table", { name: "Visits by month" })
        .ariaSnapshot(),
      /1,120/,
    );
    const add = dialog.getByRole("button", { name: "Add task" });
    await tabTo(add);
    await page.keyboard.press("Enter");
    const form = page.getByRole("dialog", { name: "Add task" });
    await form.waitFor();
    await check("assignment");
    await enlarge(form, "assignment");
    await page.keyboard.press("Escape");
    await form.waitFor({ state: "hidden" });
    assert(await focus(add));
    await tabTo(row);
    await page.keyboard.press("Enter");
    await dialog.locator("article:focus").waitFor();
    await page.keyboard.press("Shift+Tab");
    const back = dialog.getByRole("button", { name: "Back to tasks" });
    assert(await focus(back));
    await page.keyboard.press("Enter");
    if (!(await focus(row)))
      failures.push(width + " return missed selected row");
    await enlarge(dialog, "review");
    await page.keyboard.press("Enter");
    await dialog.locator("article:focus").waitFor();
    const head = dialog.locator(".practiceHeading");
    const visible = async (el: Locator) => {
      const [bar, box] = await Promise.all([
        head.boundingBox(),
        el.boundingBox(),
      ]);
      assert(bar && box);
      if (box.y < bar.y + bar.height - 1 || box.y >= 799)
        failures.push(
          width + " covered " + el + " " + JSON.stringify([bar, box]),
        );
    };
    await visible(dialog.locator("article:focus"));
    await page.screenshot({
      path: ".data/work-large-evidence-" + width + ".png",
    });
    await page.keyboard.press("Shift+Tab");
    await visible(back);
    await page.keyboard.press("Enter");
    assert(await focus(row));
    await visible(row);
    assert(
      await row.evaluate((el) => getComputedStyle(el).outlineStyle !== "none"),
    );
    assert.equal(
      await dialog.evaluate(
        (el) =>
          el
            .getAnimations({ subtree: true })
            .filter((a) => a.playState === "running").length,
      ),
      0,
    );
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert(await focus(launch));
    assert.equal(calls, 0);
    console.log(width, failures.slice(-4));
    await page.close();
  }
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
assert.deepEqual(failures, []);
