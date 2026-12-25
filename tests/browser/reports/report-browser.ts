import { chromium } from "playwright-core";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { starter, signReport, inspectReport } from "../../../sdk/reports/report.ts";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const server = serve(
      lab,
      "fixture",
      "dist",
      () => false,
      async () => false,
      () => false,
      async () => {
        calls++;
        throw Error("offline");
      },
      undefined,
      true,
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const addr = server.address();
    assert(addr && typeof addr === "object");
    const page = await browser.newPage({ viewport: { width, height: 940 } });
    const url = "http://127.0.0.1:" + addr.port + "/workspace/studio/";
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(6000);
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    const btn = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const panel = page.locator(".weeklyPack");
    try {
      await page.goto(url + "runner");
      await page
        .getByText(/This sample only supports local questions/)
        .waitFor();
      assert.equal(await btn("Check Codex").count(), 0);
      const check = await page.request.post(new URL("/api/setup", url).href, {
        headers: {
          origin: new URL(url).origin,
          authorization: "Bearer fixture",
        },
        data: { kind: "check" },
      });
      assert.deepEqual(await check.json(), {
        connected: false,
        result: "sample",
      });
      await page.goto(url + "manager");
      const input = page.getByLabel("Message", { exact: true }).first();
      await btn("Try inquiry reviews").press("Enter");
      await input.press("Enter");
      const inquiry = page.locator(".inquiryPlan");
      await inquiry.getByText("Try a fictional week").press("Enter");
      await inquiry.getByText(/Inquiry digest · 0 new replies/).waitFor();
      assert.equal(
        lab.db.prepare("SELECT count(*) n FROM report_schedules").get()?.n,
        0,
      );
      assert(await inquiry.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await inquiry.evaluate(e=>e.scrollIntoView({block:"start",behavior:"instant"}));
      await page.screenshot({ path: ".data/inquiry-" + width + ".png" });
      await inquiry.getByText("Save disabled draft").press("Enter");
      await inquiry.getByText(/Inquiry reviews · Draft/).waitFor();
      await inquiry.getByText("Open Automations ↗").press("Enter");
      await page
        .locator(".reportSchedule")
        .getByText(/Inquiry reviews and digest/)
        .first()
        .waitFor();
      await page.goto(url + "manager");
      await input.fill("Draft a pitch");
      assert(await btn("Send").first().isDisabled());
      await input.fill("Can we set up a weekly sales review?");
      if (width === 375) await input.press("Enter");
      else await btn("Send").first().click();
      await btn("Review sales report in Extensions ↗").first().waitFor();
      await page.reload();
      await page
        .getByText("Local reply · No AI run", { exact: true })
        .first()
        .waitFor();
      await btn("Review sales report in Extensions ↗").first().press("Enter");
      await btn("Try weekly report").press("Enter");
      await panel.getByText("Due now").waitFor();
      await panel.screenshot({ path: ".data/weekly-" + width + ".png" });
      assert(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await btn("Install report disabled").click();
      await panel.getByText(/Report off/).waitFor();
      assert.equal(await panel.locator('input[type="file"]').count(), 0);
      await btn("Enable report").click();
      await btn("Disable report").waitFor();
      await page.reload();
      await panel.locator("summary").first().click();
      await btn("Disable report").press("Enter");
      await btn("Remove report").click();
      await btn("Confirm report removal").click();
      await btn("Try weekly report").waitFor();
      const file = signReport(
        { ...starter, id: "custom-report" },
        generateKeyPairSync("ed25519").privateKey,
      );
      await panel.locator('input[type="file"]').setInputFiles({
        name: "report.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(file)),
      });
      await panel
        .getByLabel(/Publisher fingerprint/)
        .fill(inspectReport(file).publisher);
      await btn("Install report disabled").click();
      await btn("Enable report").waitFor();
      await panel.getByLabel("Preview signed update").waitFor();
      const link = await panel
        .getByRole("link", { name: "Save signed report" })
        .getAttribute("href");
      assert.deepEqual(
        JSON.parse(decodeURIComponent(link!.split(",")[1])),
        file,
      );
      assert.equal(calls, 0);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "manager suggestion, trial, removal, signed import and restart passed",
      );
    } catch (e) {
      console.log((await page.locator("body").innerText()).slice(0, 800));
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
