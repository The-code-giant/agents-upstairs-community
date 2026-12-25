import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { auditWork } from "../shared/workAccess";
import { publish } from "../../../sdk/workflows/event.ts";
const browser = await chromium.launch({ channel: "chrome" });
const errors: string[] = [];
try {
  for (const width of [1440, 375, 768, 1512, 1920, 2560]) {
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
        throw Error("No calls");
      },
      undefined,
      true,
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr === "object");
    const base = "http://127.0.0.1:" + addr.port;
    const page = await browser.newPage({
      viewport: { width, height: width === 375 ? 800 : 950 },
      timezoneId: "UTC",
    });
    try {
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(5000);
      await page.addInitScript({
        content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
      });
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(base + "/workspace/studio/automations");
      const detail = page.locator(".autoDetail");
      const btn = (name: string) =>
        detail.getByRole("button", { name, exact: true });
      const pair = generateKeyPairSync("ed25519");
      await detail.getByLabel("Report type").selectOption("Visits");
      await detail.getByText(/Connect a signed source/).click();
      const key = detail.getByLabel("Ed25519 public key");
      await key.fill("invalid");
      assert(await btn("Preview schedule").isDisabled());
      await key.fill(
        pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
      );
      assert(
        await btn("Preview schedule").isEnabled(),
        await detail.innerText(),
      );
      await btn("Preview schedule").press("Enter");
      await detail.getByText(/No new report means no draft/).waitFor();
      await detail.getByText("Test time offline").click();
      await detail.getByText(/Assumes a new report/).waitFor();
      await btn("Save report draft").waitFor();
      await auditWork(page, width, "metric draft", errors);
      assert.equal(
        lab.db.prepare("select count(*) n from report_schedules").get()?.n,
        0,
      );
      await btn("Save report draft").click();
      await btn("Enable reports").waitFor();
      const installation = await detail.locator("code").last().innerText();
      const submit = () =>
        page.request.post(base + "/api/report-events", {
          data: publish(
            {
              office: "studio",
              installation,
              id: "trial",
              topic: "report.arrived",
              at: Date.now(),
              values: [202603, 1, 1000, 1120],
            },
            pair.privateKey,
          ),
        });
      assert.equal((await submit()).status(), 403);
      await btn("Enable reports").click();
      await btn("Pause reports").waitFor();
      assert.equal(await (await submit()).text(), "Recorded");
      assert.equal(await (await submit()).text(), "Duplicate");
      await btn("Refresh history").click();
      await detail.getByText(/Up 120/).waitFor();
      await detail.getByText("Add a report", { exact: true }).click();
      await detail.getByLabel("Report month").fill("2026-03");
      await detail.getByLabel("Revision", { exact: true }).fill("1");
      await detail.getByLabel("Previous month").fill("1000");
      await detail.getByLabel("Current month").fill("1120");
      await btn("Submit totals").click();
      await detail.getByText(/Already received/).waitFor();
      await detail.getByLabel("Revision", { exact: true }).fill("2");
      await detail.getByLabel("Current month").fill("900");
      await btn("Submit totals").click();
      await detail.getByText(/Down 100/).waitFor();
      await auditWork(page, width, "metric receipt", errors);
      await page
        .locator(".autoLog")
        .filter({ hasText: /Down 100/ })
        .press("Enter");
      await detail
        .locator("article:focus")
        .filter({ hasText: /Down 100/ })
        .waitFor();
      if (width >= 1440)
        assert(
          await page
            .getByText("Weekly schedule", { exact: true })
            .evaluate((e) => e.getBoundingClientRect().top >= 0),
        );
      await page.screenshot({ path: ".data/metric-receipt-" + width + ".png" });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      await page.reload();
      await detail.getByText(/Down 100/).waitFor();
      await btn("Pause reports").click();
      await btn("Edit schedule").waitFor();
      assert.equal((await submit()).status(), 403);
      assert.equal(calls, 0);
      assert.equal(
        lab.db.prepare("select count(*) n from report_receipts").get()?.n,
        2,
      );
      console.log(width, errors.length);
    } finally {
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
assert.deepEqual(errors, []);
