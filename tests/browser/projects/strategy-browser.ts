import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { planReviewLabel } from "../../../src/projects/workLookup";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:"),
      prompts: string[] = [],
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
          tokens: 4,
          text:
            prompts.length === 3 || prompts.length === 6
              ? "Research summary"
              : prompts.length === 4 || prompts.length === 7
                ? JSON.stringify({
                    action: "finish",
                    reason:
                      prompts.length === 4
                        ? "Research finished"
                        : "Review resumed",
                  })
                : JSON.stringify({
                    action: "assign",
                    employee: "Maya Chen",
                    task:
                      prompts.length === 1
                        ? "Compare channels"
                        : "Compare Canadian channels",
                    reason: "Maya specializes in evidence gathering.",
                    criteria: "Show three risks.",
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
    const base = "http://127.0.0.1:" + addr.port + "/workspace/studio/";
    const page = await browser.newPage({ viewport: { width, height: 940 } });
    page.setDefaultTimeout(8000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    try {
      await page.goto(base + (width === 1440 ? "manager" : "work"));
      if (width === 1440) {
        await button("Plan a task").click();
        await page
          .getByLabel("What should the team deliver?")
          .fill("Research advertising channels");
      } else {
        await page.getByLabel("Project goal").waitFor();
        await page
          .getByLabel("Project goal")
          .fill("Research advertising channels");
      }
      await page.getByLabel("Review the plan first").check();
      await page
        .getByLabel(width === 1440 ? "Max Codex runs" : "Maximum Codex runs")
        .selectOption("3");
      await button("Request plan only").press("Enter");
      if (width === 1440) await button("Open in Work ↗").click();
      const card = page.locator(".planReview");
      await card.getByText("Compare channels", { exact: true }).waitFor();
      assert.equal(prompts.length, 1);
      await page.goto(base + "decisions");
      await page.reload();
      await card.getByText("Ask for a different plan").press("Enter");
      await page
        .getByLabel("What should change in the plan?")
        .fill("Canada only");
      assert(await button("Approve assignment").isDisabled());
      await button("Request new plan · 1 run").press("Enter");
      await card
        .getByText("Compare Canadian channels", { exact: true })
        .waitFor();
      assert.equal(prompts.length, 2);
      assert.match(prompts[1], /Canada only/);
      const allow = card.getByRole("checkbox", { name: /Allow 1 more run/ });
      assert(await button("Approve assignment").isDisabled());
      await allow.press("Space");
      assert(await allow.isChecked());
      await page.goto(base + "manager");
      await page.reload();
      await page
        .getByLabel("Message", { exact: true })
        .fill("What do you need from me?");
      await button("Send").click();
      await page
        .getByText("You · " + planReviewLabel)
        .first()
        .waitFor();
      assert.equal(prompts.length, 2);
      await page.screenshot({ path: ".data/plan-return-" + width + ".png" });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await page.getByText("Tasks & team", { exact: true }).press("Enter");
      await page
        .locator(".personProject button.hqProject")
        .filter({ hasText: "Research advertising channels" })
        .filter({ hasText: planReviewLabel })
        .press("Enter");
      await page.waitForURL(/\/work\b/);
      await card
        .getByText("Compare Canadian channels", { exact: true })
        .waitFor();
      assert(!(await allow.isChecked()));
      assert(await button("Approve assignment").isDisabled());
      assert.equal(prompts.length, 2);
      await allow.focus();
      await allow.check();
      assert(await allow.isChecked());
      assert(await button("Approve assignment").isEnabled());
      await card.screenshot({ path: ".data/strategy-" + width + ".png" });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await button("Approve assignment").press("Enter");
      await card.waitFor({ state: "detached" });
      await page.goto(base + "work");
      await page
        .getByText(/Research finished/)
        .first()
        .waitFor();
      assert.equal(prompts.length, 4);
      await button("+ New project").click();
      await page
        .getByLabel("Project goal")
        .fill("Draft a comparison for internal use");
      await page.getByLabel("Maximum Codex runs").selectOption("2");
      await button("Start project").click();
      const offer = page.getByRole("group", { name: "Project run allowance" });
      await offer.waitFor({ timeout: 15000 });
      await page
        .getByLabel("Project feedback")
        .fill("Please finish the review");
      assert.equal(prompts.length, 6);
      assert(await button("Resume").isDisabled());
      await offer
        .getByRole("checkbox", { name: /Allow 1 more run/ })
        .press("Space");
      await offer.screenshot({ path: ".data/run-offer-" + width + ".png" });
      await button("Resume").press("Enter");
      await page
        .getByText("Review resumed", { exact: true })
        .first()
        .waitFor({ timeout: 15000 });
      assert.equal(prompts.length, 7);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "plan, decisions, restart, revise, approve, draft, manager review",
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
