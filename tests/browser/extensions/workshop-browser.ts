import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { Registry } from "../../../server/extensions/extensions";
import { Staff } from "../../../server/team/staff";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    const prompts: string[] = [];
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
          tokens: 12,
          text: p.includes("Internal fictional exercise")
            ? p.includes("Mark overdue quotes")
              ? p.includes("late quote")
                ? "Past due"
                : "On time"
              : "Unknown"
            : p.includes("AUTHOR")
              ? "Flag a missing deadline and ask for a date."
              : "Date needed. Please provide a deadline.",
        };
      },
    );
    lab.db
      .prepare("INSERT OR REPLACE INTO limit_controls VALUES(?,0,1)")
      .run("studio");
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const addr = server.address();
      assert(addr && typeof addr !== "string");
      const url =
        "http://127.0.0.1:" + addr.port + "/workspace/studio/extensions";
      const reg = new Registry(lab.db, new Staff(lab.db));
      const errors: string[] = [];
      const open = async () => {
        const page = await browser.newPage({
          viewport: { width, height: 940 },
        });
        page.setDefaultTimeout(6000);
        page.on("pageerror", (e) => errors.push(e.message));
        page.on("request", (r) => {
          if (!r.url().startsWith(new URL(url).origin + "/"))
            errors.push(r.url());
        });
        await page.addInitScript(() =>
          sessionStorage.setItem("owner", "fixture"),
        );
        await page.goto(url);
        const pane = page.locator(".skillWorkshop");
        await pane.getByText("Create a skill with Maya Chen").press("Enter");
        await pane.getByLabel("Skill name").waitFor();
        return {
          page,
          pane,
          button: (name: string | RegExp) =>
            pane.getByRole("button", { name, exact: typeof name === "string" }),
        };
      };
      const { page, pane, button } = await open();
      await button("Try an example").click();
      await pane.getByLabel("Checklist steps").fill("");
      await button("Save draft").click();
      await button(/Ask Maya Chen for a draft/).click();
      await pane.getByText(/Suggestion saved/).waitFor();
      assert(!prompts[0].includes("Tomorrow"));
      await button(/Test checklist/).click();
      await pane.getByText("Phrase checks passed").waitFor();
      assert(!prompts[1].includes("Date needed"));
      assert.equal(reg.list("studio").installed.length, 0);
      assert(await button("Approve and activate").isDisabled());
      assert(await pane.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await pane.screenshot({ path: ".data/workshop-" + width + ".png" });
      const b = await open();
      await b.pane
        .getByLabel("Checklist steps")
        .fill("Flag missing prices and deadlines.");
      await b.button("Save draft").click();
      await b.pane.getByText(/Draft saved/).waitFor();
      await pane.getByRole("checkbox").check();
      const conflict = page.waitForResponse(
        (r) => r.url().endsWith("/extensions") && r.status() === 409,
      );
      await button("Approve and activate").click();
      await conflict;
      await pane.getByText(/employee or access changed/).waitFor();
      assert.equal(reg.list("studio").installed.length, 0);
      assert.equal(prompts.length, 2);
      await button("Reload drafts").click();
      await button(/Test checklist/).click();
      await pane.getByText("Phrase checks passed").waitFor();
      await pane.getByRole("checkbox").check();
      await button("Approve and activate").click();
      await pane.getByText(/Checklist activated/).waitFor();
      assert.equal(
        reg.list("studio").installed[0].spec.skill,
        "Flag missing prices and deadlines.",
      );
      assert.equal(reg.list("cloud").installed.length, 0);
      assert.equal(prompts.length, 3);
      await pane
        .getByLabel("Checklist steps")
        .fill("Mark overdue quotes. Flag missing deadlines.");
      await button("Save revision").click();
      await button(/Test checklist/).click();
      await pane.getByText("Compare with installed checklist").click();
      await pane.getByLabel("Fresh case 1").fill("A late quote for the store");
      await pane.getByLabel("Exact answer 1").fill("Past due");
      await pane
        .getByLabel("Fresh case 2")
        .fill("Quote arrived before the deadline");
      await pane.getByLabel("Exact answer 2").fill("On time");
      await button(/Compare · up to/).press("Enter");
      await pane.getByText("Revision improved the score").waitFor();
      assert.equal(prompts.length, 8);
      assert(!prompts.some((p) => p.includes("Past due")));
      await page.reload();
      await pane.getByText("Create a skill with Maya Chen").press("Enter");
      const receipt = pane.locator(".trialReceipt");
      await receipt.getByText("Comparison receipt").click();
      assert(await pane.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await receipt.screenshot({ path: ".data/comparison-" + width + ".png" });
      assert(await button("Approve and activate").isDisabled());
      await pane.getByRole("checkbox").check();
      await button("Approve and activate").click();
      await pane.getByText(/Checklist activated/).waitFor();
      assert.match(reg.list("studio").installed[0].spec.skill, /Mark overdue/);
      await pane.getByText("Advanced editor").click();
      await pane.getByLabel("Draft JSON").fill('{"extra":"bad"}');
      await button("Apply JSON").click();
      await pane.getByText(/six original/).waitFor();
      assert.deepEqual(errors, []);
      await b.page.close();
      await page.close();
      console.log(
        width,
        "draft, test, stale tab, activation, invalid editor input passed",
      );
    } finally {
      server.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
