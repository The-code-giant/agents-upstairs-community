import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { prospects } from "../../../plugins/prospects/prospects";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    const host = serve(lab, "synthetic", "dist");
    await new Promise<void>((r) => host.listen(0, "127.0.0.1", r));
    const addr = host.address();
    assert(addr && typeof addr === "object");
    const base = "http://127.0.0.1:" + addr.port;
    const p = await browser.newPage({ viewport: { width, height: 950 } });
    const errors: string[] = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (!r.url().startsWith(base + "/")) errors.push(r.url());
    });
    p.setDefaultTimeout(6500);
    await p.addInitScript(() => sessionStorage.setItem("owner", "synthetic"));
    const panel = p.locator(".buyingLists");
    const button = (name: string) =>
      p.getByRole("button", { name, exact: true });
    const check = async () =>
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    const add = (domain: string, signal = "New location announced") =>
      prospects(lab.db, "studio", {
        kind: "assess",
        candidate: {
          domain,
          signal,
          observed: new Date().toISOString().slice(0, 10),
          source: "https://" + domain + "/news",
          history: "clear",
          role: "Owner",
          profile: "Dental",
          verified: true,
          matches: true,
        },
      });
    try {
      await p.goto(base + "/workspace/studio/prospect-lists");
      await button("Open Sales").click();
      await button("Enable research").click();
      await button("Disable research").waitFor();
      add("cedar.invalid");
      add("other.invalid", "Updated website");
      await button("Manage lists").press("Enter");
      await button("New list").click();
      await panel.getByLabel("List name").fill("Expanding clinics");
      await button("New location").click();
      await panel.getByLabel("Contact role contains").fill("Owner");
      await check();
      await panel.getByLabel("List name").fill("--");
      await button("Save rules & see matches").press("Enter");
      await panel.getByText(/List name needs/).waitFor();
      assert.equal(await button("Reload saved rules").count(), 0);
      assert.equal(
        await panel.getByLabel("Signal phrase 1").inputValue(),
        "New location",
      );
      await panel.getByLabel("List name").fill("Expanding clinics");
      await button("Save rules & see matches").press("Enter");
      await panel.getByText("1 matched · 1 held").waitFor();
      add("birch.invalid");
      await button("Record review").click();
      await button("Confirm review").click();
      await panel.getByRole("alert").waitFor();
      await button("Refresh matches").click();
      await panel.getByText("2 matched · 1 held").waitFor();
      await button("Record review").click();
      await button("Cancel").click();
      assert.equal(await panel.getByLabel("Recorded set").count(), 0);
      await button("Record review").click();
      await button("Confirm review").click();
      await panel.getByLabel("Recorded set").waitFor();
      prospects(lab.db, "studio", {
        kind: "suppress",
        domain: "birch.invalid",
      });
      add("pine.invalid");
      await button("Reload").click();
      await panel.getByText("New match").waitFor()
      await p.reload();
      await panel.getByText("New match").waitFor();
      await panel.getByText("History · suppressed", { exact: true }).waitFor();
      await check();
      await panel.screenshot({ path: ".data/lists-" + width + ".png" });
      await button("Edit signals").click();
      await panel.getByLabel("Enable signal 1").uncheck();
      await button("Save rules & see matches").click();
      await panel.getByText("0 matched · 4 held").waitFor();
      assert.equal(await panel.locator(".listCompare article").count(), 2);
      await button("Archive list").click();
      await button("Confirm archive").click();
      await button("Archive list").waitFor({ state: "hidden" });
      await panel
        .locator(".salesCallout")
        .getByText(/New location .*off/)
        .waitFor();
      await check();
      assert.deepEqual(errors, []);
      console.log(
        width,
        "list creation, stale preview, decline, review, suppression, growth, refresh, disabled signals and archive passed",
      );
    } finally {
      await p.close();
      host.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
