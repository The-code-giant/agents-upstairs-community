import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { Vault } from "../../../server/workspace/vault";
import { Director } from "../../../server/operations/director";
import { Runner } from "../../../server/runtime/runner";
import assert from "node:assert/strict";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const invoke = async () => {
      calls++;
      return {
        status: "ok" as const,
        tokens: 8,
        text: JSON.stringify({
          deliverable: "Evidence verified. Risks remain.",
          nextStep: "Review the figures",
          uncertainty: "Unknown",
          lesson: "Always check the opening dates",
        }),
      };
    };
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      invoke,
    );
    const v = new Vault(lab);
    const save = (text: string, previous?: string) =>
      v.handle("studio", {
        kind: "save",
        draft: { source: "Orchard register", text },
        previous,
      })[0];
    const a = save("Orchard opens on Tuesday");
    lab.db
      .prepare("INSERT OR REPLACE INTO limit_controls VALUES(?,0,1)")
      .run("studio");
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      const addr = server.address();
      assert(addr && typeof addr === "object");
      const base = "http://127.0.0.1:" + addr.port + "/workspace/studio/";
      page.setDefaultTimeout(5500);
      page.on("dialog", (d) => void d.accept());
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(base + "runner");
      const goal = "Check orchard availability";
      await page.getByLabel("Objective", { exact: true }).fill(goal);
      await page.getByLabel("Matching notes").check();
      await page.getByRole("button", { name: "Review brief" }).click();
      await page.getByRole("button", { name: "Run with Codex" }).click();
      const receipt = page
        .locator("article")
        .filter({ has: page.getByRole("heading", { name: goal, exact: true }) })
        .last();
      await receipt
        .getByRole("button", { name: /Review source history/ })
        .press("Enter");
      await receipt.getByText("Orchard register · Current").waitFor();
      await receipt
        .getByRole("button", { name: "Accept and save lesson" })
        .click();
      await receipt.getByText("Approved lesson").waitFor();
      await page
        .getByLabel("Objective", { exact: true })
        .fill("Review holiday opening dates");
      await page.getByLabel("Matching notes").uncheck();
      await page.getByRole("button", { name: "Review brief" }).click();
      await page.getByRole("button", { name: "Run with Codex" }).click();
      await page.getByRole("button", { name: "Accept result" }).waitFor();
      const d = new Director(new Runner(lab, invoke, 10, 300000));
      const m = d.plan(
        "studio",
        "manager",
        "Assess orchard inventory stock",
        true,
      );
      d.enqueue(m);
      await d.drain("studio");
      assert.equal(calls, 4);
      await page.goto(base + "memory?tab=files");
      await page.getByText(/Linked objective and workflow steps · 4/).waitFor();
      save("Orchard opens Wednesday", a.id);
      await page.goto(base + "runner");
      const child = page
        .locator("article")
        .filter({
          has: page.getByRole("heading", {
            name: "Review holiday opening dates",
            exact: true,
          }),
        })
        .last();
      await child.getByText(/Historical work/).waitFor();
      assert(
        await child
          .getByRole("button", { name: "Prepare a new brief" })
          .evaluate(
            (b) => b.clientHeight <= 48 && b.scrollWidth <= b.clientWidth + 1,
          ),
      );
      assert(
        await child.getByRole("button", { name: "Accept result" }).isDisabled(),
      );
      assert.equal(
        await child
          .getByRole("button", { name: "Accept and save lesson" })
          .count(),
        0,
      );
      await child
        .getByRole("button", { name: /Review source history/ })
        .click();
      await child.getByText("Orchard register · Superseded").waitFor();
      await child.evaluate((e) => e.scrollIntoView({ block: "start" }));
      assert(await child.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await page.screenshot({ path: ".data/work-memory-" + width + ".png" });
      await child
        .getByRole("button", { name: "Prepare a new brief" })
        .press("Enter");
      assert.equal(
        await page.getByLabel("Objective", { exact: true }).inputValue(),
        "Review holiday opening dates",
      );
      assert.equal(calls, 4);
      await page.getByRole("button", { name: "Review brief" }).click();
      assert(
        !(await page.locator(".prompt").innerText()).includes(
          "Always check the opening dates",
        ),
      );
      assert.equal(calls, 4);
      await child.getByRole("button", { name: "Reject result" }).click();
      await child.getByText("Rejected", { exact: true }).waitFor();
      await page.goto(base + "manager");
      await page.getByRole("button",{name:"Workflows",exact:true}).click();
      const card = page.locator(".missionCard").first();
      await card.getByText("Check sources").waitFor();
      assert(
        await card
          .getByRole("button", { name: "Accept only" })
          .last()
          .isDisabled(),
      );
      assert(
        await card.getByRole("button", { name: "Reject" }).last().isEnabled(),
      );
      assert.equal(calls, 4);
      console.log(
        width,
        "objective chain and mission review, impact, withdrawal and rejection passed",
      );
    } catch (e) {
      console.log((await page.locator("body").innerText()).slice(-1200));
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
