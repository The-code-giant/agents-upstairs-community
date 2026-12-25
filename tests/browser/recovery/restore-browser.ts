import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { sourceFiles, destination } from "../../fixtures/restoreFixture.ts";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [375, 1440]) {
    const { lab, r, host, close } = await destination(),
      files = await sourceFiles();
    const p = await browser.newPage({ viewport: { width, height: 850 } });
    try {
      await new Promise<void>((done) => host.listen(0, "127.0.0.1", done));
      const addr = host.address();
      assert(addr && typeof addr !== "string");
      const base = "http://127.0.0.1:" + addr.port;
      const errors: string[] = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("request", (q) => {
        if (!q.url().startsWith(base + "/")) errors.push(q.url());
      });
      p.setDefaultTimeout(4000);
      await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
      await p.goto(base);
      const btn = (name: string) =>
        p.getByRole("button", { name, exact: true });
      const shot = async (name: string) => {
        const box = p.locator("dialog[open]");
        assert(
          await box.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth &&
              el.getBoundingClientRect().right <= innerWidth,
          ),
        );
        await p.screenshot({ path: ".data/" + name + "-" + width + ".png" });
      };
      await btn("Restore from an encrypted backup").click();
      const d = p.locator(".restoreDialog");
      await d.getByLabel("Original company ID").fill(files.office);
      const key = {
        name: "original.key",
        mimeType: "application/octet-stream",
        buffer: Buffer.from(files.key),
      };
      await d.getByLabel("Original recovery key").setInputFiles(key);
      await d.getByLabel("Encrypted backup").setInputFiles({
        ...key,
        name: "office.cosbak",
        buffer: Buffer.from(files.copy, "base64"),
      });
      await d.getByLabel("Recovery history").setInputFiles({
        ...key,
        name: "office.history",
        buffer: Buffer.from(files.history, "base64"),
      });
      const fp = d.getByLabel("Trusted history fingerprint");
      await fp.fill("0".repeat(64));
      await btn("Check backup").click();
      await d.getByRole("alert").waitFor();
      await fp.fill(files.fingerprint);
      await btn("Check backup").click();
      await d.locator(".restore-review").waitFor();
      assert(!lab.db.prepare("select 1 from companies").get());
      assert(
        await d
          .locator(".restore-head")
          .evaluate(
            (el) => el.clientWidth >= el.closest("dialog")!.clientWidth * 0.78,
          ),
      );
      assert(await d.locator(".restore-title").isVisible());
      await shot("restore-preview");
      const create = btn("Create paused office");
      assert(await create.isDisabled());
      await d.getByRole("checkbox").check();
      await create.click();
      await btn("Open paused office").click();
      const office = String(
        lab.db.prepare("select office from recovered_history").get()?.office,
      );
      assert(r.holds.state(office).held);
      await p.waitForURL("**/workspace/" + office + "/**");
      await p.goto(base + "/workspace/" + office + "/usage");
      await btn("Backups").click();
      await p.getByText("Recovered history", { exact: true }).click();
      const archive = p.locator(".restored");
      await archive.getByLabel("Original key").setInputFiles(key);
      await archive.getByLabel("Record type").selectOption("notes");
      await btn("Read records").click();
      await archive.locator("dl").first().waitFor();
      assert.equal(await archive.locator("dl").count(), 5);
      await archive.locator("summary").scrollIntoViewIfNeeded();
      await shot("recovered-history");
      await btn("Next records").click();
      await btn("Previous records").waitFor();
      assert.equal(await archive.locator("dl").count(), 1);
      await btn("Lock history").click();
      assert.equal(await archive.locator("dl").count(), 0);
      assert.equal(await archive.getByLabel("Original key").inputValue(), "");
      assert.deepEqual(errors, []);
      console.log(width, "restore, route, history and lock passed");
    } catch (e) {
      console.log(p.url(), (await p.locator("body").innerText()).slice(-530));
      throw e;
    } finally {
      await p.close();
      await close();
    }
  }
} finally {
  await browser.close();
}
