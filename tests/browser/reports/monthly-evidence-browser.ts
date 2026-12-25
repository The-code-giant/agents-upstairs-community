import { auditWork } from "../shared/workAccess";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { chart, organize } from "../../../server/team/organization";
import { serve } from "../../../server/http";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 768, 390, 375]) {
    const lab = new Lab(":memory:");
    const task = "Compare monthly visits";
    const steps = [
      "Site navigation checked.",
      {
        action: "handoff",
        employee: "Maya Chen",
        task,
        criteria: "Compare complete months",
        reason: "Review the figures.",
      },
      "March had 120 more visits than February.",
      { action: "finish", reason: "Both months are covered." },
      "Check the pricing link and track monthly changes.",
      { action: "finish", reason: "Recommendations checked." },
      "March rose from 1000 to 1120 visits.",
      { action: "finish", reason: "Updated figures checked." },
      "Report both totals alongside the pricing link.",
      { action: "finish", reason: "Revised recommendations checked." },
    ];
    let calls = 0;
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        const result = steps[calls++];
        if (!result) throw Error("Unexpected run");
        return {
          status: "ok",
          tokens: 1,
          text: typeof result === "string" ? result : JSON.stringify(result),
        };
      },
    );
    try {
      const r = new Runner(lab);
      r.setEnforcement("studio", false, r.capacity("studio").version, true);
      const c = new Conversations(r);
      const writer = r.team
        .apply("studio", {
          kind: "ownerHire",
          role: "Researcher",
          name: "Jess",
          specialty: "Design",
        })
        .employees.at(-1)!.id;
      organize(
        c,
        "studio",
        chart(c, "studio").map((x) => ({
          ...x,
          department: x.name === "Jess" ? "Discovery" : "Analysis",
        })),
        true,
      );
      await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
      const addr = server.address();
      assert(addr && typeof addr !== "string");
      const page = await browser.newPage({
        viewport: { width, height: 930 },
        locale: "en-US",
      });
      page.setDefaultTimeout(6000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript({
        content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
      });
      const audit = (label: string) => auditWork(page, width, label, errors);
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      const origin = "http://127.0.0.1:" + addr.port;
      page.on("request", (r) => {
        if (!r.url().startsWith(origin + "/")) errors.push(r.url());
      });
      await page.goto(origin + "/workspace/studio/work");
      const options = page.locator(".briefOptions > summary");
      await options.waitFor();
      const readers = page.getByLabel("Ask two readers");
      assert(!(await readers.isVisible()));
      assert(
        await page.getByRole("button", { name: "Start project" }).isDisabled(),
      );
      await page
        .getByText("Internal work only", { exact: true })
        .first()
        .waitFor();
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await page.screenshot({ path: ".data/first-project-" + width + ".png" });
      if (width < 1120) {
        await page.locator(".briefActions").scrollIntoViewIfNeeded();
        await page.screenshot({
          path: ".data/first-confirm-" + width + ".png",
        });
      }
      await options.press("Enter");
      assert(await readers.isVisible());
      await page.getByLabel("Use relevant saved notes").check();
      await options.press("Space");
      await options.getByText("Saved notes enabled").waitFor();
      await options.press("Enter");
      await page.getByLabel("Use relevant saved notes").uncheck();
      await page.getByLabel("Project goal").fill("Website audit");
      await page.getByLabel("Who starts?").selectOption(writer);
      await page.getByLabel("Maximum Codex runs").selectOption("5");
      await page.locator(".readSwitch summary").first().click();
      await page.getByLabel("Optional second result").fill(task);
      await page.getByText("Add reference material", { exact: true }).click();
      const csv = "Month,Visits\n2025-02,1000\n2025-03,1120";
      await page.getByLabel("Reference file").setInputFiles({
        name: "visits.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(csv),
      });
      await page.getByText("Monthly chart available after review").waitFor();
      assert.equal(calls, 0);
      await page.getByRole("button", { name: "Start project" }).click();
      const card = page.locator("article[data-inspected=true]");
      const graph = card.locator(".monthlyChart");
      await card
        .getByText("Both months are covered.")
        .waitFor({ timeout: 20000 });
      await graph.getByText("+12%").waitFor();
      assert.deepEqual(await graph.locator("td:last-child").allInnerTexts(), [
        "1,000",
        "1,120",
      ]);
      await audit("project");
      const index = page.locator("#workIndex");
      const nav = page.getByRole("navigation", { name: "Project navigation" });
      await nav.getByRole("button", { name: /Closed/ }).press("Enter");
      await nav.getByText(/No matching projects/).waitFor();
      await nav.getByRole("button", { name: /For review/ }).press("Enter");
      await nav.getByRole("button", { name: /Website audit/ }).waitFor();
      const toggle = page.getByRole("button", { name: "Filter & sort" });
      assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      assert((await toggle.boundingBox())!.height >= 44);
      await toggle.press("Enter");
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      await page.keyboard.press("Tab");
      assert(
        await index
          .getByLabel("Filter tasks")
          .evaluate((el) => document.activeElement === el),
      );
      const group = index.getByLabel("Group tasks");
      await group.selectOption("Department");
      const headings = index.locator(".taskGroup");
      assert.deepEqual(await headings.allInnerTexts(), [
        "Discovery (1)",
        "Analysis (1)",
      ]);
      await headings.first().press("Enter");
      assert.equal(await index.locator(".workRow").count(), 1);
      const filter = index.getByLabel("Filter tasks");
      await filter.fill("Discovery");
      assert.match(await index.locator(".workRow").innerText(), /Jess/);
      await filter.fill("");
      assert.equal(
        await headings.first().getAttribute("aria-expanded"),
        "false",
      );
      await headings.first().press("Enter");
      await group.selectOption("Status");
      assert.equal(await headings.count(), 1);
      await group.selectOption("Owner");
      assert.equal(await headings.count(), 2);
      await group.selectOption("Department");
      await toggle.press("Space");
      assert(!(await group.isVisible()));
      await index.getByText("By department").waitFor();
      await page
        .locator("#goalProject")
        .evaluate((el) => el.scrollIntoView({ block: "start" }));
      await page.screenshot({ path: ".data/audit-groups-" + width + ".png" });
      await index
        .getByRole("button", { name: /Inspect task 2/ })
        .press("Enter");
      await page.locator("article[data-inspected=true]:focus").waitFor();
      await card.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await page.screenshot({ path: ".data/audit-chart-" + width + ".png" });
      assert(
        await graph.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      await card.locator(".reviewSource summary").click();
      assert(
        (await card.locator(".reviewSource").innerText()).includes("1120"),
      );
      assert.equal(calls, 4);
      assert.deepEqual(errors, []);
      await page.reload();
      await index.getByText("By department").waitFor();
      await toggle.press("Enter");
      await group.waitFor();
      assert.equal(await group.inputValue(), "Department");
      assert((await group.boundingBox())!.width >= 125);
      assert.equal(calls, 4);
      await index.getByRole("button", { name: "Add task" }).press("Enter");
      const modal = page.getByRole("dialog", { name: "Add task" });
      await modal
        .getByLabel("What should they deliver?")
        .fill("Prepare recommendations");
      await modal
        .getByLabel("How will you check it?")
        .fill("Two recommendations");
      await modal.getByLabel("Assign to").selectOption(writer);
      await modal.getByText(/Jess → Office manager/).waitFor();
      const consent = modal.getByRole("checkbox", {
        name: /Allow 1 extra run/,
      });
      await consent.waitFor();
      await page.screenshot({ path: ".data/append-task-" + width + ".png" });
      assert(
        await modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      const assign = modal.getByRole("button", { name: "Assign task" });
      await assign.press("Enter");
      assert.equal(calls, 4);
      await consent.press("Space");
      await assign.press("Enter");
      await index
        .getByRole("button", {
          name: /Inspect task 3.*Prepare recommendations.*Reviewed/,
        })
        .waitFor({ timeout: 15000 });
      assert.equal(calls, 6);
      await page.reload();
      await index.getByRole("button", { name: /Inspect task 3/ }).waitFor();
      const feedback = page.getByLabel("Project feedback");
      const inspect = async (n: number) => {
        await index
          .getByRole("button", { name: new RegExp("Inspect task " + n + " ") })
          .press("Enter");
        await page
          .getByText(new RegExp("Revision for task " + n + " ·"))
          .waitFor();
        assert(await card.evaluate(el=>el===document.activeElement),"focus should move to selected evidence "+n);
      };
      await inspect(2);
      await feedback.fill("Include both monthly totals");
      await inspect(3);
      assert.equal(await feedback.inputValue(), "");
      await inspect(2);
      assert.equal(await feedback.inputValue(), "Include both monthly totals");
      await page
        .getByRole("button", { name: "Request revision" })
        .press("Enter");
      const preview = page.locator("dialog.impactReview");
      await preview.getByText("Task 2 · Compare monthly visits").waitFor();
      await preview.getByText("Maya Chen", { exact: true }).waitFor();
      await preview.getByText("Prepare recommendations").waitFor();
      const approve = preview.getByRole("button", { name: "Confirm revision" });
      await audit("correction");
      assert(await approve.isDisabled());
      await preview
        .getByRole("checkbox", { name: /Allow 4 extra runs/ })
        .press("Space");
      await page.screenshot({ path: ".data/return-task-" + width + ".png" });
      await preview.getByRole("button", { name: "Go back" }).press("Enter");
      assert.equal(calls, 6);
      await page
        .getByRole("button", { name: "Request revision" })
        .press("Enter");
      assert(await approve.isDisabled());
      await preview.getByRole("checkbox").press("Space");
      await approve.press("Enter");
      await index
        .getByRole("button", { name: /Inspect task 3.*Reviewed/ })
        .waitFor({ timeout: 15000 });
      await card
        .locator(".workOutput")
        .filter({ hasText: "March rose from 1000 to 1120 visits." })
        .waitFor({ timeout: 15000 });
      await page
        .getByText("Entire project · 3 tasks", { exact: false })
        .first()
        .waitFor();
      await inspect(3);
      assert.equal(
        await card.locator(".workOutput").innerText(),
        "Report both totals alongside the pricing link.",
      );
      assert.equal(calls, 10);
      assert.deepEqual(errors, []);
      await page.close();
      console.log(
        width,
        "CSV, two departments, grouping, source and chart passed",
      );
    } finally {
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
