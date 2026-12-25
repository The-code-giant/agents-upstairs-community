import { Backups } from "../../../server/workspace/backup.ts";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const srv = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        calls++;
        return { status: "timeout" as const };
      },
    );
    await new Promise<void>((done) => srv.listen(0, "127.0.0.1", done));
    try {
      const addr = srv.address();
      if (!addr || typeof addr === "string") throw Error();
      const p = await browser.newPage({ viewport: { width, height: 900 } });
      p.setDefaultTimeout(6000);
      await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
      await p.goto("http://127.0.0.1:" + addr.port + "/workspace/studio/usage");
      const click = (name: string) =>
        p.getByRole("button", { name, exact: true }).click();
      const names: string[] = [];
      const save = async (name: string) => {
        const d = p.waitForEvent("download");
        await click(name);
        const download = await d;
        names.push(download.suggestedFilename());
        return download.path();
      };
      await click("Backups");
      const box = p.getByRole("dialog", { name: "Company backups" });
      await box.getByText(/Off. Verify/).waitFor();
      assert(await box.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await p.screenshot({ path: ".data/backup-" + width + ".png" });
      const k = await save("Download new key");
      await box.getByLabel("Recovery key").setInputFiles(k);
      const file = await save("Save encrypted copy");
      const label = names[0].match(/^studio-([a-f0-9]{16})-/)?.[1];
      assert(label);
      assert(names[1].includes("-" + label + "-"));
      await box.getByLabel("Encrypted archive").setInputFiles(file);
      await box
        .getByLabel("Recovery key")
        .setInputFiles(await save("Download new key"));
      await click("Check isolated restore");
      await box.getByText(/Unable to finish/).waitFor();
      await box.getByLabel("Recovery key").setInputFiles(k);
      await click("Check isolated restore");
      await box.getByText(/Verified in/).waitFor();
      const history = box.getByRole("button", {
        name: "Save recovery history",
      });
      await history.focus();
      const download = p.waitForEvent("download");
      await p.keyboard.press("Enter");
      const proof = await download;
      assert.match(proof.suggestedFilename(), /\.coshistory$/);
      assert(proof.suggestedFilename().includes("-" + label + "-"));
      const hash = createHash("sha256")
        .update(readFileSync(await proof.path()))
        .digest("hex");
      await box.getByText(hash, { exact: true }).waitFor();
      await box.getByText("How to check offline").click();
      await box.locator(".historyProof").scrollIntoViewIfNeeded();
      assert(await box.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await p.screenshot({ path: ".data/recovery-history-" + width + ".png" });
      await click("Enable daily copies");
      await box.getByText("Stop daily copies").waitFor();
      lab.db.exec(
        "UPDATE backup_plan SET due=due-172800000 WHERE office='studio'",
      );
      new Backups(lab).tick();
      await box.getByRole("button", { name: "Refresh", exact: true }).click();
      await box.getByText(/2 daily copies were missed/).waitFor();
      await box.locator(".backupCopy .keyHint").filter({hasText:label}).first().waitFor();
      await box.getByText("Restore not checked").scrollIntoViewIfNeeded();
      assert(await box.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await p.screenshot({ path: ".data/backup-gap-" + width + ".png" });
      const copy = p.waitForEvent("download");
      await box.locator(".backupCopy button").first().click();
      assert((await copy).suggestedFilename().includes("-" + label + "-"));
      await box
        .getByLabel("Encrypted archive")
        .setInputFiles(await (await copy).path());
      await click("Check isolated restore");
      await box
        .getByText(/Restore checked /)
        .first()
        .waitFor();
      await click("Stop daily copies");
      await box.getByText("Enable daily copies").waitFor();
      await p.keyboard.press("Escape");
      await box.waitFor({ state: "hidden" });
      assert.equal(calls, 0);
      await p.close();
      console.log("passed", width);
    } finally {
      srv.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
