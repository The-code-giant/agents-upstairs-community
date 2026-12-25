import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { once } from "node:events";

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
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
        throw Error("Unexpected AI");
      },
    );
    try {
      const r = new Runner(lab);
      r.holds.change("studio", true, 0);
      const desk = new OfficeService(new Conversations(r));
      desk.start("studio", {
        goal: "Prepare weekly sales review and identify the three accounts most likely to need a follow-up this month",
        id: randomUUID(),
        employee: "studio-researcher",
        limit: 3,
        due: "2099-01-01",
        recall: false,
      });
      const [project] = desk.list("studio");
      const ticket = project.tickets[0].id;
      const saved = () => desk.view("studio").projects[0].deadlines[ticket];
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert(address && typeof address === "object");
      const base = "http://127.0.0.1:" + address.port;
      const post = (token: string) =>
        fetch(base + "/api/studio/desk", {
          method: "POST",
          headers: {
            authorization: "Bearer " + token,
            "Content-Type": "application/json",
            origin: base,
          },
          body: JSON.stringify({
            kind: "taskDeadline",
            ticket,
            project: project.id,
            revision: project.revision,
            version: 0,
            due: Date.UTC(2030, 0, 1),
          }),
        });
      assert.equal((await post("unauthorized")).status, 401);
      assert(!saved());
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        timezoneId: "America/New_York",
      });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(5000);
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      const panel = page.locator(".taskDeadline");
      const button = (name: string) =>
        panel.getByRole("button", { name, exact: true });
      const input = panel.locator("input");
      await page.goto(base + "/workspace/studio/work");
      await button("Set deadline").press("Enter");
      await input.fill("2025-03-09T02:30");
      await panel.getByRole("alert").waitFor();
      assert(await button("Save deadline").isDisabled());
      await input.fill("2025-11-02T01:30");
      assert.equal(await panel.locator("option").count(), 3);
      assert(await button("Save deadline").isDisabled());
      await panel.locator("select").selectOption({ index: 2 });
      await panel.screenshot({ path: ".data/deadline-edit-" + width + ".png" });
      await button("Save deadline").press("Enter");
      await panel.getByText("Task deadline saved.").waitFor();
      assert.equal(saved().due, Date.UTC(2025, 10, 2, 6, 30));
      assert.equal((await post("fixture")).status, 409);
      await page.goto(base + "/workspace/studio/decisions");
      await panel.locator("time").waitFor();
      await page.getByRole("button",{name:"Filter & sort"}).press("Enter");
      await page.getByLabel("Sort tasks").selectOption("Deadline");
      await page.getByLabel("Filter tasks").fill("overdue");
      await page.locator(".workRow time[data-late=true]").waitFor();
      await page
        .locator("#goalProject")
        .evaluate((el) => el.scrollIntoView({ block: "start" }));
      await page.screenshot({
        path: ".data/deadline-review-" + width + ".png",
      });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      const row = page.locator(".workRow");
      assert.equal(await page.locator(".recentWork li").count(), 2);
      assert(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      if (width === 1440) {
        const head = await page
          .locator(".workColumns span")
          .last()
          .boundingBox();
        const cell = await row.locator(".workDate").boundingBox();
        assert(head && cell && Math.abs(head.x - cell.x) < 2);
      } else assert.match(await row.locator("time").innerText(), /1:30.*GMT-5/);
      await button("Edit deadline").press("Enter");
      assert.equal(
        await panel.locator("select").inputValue(),
        String(saved().due),
      );
      await input.fill("2098-05-08T12:00");
      await button("Save deadline").press("Enter");
      await page.locator("#goalProject").waitFor({ state: "detached" });
      assert.equal(saved().due, Date.UTC(2098, 4, 8, 16));
      await page.goto(base + "/workspace/studio/work");
      await button("Edit deadline").press("Enter");
      await button("Remove deadline").press("Enter");
      await button("Set deadline").waitFor();
      assert.equal(saved().due, null);
      assert.equal(saved().version, 3);
      await panel.locator(".dueHistory summary").click();
      assert.equal(await panel.locator(".dueHistory div").count(), 3);
      assert.match(
        await panel.locator(".dueHistory div").first().innerText(),
        /Deadline removed/,
      );
      await button("Set deadline").click();
      await input.fill("2091-01-01T09:00");
      desk.deadlines.set("studio", {
        kind: "taskDeadline",
        project: project.id,
        ticket,
        revision: project.revision,
        version: 3,
        due: Date.UTC(2090, 4, 8, 16),
      });
      await button("Load latest").waitFor({ timeout: 15000 });
      assert.equal(await input.inputValue(), "2091-01-01T09:00");
      assert.equal(await button("Save deadline").count(), 0);
      await button("Load latest").click();
      assert.equal(await input.inputValue(), "2090-05-08T12:00");
      await button("Remove deadline").click();
      await button("Set deadline").waitFor();
      assert.equal(saved().version, 5);
      assert.deepEqual(desk.list("studio"), [project]);
      assert.equal(calls, 0);
      assert.deepEqual(errors, []);
      await page.close();
      console.log(
        width,
        "owner gate, DST gap and fold, stale edit, Decisions, reschedule, removal, no runs passed",
      );
    } finally {
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
