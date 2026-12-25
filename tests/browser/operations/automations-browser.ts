import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import assert from "node:assert/strict";
import { missedReportNotice } from "../../../server/reports/reportRecovery.ts";
import { Routines } from "../../../server/operations/routines.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Heartbeats } from "../../../server/operations/heartbeats.ts";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { auditWork } from "../shared/workAccess";
const browser = await chromium.launch({ channel: "chrome" });
const failures: string[] = [];
try {
  for (const [width, height] of [
    [1440, 900],
    [375, 800],
    [768, 1024],
    [1512, 982],
    [1920, 1080],
    [2560, 1440],
  ]) {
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
        throw Error("no provider");
      },
      undefined,
      true,
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr === "object");
    const page = await browser.newPage({
      viewport: { width, height },
      timezoneId: "America/Vancouver",
      reducedMotion: "reduce",
    });
    try {
      page.setDefaultTimeout(4500);
      page.on("pageerror", (e) => failures.push(e.message));
      await page.addInitScript({
        content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
      });
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/automations",
      );
      const panel = page.locator(".autoDesk");
      const btn = (name: string) =>
        panel.getByRole("button", { name, exact: true });
      await panel.waitFor();
      let posts = 0;
      page.on("request", (r) => {
        if (r.method() === "POST") posts++;
      });
      const count = (table: string) =>
        Number(lab.db.prepare("select count(*) n from " + table).get()!.n);
      const snapshot = () =>
        ["report_schedules", "report_receipts", "employee_checks", "work"].map(
          count,
        );
      const before = snapshot();
      const tomorrow = btn("Preview tomorrow");
      const dialog = page.getByRole("dialog", { name: "Preview tomorrow" });
      await tomorrow.press("Enter");
      await dialog.getByText(/No saved routines/).waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({state:"hidden"});
      assert.deepEqual(snapshot(),before);
      assert.equal(posts,0);
      const portrait = panel.locator(".dutyPortrait");
      const art = await portrait.boundingBox();
      assert(art && art.width > 90 && art.height > 180);
      const firstPose = await portrait.getAttribute("style");
      const picker = panel.getByRole("combobox", {
        name: "Employee",
        exact: true,
      });
      await picker.selectOption({ index: 1 });
      assert.notEqual(await portrait.getAttribute("style"), firstPose);
      await picker.selectOption({ index: 0 });
      const list = panel.getByRole("region", { name: "Saved routines" });
      await list.getByText(/No saved routines/).waitFor();
      await panel.locator("[data-preview=true]").first().waitFor();
      assert.equal(await panel.locator(".jumpDraft").count(), 0);
      await page.screenshot({
        path: ".data/automation-first-" + width + ".png",
      });
      if (width <= 768) {
        await btn("View week").press("Enter");
        assert(await panel.locator(".autoMain:focus").count());
        await btn("Back to settings").click();
        assert(await panel.locator(".autoDetail:focus").count());
      }
      const jump = panel.locator(".jumpDraft");
      await btn("Previous week").click();
      await jump.waitFor();
      if (await jump.count()) {
        await jump.click();
        await panel.locator("[data-preview=true]").first().waitFor();
        await btn("This week").click();
      }
      await panel.getByLabel("Automatic working hours").selectOption("limited");
      await panel.getByLabel("Closes", { exact: true }).fill("09:00");
      assert(await btn("Preview schedule").isDisabled());
      await panel.getByLabel("Opens", { exact: true }).fill("21:00");
      assert(await btn("Preview schedule").isDisabled());
      await panel.getByLabel("Local time", { exact: true }).fill("22:30");
      await panel.getByText(/Overnight hours/).waitFor();
      await btn("Next week").click();
      await btn("Wed").press("Enter");
      await btn("Sun").click();
      await panel.getByLabel("If the host misses").selectOption("merge");
      assert.equal(await panel.locator("[data-preview=true]").count(), 3);
      await page.screenshot({ path: ".data/automations-" + width + ".png" });
      await btn("Preview schedule").press("Enter");
      await panel.getByText("Test time offline").click();
      await panel.getByText("Preview only. Nothing runs or changes.").waitFor();
      await auditWork(page, width, "automation preview", failures);
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      await btn("Wed").click();
      assert.equal(await btn("Save report draft").count(), 0);
      assert.equal(posts, 0);
      assert.deepEqual(snapshot(), before);
      await page.reload();
      await btn("Preview schedule").waitFor();
      assert.deepEqual(snapshot(), before);
      await btn("Preview schedule").click();
      await btn("Save report draft").click();
      await btn("Enable reports").waitFor();
      const status = () =>
        lab.db.prepare("select status from report_schedules").get()?.status;
      assert.equal(status(), "Draft");
      if (await btn("Enable reports").isDisabled()) {
        await panel.getByText(/host and browser disagree/).waitFor();
        console.log("Detected host time zone drift", process.versions.tz);
        assert.equal(status(), "Draft");
        await btn("Edit schedule").click();
        await panel.getByLabel("Time zone").selectOption("UTC");
        await btn("Preview schedule").click();
        await btn("Save report draft").click();
      }
      if (width === 1440) {
        await page.route("**/api/studio/desk", async (route) => {
          const response = await route.fetch();
          const body = await response.json();
          for (const r of Object.values(body.routines) as {
            zoneOffsets: string;
          }[])
            r.zoneOffsets += "185=-480;";
          await route.fulfill({ response, json: body });
        });
        await page.reload();
        await panel.getByText(/time zone rules over the next year/).waitFor();
        assert(await btn("Enable reports").isDisabled());
        assert.equal(status(), "Draft");
        await page.unroute("**/api/studio/desk");
        await page.reload();
      }
      await btn("Enable reports").click();

      await btn("Pause reports").waitFor();
      await list.getByRole("button", { name: /Active 1/ }).click();
      await list
        .locator(".savedDuty")
        .getByText(/Report · Active/)
        .waitFor();
      assert.equal(status(), "Scheduled");
      await btn("Next week").click();
      await panel.locator("[data-preview=false]").first().waitFor();
      await page.reload();
      await btn("Pause reports").click();
      await btn("Enable reports").waitFor();
      assert.equal(status(), "Paused");
      if (width === 375 || width === 1440) {
        await btn("Enable reports").click();
        await btn("Pause reports").waitFor();
        const due = Number(lab.db.prepare("SELECT due FROM report_schedules").get()!.due);
        const reports = new Routines(new Runner(lab));
        assert.equal(reports.tick(due + 72 * 3600000),1);
        await page.reload();
        const warning = page.getByRole("region",{name:"Missed report"});
        await warning.waitFor();
        if (width === 1440) {
          const change = lab.db.prepare("UPDATE report_receipts SET report=? WHERE report=?");
          assert.equal(change.run("Other notice",missedReportNotice).changes,1);
          await page.reload();
          await warning.getByText(/Deadline unavailable/).waitFor();
          assert(await btn("Acknowledge and keep paused").isDisabled());
          assert.equal(change.run(missedReportNotice,"Other notice").changes,1);
          await page.reload();
          await warning.waitFor();
        }
        assert.equal(await btn("Enable reports").count(),0);
        assert.equal(await btn("Run once").count(),0);
        assert.match(await warning.innerText(),/First missed deadline/);
        await warning.screenshot({path:".data/missed-report-"+width+".png"});
        await auditWork(page,width,"missed report",failures);
        await btn("Acknowledge and keep paused").press("Enter");
        await btn("Enable reports").waitFor();
        assert.equal(status(),"Paused");
        await page.reload();
        await btn("Enable reports").waitFor();
        assert.equal(await warning.count(),0);
      }
      await list.getByRole("button", { name: /Paused 1/ }).click();
      await list.locator(".savedDuty").click();
      await list.getByRole("button", { name: /Active 0/ }).click();
      await list.getByText("No matching routines.").waitFor();
      await list.getByRole("button", { name: /All routines/ }).click();
      await btn("Heartbeats").click();
      await panel.getByLabel("Check assignments").selectOption("60");
      await btn("Save heartbeat").click();
      await panel.getByText(/Next due/).waitFor();
      assert.equal(count("employee_checks"), 1);
      await auditWork(page, width, "heartbeat", failures);
      if (width === 1440 || width === 375) {
        const initial = snapshot(), sentBefore = posts;
        await tomorrow.press("Enter");
        await dialog.getByText(/assignment checks/).waitFor();
        await dialog.getByText("Schedule paused").waitFor();
        await dialog.getByRole("checkbox").check();
        await dialog.getByText(/On return.*0 AI tokens/).waitFor();
        await dialog.screenshot({path:".data/tomorrow-"+width+".png"});
        await auditWork(page,width,"tomorrow",failures);
        assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
        await dialog.getByRole("button",{name:/heartbeat/}).press("Enter");
        await dialog.waitFor({state:"hidden"});
        assert.equal(posts,sentBefore);
        assert.equal(calls,0);
        assert.deepEqual(snapshot(),initial);
        const endpoint = "**/api/studio/desk";
        const selection = panel.getByRole("combobox", {
          name: "Employee",
          exact: true,
        });
        const selected = await selection.inputValue();
        const interval = panel.getByLabel("Check assignments");
        await interval.selectOption("240");
        const sent = posts;
        await page.route(
          endpoint,
          async (route) => {
            assert.equal(route.request().method(), "POST");
            assert((await route.fetch()).ok());
            await route.abort("failed");
          },
          { times: 1 },
        );
        await btn("Save heartbeat").click();
        await panel.getByText(/couldn’t confirm that change/).waitFor();
        assert(await btn("Save heartbeat").isDisabled());
        assert.equal(
          lab.db.prepare("SELECT minutes FROM employee_checks").get()?.minutes,
          240,
        );
        await btn("Retry connection").click();
        await panel.getByText(/saved schedule changed/).waitFor();
        assert(await btn("Save heartbeat").isDisabled());
        assert(await interval.isDisabled());
        await tomorrow.click();
        await dialog.getByRole("alert").waitFor();
        assert.equal(await dialog.locator(".dayLine").count(),0);
        await dialog.getByRole("button",{name:"Close"}).click();
        await page.screenshot({
          path: ".data/automation-recovery-" + width + ".png",
        });
        await auditWork(page, width, "uncertain write", failures);
        await btn("Load latest settings").click();
        assert.equal(await selection.inputValue(), selected);
        assert.equal(await interval.inputValue(), "240");
        assert.equal(posts, sent + 1);
        await page.route(endpoint, (r) => r.abort(), { times: 1 });
        await btn("Refresh").click();
        await panel.getByText(/did not return a fresh schedule/).waitFor();
        await btn("Retry connection").click();
        await btn("Retry connection").waitFor({ state: "detached" });
        assert.equal(posts, sent + 1);
        const checks = new Heartbeats(new Runner(lab));
        const now = Date.now();
        lab.db
          .prepare("UPDATE employee_checks SET due=? WHERE office='studio'")
          .run(now - 86400000);
        assert.equal(checks.tick(now), 1);
        await btn("Refresh").click();
        await btn("Load latest settings").click();
        await list.getByRole("button", { name: /Needs attention 1/ }).click();
        await list
          .locator(".savedDuty")
          .getByText(/Heartbeat · Needs attention/)
          .waitFor();
        await panel
          .getByRole("button", { name: /Review missed heartbeat/ })
          .click();
        assert.equal(await interval.inputValue(), "0");
        await page.goto(
          "http://127.0.0.1:" + addr.port + "/workspace/studio/decisions",
        );
        await page
          .locator(".scheduleReviews")
          .getByRole("button", { name: /Review heartbeat/ })
          .click();
        await panel.waitFor();
        assert.equal(await interval.inputValue(), "0");
        assert.equal(await selection.inputValue(), selected);
        await page.reload();
        assert.equal(await interval.inputValue(), "0");
        await page.route(endpoint, (r) => r.abort(), { times: 1 });
        await page.reload();
        await page.getByRole("button", { name: "Retry connection" }).click();
        await panel.waitFor();
        assert.equal(posts, sent + 1);
        const review = panel.locator(".heartbeatReview");
        await review.getByText(/7 missed checks/).waitFor();
        const keep = btn("Keep heartbeat off");
        await keep.focus();
        await panel
          .locator(".autoDetail")
          .screenshot({ path: ".data/heartbeat-review-" + width + ".png" });
        await auditWork(page, width, "missed heartbeat", failures);
        await keep.press("Enter");
        await panel.getByText(/Last review .*Kept off/).waitFor();
        assert.equal(
          await panel.getByText(/Review missed heartbeat/).count(),
          0,
        );
        assert.equal(checks.list("studio")[selected].minutes, 0);
        assert.equal(checks.tick(now + 86400000), 0);
        assert.equal(posts, sent + 2);
        await page.reload();
        await panel.getByText(/Last review .*Kept off/).waitFor();

        await interval.selectOption("60");
        await btn("Save heartbeat").click();
        await panel.getByText(/Next due/).waitFor();
        const later = Date.now();
        lab.db
          .prepare("UPDATE employee_checks SET due=? WHERE office='studio'")
          .run(later - 86400000);
        assert.equal(checks.tick(later), 1);
        await page.reload();
        await review.getByText(/25 missed checks/).waitFor();
        await interval.selectOption("15");
        const start = Date.now();
        await btn("Restart heartbeat").press("Enter");
        await panel.getByText(/Last review .*Restarted every 15 min/).waitFor();
        const fresh = checks.list("studio")[selected];
        assert.equal(fresh.minutes, 15);
        assert(fresh.due >= start + 900000);
        assert.equal(checks.tick(start + 899999), 0);
        assert.equal(fresh.review, undefined);
        assert.equal(count("heartbeat_reviews"), 2);
        assert.equal(posts, sent + 4);
        await page.goto(
          "http://127.0.0.1:" + addr.port + "/workspace/cloud/automations",
        );
        await panel.waitFor();
        assert.equal(
          await panel.getByText(/Review missed heartbeat/).count(),
          0,
        );
      }
      assert.equal(calls, 0);
      console.log(width, failures);
    } finally {
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
assert.deepEqual(failures, []);
