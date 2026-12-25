import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Registry, catalog } from "../../../server/extensions/extensions";
import { Staff } from "../../../server/team/staff";
import { serve } from "../../../server/http";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    const calls: string[] = [];
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async (_, p) => {
        calls.push(p);
        return {
          status: "ok",
          tokens: 2,
          text:
            calls.length === 1
              ? "A short draft."
              : JSON.stringify({
                  action: "finish",
                  reason: "The sample is ready.",
                }),
        };
      },
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const addr = server.address();
      assert(addr && typeof addr !== "string");
      const base = "http://127.0.0.1:" + addr.port + "/workspace/studio/";
      const reg = new Registry(lab.db, new Staff(lab.db));
      const employee = "studio-researcher";
      const install = (id: string, title: string, skill: string) =>
        reg.apply("studio", {
          kind: "install",
          employee,
          spec: { ...catalog[0], id, title, skill },
        });
      install(
        "brand-check",
        "Brand consistency",
        "Compare the official palette",
      );
      install("sales-intake", "Sales intake", "Qualify the sales lead");
      const page = await browser.newPage({ viewport: { width, height: 950 } });
      page.setDefaultTimeout(5000);
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(base + "runner");
      await page.getByLabel("Assigned researcher").selectOption(employee);
      await page
        .getByLabel("Objective", { exact: true })
        .fill("Check brand colors");
      await page.getByLabel("Assigned checklists").check();
      const card = page.locator(".checklistChoice");
      await card.getByText("Matched brand").waitFor();
      await page.getByRole("button", { name: "Review brief" }).click();
      await page
        .locator("pre.prompt")
        .filter({ hasText: "official palette" })
        .waitFor();
      const pin = reg
        .checklists("studio")
        .find((x) => x.id === "sales-intake")!.nonce;
      await card.locator("select").selectOption(pin);
      assert.equal(await page.locator("pre.prompt").count(), 0);
      await page.getByRole("button", { name: "Review brief" }).click();
      await page
        .locator("pre.prompt")
        .filter({ hasText: "Qualify the sales lead" })
        .waitFor();
      await page.goto(base + "work");
      await page.getByLabel("Project goal").fill("Check brand colors");
      await page.getByLabel("Who starts?").selectOption(employee);
      await page.locator(".briefOptions > summary").click();
      await page.getByLabel("Match assigned checklists").check();
      await card.getByText("Matched brand").waitFor();
      await card.screenshot({
        path: ".data/checklist-choice-" + width + ".png",
      });
      assert(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      if (width === 1440) await card.locator("select").selectOption(pin);
      await page
        .getByRole("button", { name: "Start project", exact: true })
        .click();
      try {
        await page
          .getByText("The sample is ready.", { exact: true })
          .first()
          .waitFor({ timeout: 12000 });
        await page
          .getByText("A short draft.", { exact: true })
          .first()
          .waitFor();
      } catch (error) {
        console.log(
          calls.length,
          (await page.locator("body").innerText()).slice(-900),
        );
        throw error;
      }
      assert.equal(calls[0].includes("Qualify the sales lead"), width === 1440);
      assert.equal(calls[0].includes("official palette"), width === 375);
      assert.deepEqual(errors, []);
      await page.close();
      console.log(
        width,
        "preview, explicit override and project delivery passed",
      );
    } finally {
      server.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
