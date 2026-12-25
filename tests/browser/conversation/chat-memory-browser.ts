import { chromium } from "playwright-core";
import { once } from "node:events";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { Vault } from "../../../server/workspace/vault";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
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
        return {
          status: "ok",
          tokens: 5,
          text: "The orchard opens on Monday.",
        };
      },
    );
    const v = new Vault(lab);
    const save = (text: string, previous?: string) =>
      v.handle("studio", {
        kind: "save",
        draft: { source: "Orchard handbook", text },
        previous,
        days: 7,
      })[0];
    const a = save("Orchard opens Monday");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    try {
      page.setDefaultTimeout(5500);
      const addr = server.address();
      assert(addr && typeof addr === "object");
      const url = "http://127.0.0.1:" + addr.port + "/workspace/studio/";
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(url + "memory");
      if(await page.getByRole("button",{name:"Write a note",exact:true}).isVisible()) await page.getByRole("button",{name:"Write a note",exact:true}).click();
      await page
        .getByLabel("Remember for")
        .selectOption({ label: "Founder preference · this company" });
      await page.getByLabel("Scoped note").fill("Keep orchard updates brief");
      await page.getByRole("button", { name: "Remember", exact: true }).click();
      await page
        .getByText("Keep orchard updates brief", { exact: true })
        .waitFor();
      await page.goto(url + "manager");
      const panel = page.locator(".conversation");
      await panel.getByLabel("Use saved notes").check();
      await panel
        .getByLabel("Message", { exact: true })
        .fill("When does the orchard open?");
      const preview = page.getByRole("dialog", {
        name: "Notes for this message",
      });
      await panel
        .getByRole("button", { name: "Preview matching notes" })
        .press("Enter");
      await preview.getByText("Orchard opens Monday").waitFor();
      await preview.screenshot({ path: ".data/recall-" + width + ".png" });
      assert(
        await preview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      await preview.getByRole("button", { name: "Use 2 notes" }).click();
      await panel
        .getByLabel("Message", { exact: true })
        .fill("When does the orchard open again?");
      assert(
        await panel
          .getByRole("button", { name: "Send", exact: true })
          .isDisabled(),
      );
      await panel.getByRole("button", { name: /Review again/ }).click();
      await preview.getByRole("button", { name: "Use 2 notes" }).press("Enter");
      await panel.getByRole("button", { name: "Send", exact: true }).click();
      const receipt = panel.locator(".memoryReceipt");
      await receipt.getByText("Review saved notes", { exact: false }).click();
      await receipt.getByText("Orchard handbook · Current").waitFor();
      await receipt.getByText("Founder preference · Current").waitFor();
      const b = save("Orchard opens Tuesday", a.id);
      await page.reload();
      await receipt.getByText(/Check this reply/).waitFor();
      await receipt.getByRole("button").click();
      await receipt.getByText("Orchard handbook · Superseded").waitFor();
      assert(!(await receipt.innerText()).includes("Tuesday"));
      await receipt.scrollIntoViewIfNeeded();
      assert(await receipt.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await page.screenshot({ path: ".data/chat-receipt-" + width + ".png" });
      await page.goto(url + "memory?tab=files");
      await page
        .getByText(/Earlier versions · 1/)
        .first()
        .waitFor({ state: "attached" });
      v.handle("studio", { kind: "forget", id: b.id });
      await page.goto(url + "manager");
      await receipt.getByRole("button").click();
      await receipt.getByText("Note unavailable").waitFor();
      const message = panel.getByLabel("Message", { exact: true });
      const submit = panel.getByRole("button", { name: "Send", exact: true });
      const recall = panel.getByLabel("Use saved notes");
      const draft = "Check the orchard schedule";
      const c = save("Orchard schedule Wednesday");
      await message.fill(draft);
      await recall.check();
      await panel
        .getByRole("button", { name: "Preview matching notes" })
        .press("Enter");
      await preview.getByRole("button", { name: "Use 2 notes" }).press("Enter");
      const d = save("Orchard schedule Thursday", c.id);
      await submit.press("Enter");
      const declined = panel.getByText(/Message declined.*Saved notes changed/);
      await declined.waitFor();
      assert.equal(await message.inputValue(), draft);
      assert.equal(runs, 1);
      assert(await submit.isDisabled());
      await panel.getByRole("button", { name: /Review again/ }).press("Enter");
      await preview.getByText("Orchard schedule Thursday").waitFor();
      assert(!(await preview.innerText()).includes("Wednesday"));
      const updated = preview.getByRole("checkbox", { name: /Thursday/ });
      assert(!(await updated.isChecked()));
      assert.equal(
        await preview.getByRole("checkbox", { checked: true }).count(),
        1,
      );
      await preview.screenshot({
        path: ".data/review-changed-" + width + ".png",
      });
      await preview.press("Escape");
      assert(await submit.isDisabled());
      await panel.getByRole("button", { name: /Review again/ }).press("Enter");
      await updated.check();
      await preview.getByRole("button", { name: "Use 2 notes" }).press("Enter");
      await declined.waitFor({ state: "hidden" });
      assert(await submit.isEnabled());
      v.handle("studio", { kind: "forget", id: d.id });
      await submit.click();
      await declined.waitFor();
      assert.equal(runs, 1);
      await panel.getByRole("button", { name: /Review again/ }).press("Enter");
      await preview
        .getByRole("button", { name: "Use 1 note", exact: true })
        .waitFor();
      assert(!(await preview.innerText()).includes("Thursday"));
      await preview
        .getByRole("button", { name: "Use 1 note", exact: true })
        .press("Enter");
      await submit.press("Enter");
      await receipt.nth(1).getByRole("button").click();
      await receipt.nth(1).getByText("Founder preference · Current").waitFor();
      assert(!(await receipt.nth(1).innerText()).includes("Orchard handbook"));
      assert.equal(runs, 2);
      const only = save("Kestrel flight schedule");
      v.handle("studio", {
        kind: "save",
        draft: {
          source: "Summer guide",
          text: "Kestrel summer flight schedule",
        },
      });
      await message.fill("Describe “kestrel flight”");
      await recall.check();
      await panel
        .getByRole("button", { name: "Preview matching notes" })
        .press("Enter");
      await preview
        .getByRole("button", { name: "Use 1 note", exact: true })
        .press("Enter");
      v.handle("studio", { kind: "forget", id: only.id });
      await submit.press("Enter");
      await declined.waitFor();
      assert(await submit.isDisabled());
      await panel.getByRole("button", { name: /Review again/ }).press("Enter");
      await preview.getByText(/No matching notes/).waitFor();
      await preview
        .getByRole("button", { name: "Use no notes" })
        .press("Enter");
      assert(await submit.isEnabled());
      assert.equal(runs, 2);
      await page.reload();
      assert.equal(await message.inputValue(), "");
      assert(!(await recall.isChecked()));
      console.log(
        width,
        "edited message, revisions, forgotten notes and reviewed recovery passed",
      );
    } catch (e) {
      console.log((await page.locator("body").innerText()).slice(-950));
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
