import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { localDay } from "../../../server/operations/companyGoals";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    const prompts: string[] = [],
      errors: string[] = [];
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async (_, p) => {
        prompts.push(p);
        return {
          status: "ok",
          tokens: 5,
          text:
            prompts.length === 1
              ? "Publish an FAQ internally."
              : JSON.stringify({
                  action: "finish",
                  reason: "Checked the outline",
                }),
        };
      },
    );
    lab.db
      .prepare("INSERT OR REPLACE INTO limit_controls VALUES(?,0,1)")
      .run("studio");
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const page = await browser.newPage({ viewport: { width, height: 960 } });
    page.setDefaultTimeout(9000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    const panel = page.locator("#companyGoals");
    const button = (name: string) =>
      panel.getByRole("button", { name, exact: true });
    const label = (name: string) => panel.getByLabel(name);
    const check = async (stage: string) => {
      await panel.screenshot({
        path: ".data/goals-" + stage + "-" + width + ".png",
      });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
    };
    try {
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/work",
      );
      await panel.locator(".goalToggle").press("Enter");
      await label("Goal name").fill("Faster support responses");
      await label("Metric and unit").fill("Median hours to reply");
      await label("Starting value").fill("24");
      await label("Target value").fill("6");
      await label("Review date").fill(localDay());
      await check("setup");
      await button("Save goal").press("Enter");
      await panel.getByText(/No measurements/).waitFor();
      await panel
        .locator(".goalSummary")
        .getByText(/Review due/)
        .waitFor();
      assert.equal(prompts.length, 0);
      await page
        .getByLabel("Project goal")
        .fill("Write an internal FAQ outline");
      await page.getByLabel("Supports company goal").selectOption({ index: 1 });
      await page.getByLabel("Who starts?").selectOption("studio-researcher");
      await page
        .getByRole("button", { name: "Start project", exact: true })
        .click();
      await page.getByText("Review and accept").press("Enter");
      await page
        .getByRole("button", { name: "Accept internal result" })
        .click();
      await page.getByText("Acceptance record").waitFor();
      await panel.getByText(/No measurements/).waitFor();
      await panel.locator(".goalToggle").click();
      await page.locator("#goalProject article .goalTrace").first().click();
      await panel.getByText(/Accepted internally/).waitFor();
      await button("Measure").click();
      await label("Observed value").fill("5.5");
      await label("Evidence and source").fill(
        "December support report · 42 resolved requests",
      );
      await label("Related accepted draft").selectOption({ index: 1 });
      await check("measure");
      await button("Record measurement").click();
      await panel.getByText(/Owner measurement/).waitFor();
      await button("Measure").click();
      assert(await button("Record measurement").isDisabled());
      await label("Correct the latest").check();
      await label("Observed value").fill("5.25");
      await label("Evidence and source").fill(
        "Corrected report · one duplicate removed",
      );
      await label("Related accepted draft").selectOption({ index: 1 });
      await button("Save correction").click();
      await panel.getByText(/Corrected report/).waitFor();
      await button("Review").click();
      const tomorrow = new Date(Date.parse(localDay()) + 86400000)
        .toISOString()
        .slice(0, 10);
      assert.equal(
        await label("Next review date").getAttribute("min"),
        tomorrow,
      );
      await label("Next review date").fill(localDay());
      assert.equal(
        await label("Next review date").evaluate((el) =>
          (el as HTMLInputElement).checkValidity(),
        ),
        false,
      );
      await label("Founder decision").selectOption("Achieved");
      await label("Decision reason").fill(
        "Weekly report confirmed the target.",
      );
      await button("Save decision").click();
      await panel.locator(".goalSummary").getByText("Achieved").waitFor();
      await page.reload();
      await panel.locator(".goalToggle").click();
      await button("History").click();
      await panel.getByText(/Weekly report/).waitFor();
      await check("history");
      await panel
        .getByText(/View accepted task/)
        .first()
        .click();
      await page.locator("#goalProject article:focus").waitFor();
      await button("Review").click();
      assert.equal(await label("Founder decision").inputValue(), "Reopen");
      const other = await browser.newPage();
      await other.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await other.goto(page.url());
      const goals = other.locator("#companyGoals");
      await goals.locator(".goalToggle").click();
      await goals.getByRole("button", { name: "Review", exact: true }).click();
      await goals.getByLabel("Next review date").fill(tomorrow);
      await goals
        .getByLabel("Decision reason")
        .fill("Recheck after another week");
      await goals.getByRole("button", { name: "Save decision" }).click();
      await goals.locator(".goalSummary").getByText("Active").waitFor();
      await other.close();
      await page.bringToFront();
      await panel
        .locator(".goalSummary")
        .getByText("Active")
        .waitFor({ timeout: 14000 });
      assert.equal(await label("Founder decision").inputValue(), "Continue");
      await label("Next review date").fill("2099-06-01");
      await label("Decision reason").fill("Continue monitoring");
      await button("Save decision").click();
      await panel
        .locator(".goalSummary")
        .getByText(/2099-06-01/)
        .waitFor();
      await button("Review").click();
      await label("Founder decision").selectOption("Achieved");
      const change = await browser.newPage();
      await change.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await change.goto(page.url());
      const remote = change.locator("#companyGoals");
      await remote.locator(".goalToggle").click();
      await remote
        .getByRole("button", { name: "Measure", exact: true })
        .click();
      await remote.getByLabel("Correct the latest").check();
      await remote.getByLabel("Observed value").fill("9");
      await remote
        .getByLabel("Evidence and source")
        .fill("Reconciliation changed result");
      await remote.getByRole("button", { name: "Save correction" }).click();
      await remote.getByText(/Reconciliation changed/).waitFor();
      await change.close();
      await page.bringToFront();
      await panel
        .getByText(/This goal changed while/)
        .waitFor({ timeout: 14000 });
      assert.equal(await label("Founder decision").inputValue(), "Continue");
      assert(await button("Save decision").isDisabled());
      assert.equal(prompts.length, 2);
      assert.doesNotMatch(
        prompts.join(" "),
        /Faster support responses|Median hours to reply/,
      );
      assert.deepEqual(errors, []);
      console.log(
        width,
        "goal, linked task, independent approval, measurement, decision, reload and history passed",
      );
    } catch (e) {
      console.log(
        prompts.length,
        (await page.locator("body").innerText()).slice(0, 900),
      );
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
