import { chromium } from "playwright-core";
import { once } from "node:events";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    let calls = 0,
      queues = 0;
    const lab = new Lab(":memory:");
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        calls++;
        return {
          status: "ok",
          tokens: 21,
          text: JSON.stringify({
            deliverable: "Evidence and Options. Risks and Recommendation.",
            lesson: "Check availability.",
            nextStep: "Review the brief.",
            uncertainty: "Counts unknown.",
          }),
        };
      },
    );
    const page = await browser.newPage({ viewport: { width, height: 880 } });
    page.setDefaultTimeout(6500);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (req) => {
      if (
        req.url().endsWith("/workflows") &&
        req.method() === "POST" &&
        req.postDataJSON().kind === "queue"
      )
        queues++;
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const a = server.address();
      assert(a && typeof a === "object");
      const base = "http://127.0.0.1:" + a.port + "/workspace/";
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(base + "studio/manager?view=workflows");
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const goal = page.getByLabel("Manager goal");
      const prompt = "Review the available options for next quarter";
      await goal.fill(prompt);
      await button("Explore example workflow").click();
      page.once("dialog", (d) => d.accept());
      await button("Trust and install").click();
      const input = page.getByLabel("What should this team deliver?");
      await input.fill("Draft a weekly inventory brief.");
      const check = page.getByLabel("Include approved workflow lessons");
      await check.check();
      await button("Review assignment").click();
      const dialog = page.getByRole("dialog", {
        name: "Review workflow assignment",
      });
      await dialog.waitFor();
      assert.equal(await dialog.locator("li").count(), 2);
      assert.match(await dialog.innerText(), /Evidence, Options/);
      assert.doesNotMatch(
        await dialog.innerText(),
        /"grant"|\[object|undefined/,
      );
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert(await input.evaluate((e) => e === document.activeElement));
      await button("Review assignment").click();
      await dialog.waitFor();
      await page.reload();
      assert.equal(await input.inputValue(), "Draft a weekly inventory brief.");
      assert.equal(await goal.inputValue(), prompt);
      assert(!(await check.isChecked()));
      assert.equal(await dialog.count(), 0);
      await page.goto(base + "cloud/manager?view=workflows");
      assert.equal(await goal.inputValue(), "");
      await page.goto(base + "studio/manager?view=workflows");
      assert.equal(await input.inputValue(), "Draft a weekly inventory brief.");
      await page.route("**/studio/workflows", async (route) => {
        if (
          route.request().method() !== "POST" ||
          route.request().postDataJSON().kind !== "plan"
        )
          return route.continue();
        const response = await route.fetch(),
          json = await response.json();
        json.grant.generation = "replacement";
        await route.fulfill({ response, json });
      });
      await button("Review assignment").press("Enter");
      await page.getByText(/Couldn’t prepare the review/).waitFor();
      assert.equal(await dialog.count(), 0);
      await page.unroute("**/studio/workflows");
      await button("Review assignment").click();
      await button("Edit goal").press("Enter");
      await input.fill(
        "Compare two options for changing our inventory process.",
      );
      await button("Review assignment").press("Enter");
      await dialog.waitFor();
      assert(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      assert(await dialog.locator("h2").isVisible());
      assert(
        await dialog
          .locator(".flowIntro")
          .evaluate(
            (e) =>
              e.getBoundingClientRect().top >= 0 &&
              e.getBoundingClientRect().bottom <= innerHeight,
          ),
      );
      await dialog.screenshot({
        path: ".data/workflow-review-" + width + ".png",
      });
      assert.equal(calls, 0);
      assert.equal(queues, 0);
      await page.route("**/studio/workflows", async (route) => {
        const req = route.request();
        if (req.method() !== "POST" || req.postDataJSON().kind !== "queue")
          return route.continue();
        await route.continue({
          postData: JSON.stringify({
            ...req.postDataJSON(),
            digest: "obsolete",
          }),
        });
      });
      await button("Authorize workflow").press("Enter");
      await page.getByText(/Start wasn’t confirmed/).waitFor();
      assert.equal(calls, 0);
      assert.equal(queues, 1);
      assert.equal(
        await input.inputValue(),
        "Compare two options for changing our inventory process.",
      );
      await page.unroute("**/studio/workflows");
      await button("Review assignment").press("Enter");
      await button("Authorize workflow").evaluate((el) => {
        (el as HTMLButtonElement).click();
        (el as HTMLButtonElement).click();
      });
      await page.getByText(/Assignment submitted/).waitFor();
      await page
        .getByText("Ready for owner", { exact: true })
        .waitFor({ timeout: 15000 });
      assert.equal(await input.inputValue(), "");
      assert.equal(queues, 2);
      assert.equal(calls, 2);
      await input.fill(
        "Compare two options for changing our inventory process.",
      );
      await button("Review assignment").press("Enter");
      await dialog.getByText(/Already on the work board/).waitFor();
      assert(await button("Authorize workflow").isDisabled());
      await page.keyboard.press("Escape");
      await page.evaluate(() =>
        window.dispatchEvent(new CustomEvent("locked")),
      );
      assert(
        await page.evaluate(
          () =>
            !Object.keys(sessionStorage).some(
              (k) => k.startsWith("draft-") || k.startsWith("workflow-text:"),
            ),
        ),
      );
      assert.deepEqual(errors, []);
      console.log(
        width,
        "draft retention, isolation, stale reply, cancel, stale approval rejection, two steps, duplicate prevention and lock passed",
      );
    } finally {
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
