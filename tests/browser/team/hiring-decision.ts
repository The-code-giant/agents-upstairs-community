import { auditWork } from "../shared/workAccess";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { once } from "node:events";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { serve } from "../../../server/http";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 768, 375]) {
    const lab = new Lab(":memory:");
    let runs = 0;
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        runs++;
        throw Error("offline");
      },
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const team = new Runner(lab).team;
    const roster = () => team.visibleRoster("studio");
    const before = roster().length;
    const page = await browser.newPage({ viewport: { width, height: 920 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(5000);
    try {
      await page.addInitScript({
        content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
      });
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/team",
      );
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const key = async (name: string) => button(name).press("Enter");
      const field = page.getByLabel("Employee", { exact: true }).last();
      await key("Add team member");
      await field.waitFor();
      assert.equal(
        await page.getByLabel("Existing team").isVisible(),
        width >= 1200,
      );
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      await page.screenshot({ path: ".data/team-hire-" + width + ".png" });
      await field.fill("Nora Ellis");
      await page
        .getByLabel("Department", { exact: true })
        .last()
        .fill("Insights");
      if (width >= 1200) {
        await page
          .locator(".unitBoard")
          .getByRole("button", { name: /^Maya Chen/ })
          .press("Enter");
        assert.equal(
          await page.getByLabel("Reports to", { exact: true }).inputValue(),
          "Maya Chen",
        );
      }
      await page.locator(".seat .hireSettings summary").click();
      await page.getByLabel("Reasoning effort").selectOption("high");
      let deny = true;
      let expire = true;
      await page.route("**/api/studio/desk", async (route) => {
        const req = route.request();
        if (
          !expire ||
          req.method() !== "POST" ||
          req.postDataJSON().kind !== "reviewStructure"
        )
          return route.continue();
        if (deny) {
          deny = false;
          return route.fulfill({ status: 403, body: "" });
        }
        const response = await route.fetch();
        const review = await response.json();
        expire = false;
        await route.fulfill({
          response,
          json: { ...review, expires: Date.now() - 1 },
        });
      });
      await key("Review hire");
      await page.getByText(/don’t have permission to review/).waitFor();
      await page.locator(".hireConsent p:focus").waitFor();
      assert.equal(await button("Approve hire").count(), 0);
      assert.equal(roster().length, before);
      await key("Keep as draft");
      await key("Resume draft");
      assert.equal(await field.inputValue(), "Nora Ellis");
      await key("Review hire");
      await page.getByText(/This review expired/).waitFor();
      assert.equal(await button("Approve hire").count(), 0);
      await key("Review again");
      assert.equal(await field.inputValue(), "Nora Ellis");
      await key("Review hire");
      await button("Approve hire").waitFor();
      const view = page.locator(".hiringDecision");
      await view.getByText("high", { exact: true }).waitFor();
      assert.match(await view.innerText(), /Office manager/);
      assert.equal(await roster().length, before);
      if (width >= 1200) {
        await view
          .locator(".unitBoard")
          .getByRole("button", { name: /^Nora Ellis/ })
          .waitFor();
        assert.match(
          await view.locator(".pendingHire").innerText(),
          /Reports to Maya Chen/,
        );
        await key("Current");
        assert.equal(await view.locator(".pendingHire").count(), 0);
        await key("Proposed");
        await view
          .locator(".unitBoard")
          .getByRole("button", { name: /^Nora Ellis/ })
          .waitFor();
        assert.equal(roster().length, before);
      }
      if (width < 1100) {
        await key("Compare teams");
        await view.locator(".pendingHire").waitFor();
        await key("Current");
        assert.equal(await view.locator(".pendingHire").count(), 0);
        await key("Proposed");
        await auditWork(page, width, "Mobile comparison", errors);
        await view.locator(".pendingHire").press("Enter");
        await view.locator("h2:focus").waitFor();
        assert(!(await view.locator(".reviewCanvas").isVisible()));
      }
      await auditWork(page, width, "Review hire", errors);
      await page.screenshot({ path: ".data/decision-first-" + width + ".png" });
      await page.screenshot({
        path: ".data/decision-" + width + ".png",
        fullPage: true,
      });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      await key("Check seats and access ↓");
      await view.locator(".hireConsent h3:focus").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".proposedSeat input:focus").waitFor();
      assert.equal(await field.inputValue(), "Nora Ellis");
      await key("Review hire");
      await key("Keep as draft");
      await button("Resume draft").waitFor();
      await page.reload();
      await key("Resume draft");
      await key("Review hire");
      // Mutate only after the server has issued the review we intend to invalidate.
      await button("Approve hire").waitFor();
      team.apply("studio", {
        kind: "ownerHire",
        role: "Researcher",
        name: "Rina",
        specialty: "Design",
      });
      await key("Approve hire");
      await view.getByRole("alert").waitFor();
      assert.equal(roster().length, before + 1);
      await key("Keep as draft");
      await key("Review current team and recover 1 hire");
      assert.equal(await field.inputValue(), "Nora Ellis");
      await key("Review team changes");
      await view.getByText("high", { exact: true }).waitFor();
      const slot = await view
        .locator(".hireBio .orgPortrait")
        .getAttribute("data-portrait");
      await key("Approve team changes");
      await button("Add team member").waitFor();
      assert.equal(roster().length, before + 2);
      assert.equal(String(roster().at(-1)?.portrait), slot);
      assert.equal(roster().at(-1)?.name, "Nora Ellis");
      assert.equal(runs, 0);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "keyboard, portrait, park, stale recovery and approval passed",
      );
    } catch (e) {
      console.log((await page.locator("body").innerText()).slice(-660));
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
