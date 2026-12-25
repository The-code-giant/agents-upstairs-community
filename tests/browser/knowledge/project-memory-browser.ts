import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { serve } from "../../../server/http";
import { Lab } from "../../../server/lab";
import { Vault } from "../../../server/workspace/vault";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:"),
      prompts: string[] = [];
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
          tokens: 5,
          text:
            prompts.length === 1
              ? "The orchard opens Monday."
              : JSON.stringify({
                  action: "finish",
                  reason: "Date verified against orchard handbook.",
                }),
        };
      },
    );
    const v = new Vault(lab);
    const save = (text: string, previous?: string) =>
      v.handle("studio", {
        kind: "save",
        draft: { source: "Orchard handbook", text },
        previous,
      })[0];
    const a = save("Orchard schedule starts Monday");
    const goal = "Check the orchard opening date";
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      const addr = server.address();
      assert(addr && typeof addr === "object");
      const url = "http://127.0.0.1:" + addr.port + "/workspace/studio/";
      page.setDefaultTimeout(5500);
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(url + "memory");
      if(await page.getByRole("button",{name:"Write a note",exact:true}).isVisible()) await page.getByRole("button",{name:"Write a note",exact:true}).click();
      await page
        .getByLabel("Remember for")
        .selectOption(JSON.stringify(["person", "studio-researcher"]));
      await page
        .getByLabel("Scoped note")
        .fill("Use the orchard handbook for opening dates");
      await page.getByRole("button", { name: "Remember", exact: true }).click();
      await page
        .getByText("Use the orchard handbook for opening dates", {
          exact: true,
        })
        .waitFor();
      await page.goto(url + "work");
      await page.getByLabel("Project goal").fill(goal);
      await page.getByLabel("Who starts?").selectOption("studio-researcher");
      await page.locator(".briefOptions > summary").click();
      await page.getByLabel("Use relevant saved notes").check();
      await page.getByRole("button", { name: "Start project" }).click();
      await page
        .getByText("Review and accept")
        .waitFor({ timeout: 15000 });
      assert.equal(prompts.length, 2);
      const work = page.url();
      await page.goto(url + "memory");

      await page.getByText(/Forgetting this note flags/).waitFor();
      assert.equal(await page.getByRole("link", { name: goal }).count(), 1);
      await page.getByRole("button", { name: "Files", exact: true }).click();
      await page.getByText("Projects using this version · 1").waitFor();
      assert.equal(await page.getByRole("link", { name: goal }).count(), 1);
      save("Orchard schedule starts Wednesday", a.id);
      await page.getByRole("link", { name: goal }).first().click();
      await page.waitForURL(work);
      await page.locator(".projectMemoryAlert").waitFor();
      assert.equal(await page.getByText(/Review the result/).count(), 0);
      const warning = page.locator(".projectMemoryAlert");
      await warning.waitFor();
      assert.equal(
        await page.getByText("Review and accept").count(),
        0,
      );
      const panel = page.locator(".projectMemory");
      await panel.locator("summary").press("Enter");
      await panel
        .getByRole("button", { name: /Review saved notes/ })
        .first()
        .press("Enter");
      await panel.getByText("Orchard handbook · Superseded").waitFor();
      await warning.evaluate((e) => e.scrollIntoView({ block: "start" }));
      await page.screenshot({ path: ".data/project-memory-" + width + ".png" });
      assert(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await warning
        .getByRole("button", { name: "Start a fresh brief" })
        .click();
      assert.equal(await page.getByLabel("Project goal").inputValue(), goal);
      assert(!(await page.getByLabel("Use relevant saved notes").isChecked()));
      assert.equal(await page.getByLabel("Who starts?").inputValue(), "");
      assert.equal(prompts.length, 2);
      console.log(
        width,
        "project memory impact, step evidence, fresh brief passed",
      );
    } catch (e) {
      console.log((await page.locator("body").innerText()).slice(0, 1200));
      throw e;
    } finally {
      await page.close();
      server.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
