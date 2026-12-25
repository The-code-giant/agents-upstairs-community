import { readFileSync } from "node:fs";
import { auditWork } from "../shared/workAccess";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { serve } from "../../../server/http";
import { Lab } from "../../../server/lab";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:"),
      prompts: string[] = [];
    const finish = JSON.stringify({ action: "finish", reason: "Checked" });
    const queue = [
      "Draft",
      JSON.stringify({ action: "revise", reason: "Check consent" }),
      "Verified consent",
      finish,
      "Checked outreach",
      finish,
    ];
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async (_, p) => {
        prompts.push(p);
        return { status: "ok", tokens: 5, text: queue.shift() };
      },
    );
    lab.db
      .prepare("INSERT OR REPLACE INTO limit_controls VALUES(?,0,1)")
      .run("studio");
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const page = await browser.newPage({ viewport: { width, height: 940 } });
    try {
      const addr = server.address();
      assert(addr && typeof addr === "object");
      const url = "http://127.0.0.1:" + addr.port + "/workspace/studio/";
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(10000);
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.addInitScript({
        content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
      });
      await page.goto(url + "work");
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const goal = "Check outreach request",
        rule = "Verify the consent record.";
      const setup = async () => {
        await page.getByLabel("Project goal").fill(goal);
        await page.getByLabel("Who starts?").selectOption("studio-researcher");
      };
      await setup();
      await button("Start project").click();
      await page
        .getByText("Review and accept")
        .click({ timeout: 25000 });
      await button("Accept internal result").click();
      await page.getByLabel("Reusable guidance").fill(rule);
      const card = page.locator(".lessonEditor").first();
      await card.locator("summary").click();
      await card.screenshot({ path: ".data/lesson-editor-" + width + ".png" });
      assert(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      assert(await button("Save lesson").isDisabled());
      await button("Defer").press("Enter");
      await page.getByText(/Deferred · Only you/).waitFor();
      await page.goto(url + "memory");
      await page.getByRole("button", { name: /^Deferred/ }).click();
      assert.equal(
        await page.getByLabel("Reusable guidance").inputValue(),
        rule,
      );
      await button("Check scope").press("Enter");
      await page.getByText("10 scope checks passed").waitFor();
      await page.getByLabel("Reusable guidance").fill("Check something else");
      assert(await button("Save lesson").isDisabled());
      await page.getByLabel("Reusable guidance").fill(rule);
      await button("Check scope").click();
      await page.getByText("See test cases").click();
      await page.getByText("Different employee").waitFor();
      const failures: string[] = [];
      await auditWork(page, width, "lesson-trial", failures);
      assert.deepEqual(failures, []);
      await page.screenshot({ path: ".data/lesson-trial-" + width + ".png" });
      await page
        .getByText("Deferred · Only you can see this draft.")
        .scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: ".data/lesson-notebook-" + width + ".png",
      });
      assert(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      assert.equal(prompts.length, 4);
      if (width === 375) {
        await page.goto(url + "work");
        await button("Check scope").click();
      }
      await page.getByText("Compare answers offline").click();
      const input = async (label: string, value: string) =>
        page.getByLabel(label, { exact: true }).fill(value);
      await input("Example 1", "Full consent on file for sample customer");
      await input("Expected answer 1", "Eligible");
      await input("Example 2", "Sample customer opted out");
      await input("Expected answer 2", "Blocked");
      await button("Lock expected answers").press("Enter");
      await input("Before · Case 1", "Eligible");
      await input("After · Case 1", "Eligible");
      await input("Before · Case 2", "Eligible");
      await input("After · Case 2", "Blocked");
      await button("Score answers").click();
      await page.getByText("More matches on these two cases").waitFor();
      const scores = page.getByRole("region", { name: "Answer comparison" });
      await auditWork(page, width, "answer-score", failures);
      assert.deepEqual(failures, []);
      assert.equal(prompts.length, 4);
      await scores.screenshot({ path: ".data/answer-score-" + width + ".png" });
      await button("Save lesson").click();
      await (
        width === 375 ? button("Replace lesson") : button("Withdraw lesson")
      ).waitFor();
      await page.goto(url + "memory");
      await button("Withdraw lesson").waitFor();
      await scores.waitFor();
      await page.getByText(/No recorded assignments used version 1/).waitFor();
      await card.locator("summary").click();
      await card.screenshot({ path: ".data/lesson-record-" + width + ".png" });
      assert(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await page.goto(url + "work");
      await page
        .getByLabel("Reusable guidance")
        .fill("Check the dated consent record.");
      const keep = page.getByRole("checkbox", { name: /Keep a recovery copy/ });
      assert(!(await keep.isChecked()));
      await button("Check scope").click();
      await page.getByText("10 scope checks passed").waitFor();
      await keep.check();
      assert(await button("Replace lesson").isDisabled());
      await button("Check scope").click();
      page.once("dialog", (d) => d.accept());
      await button("Replace lesson").click();
      await page.getByText(/Current lesson · v2/).waitFor();
      await page.goto(url + "memory");
      await button("Review previous version").press("Enter");
      const recovery = page.getByRole("region", { name: "Lesson recovery" });
      await recovery.getByText(rule, { exact: true }).waitFor();
      await button("Cancel").press("Enter");
      await page.locator(".lessonRecovery button:focus").waitFor();
      await button("Review previous version").click();
      await button("Restore as v3").waitFor();
      await auditWork(page, width, "recovery", failures);
      assert.deepEqual(failures, []);
      assert(
        await recovery.evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
      );
      await recovery.screenshot({
        path: ".data/lesson-recovery-" + width + ".png",
      });
      await button("Restore as v3").press("Enter");
      await page.getByText(/v3 · Available by request/).waitFor();
      assert.equal(await recovery.count(), 0);
      await page.goto(url + "work");
      await button("+ New project").click();
      await setup();
      await page.locator(".briefOptions > summary").click();
      const field = page.locator("select[name=lessonId]");
      assert.equal(await field.inputValue(), "");
      await page.getByLabel("Project goal").fill("Check payroll request");
      assert.equal(await field.count(), 0);
      await setup();
      assert.equal(await field.inputValue(), "");
      assert.equal(await field.locator("option").count(), 2);
      await field.selectOption({ index: 1 });
      await button("Start project").click();
      await page
        .getByText("Review and accept")
        .waitFor({ timeout: 20000 });
      assert(prompts[4].includes(rule));
      assert(!prompts[5].includes(rule));
      const work = page.url();
      await page.goto(url + "memory");
      const results=page.locator(".lessonOutcomes");
      await results.waitFor({timeout:25000});
      await results.locator("summary").focus();
      await page.keyboard.press("Enter");
      await results.getByText("Waiting for you",{exact:true}).waitFor();
      await results.getByText(/1 draft · 0 returned for changes · 1 passed review/).waitFor();
      await results.getByText(/Writer usage · 5 tokens/).waitFor();
      assert.equal(await results.locator("article").count(),1);
      assert(await results.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await results.screenshot({path:".data/lesson-use-"+width+".png"});
      await auditWork(page,width,"lesson outcomes",failures);
      assert.deepEqual(failures,[]);
      await results.getByRole("link").press("Enter");
      await page.getByText("Review and accept").waitFor();
      await page.goto(url+"memory");
      page.once("dialog", (d) => d.accept());
      await button("Withdraw lesson").click();
      await page.getByText(/v3 · Withdrawn/).waitFor();
      await page.goto(work);
      await page.locator(".projectMemoryAlert").waitFor();
      assert.equal(prompts.length, 6);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "correction review, explicit lesson, unrelated goal, withdrawal and stale review passed",
      );
    } catch (e) {
      console.error((await page.locator("body").innerText()).slice(-1100));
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
