import { chromium } from "playwright-core";
import { once } from "node:events";
import { strict as assert } from "node:assert";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { Vault } from "../../../server/workspace/vault";
import { Obsidian } from "../../../server/knowledge/obsidian";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    const server = serve(lab, "fixture");
    const v = new Vault(lab),
      bridge = new Obsidian(lab, v);
    const save = (source: string, text: string, previous?: string) =>
      v.handle("studio", {
        kind: "save",
        draft: { source, text },
        previous,
        days: 3,
      })[0];
    const base = save("Studio handbook", "Ship Friday");
    const unchanged = save("Private path check", "Keep local marker");
    const dir = mkdtempSync(".data/synthetic-markdown-");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const addr = server.address();
      assert(addr && typeof addr === "object");
      const url = "http://127.0.0.1:" + addr.port;
      const files = JSON.parse(
        execFileSync(
          "python3",
          [
            "-c",
            "import io,sys,zipfile,json; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); print(json.dumps({n.split('/')[-1]:z.read(n).decode() for n in z.namelist()}))",
          ],
          { input: bridge.export("studio"), encoding: "utf8" },
        ),
      );
      const name = base.id + ".md";
      writeFileSync(
        join(dir, name),
        files[name]
          .replace("Ship Friday", "Ship Monday")
          .replaceAll("\n", "\r"),
      );
      writeFileSync(
        join(dir, unchanged.id + ".md"),
        files[unchanged.id + ".md"],
      );
      writeFileSync(join(dir, "Index.md"), "Private index marker");
      writeFileSync(join(dir, "side.md"), "Unrelated marker");
      writeFileSync(join(dir, "a".repeat(64) + ".md"), "Unknown file marker");
      mkdirSync(join(dir, "nested"));
      writeFileSync(
        join(dir, "nested", name),
        files[name].replace("Ship Friday", "Nested marker"),
      );
      const current = save(base.source, "Ship Tuesday", base.id);
      const page = await browser.newPage({ viewport: { width, height: 980 } });
      page.setDefaultTimeout(6000);
      const errors: string[] = [],
        actions: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("request", (r) => {
        const body = r.postData() || "";
        if (
          !r.url().startsWith(url + "/") ||
          /synthetic-markdown|marker|webpack|webkitRelativePath|\.md"/i.test(
            body,
          )
        )
          errors.push("unexpected data");
        if (r.url().endsWith("/notes") && body)
          actions.push(JSON.parse(body).kind);
      });
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(url + "/workspace/studio/memory?tab=files");
      const panel = page.locator(".portableNotes");
      const click = async (name: string) =>
        panel.getByRole("button", { name, exact: true }).press("Enter");
      await panel.locator("summary").first().press("Enter");
      const folder = page.getByLabel("Compare exported folder");
      await folder.setInputFiles(dir);
      await panel
        .getByText(/1 to review · 1 unchanged · 1 unavailable/)
        .waitFor();
      assert.deepEqual(actions, ["browse", "compareFolder"]);
      const compare = () =>
        panel.getByRole("button", { name: /Compare Studio handbook/ }).click();
      await compare();
      await panel.getByText("Both versions changed").waitFor();
      await panel.getByText(/Original version/).click();
      for (const text of ["Ship Tuesday", "Ship Monday", "Ship Friday"])
        await panel.locator(".noteBody").filter({ hasText: text }).waitFor();
      await click("Include both texts");
      const merge = page.getByLabel("Combined note");
      assert.equal(await merge.inputValue(), "Ship Tuesday\n\nShip Monday");
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await panel.screenshot({ path: ".data/markdown-" + width + ".png" });
      await click("Preview merge");
      await panel.getByText("Merged preview").waitFor();
      await click("Edit merge");
      await merge.fill("Ship Tuesday after review");
      await click("Preview merge");
      await panel.getByText("Merged preview").waitFor();
      assert.equal(v.read("studio")[0].id, current.id);
      const concurrent = save(base.source, "Ship Thursday", current.id);
      await click("Save as new version");
      await panel.getByRole("alert").waitFor();
      assert.equal(v.read("studio")[0].id, concurrent.id);
      await click("Compare again");
      await panel
        .locator(".noteBody")
        .filter({ hasText: "Ship Thursday" })
        .waitFor();
      assert.equal(await merge.inputValue(), "Ship Tuesday after review");
      await merge.fill("Review Monday, ship Thursday");
      await click("Preview merge");
      await click("Save as new version");
      await panel.getByText(/New version saved/).waitFor();
      const head = v.read("studio")[0];
      assert.equal(head.text, "Review Monday, ship Thursday");
      assert.equal(v.read("studio").length, 2);
      await folder.setInputFiles(dir);
      await panel.getByText(/0 to review · 2 unchanged/).waitFor();
      assert.equal(v.read("studio")[0].id, head.id);
      writeFileSync(
        join(dir, name),
        files[name].replace("Ship Friday", "Another edit"),
      );
      await folder.setInputFiles(dir);
      await compare();
      await merge.fill("Private merge draft");
      await page.getByLabel("Company", { exact: true }).selectOption("cloud");
      await page.waitForURL(url + "/workspace/cloud/memory");
      await page.getByRole("button", { name: "Files", exact: true }).click();
      await panel.locator("summary").first().waitFor();
      assert.equal(
        await panel.locator("textarea,.noteQueue,.noteCompare").count(),
        0,
      );
      assert.equal(await panel.getByText(/Studio handbook/).count(), 0);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "folder privacy, merge, concurrent correction, replay OK",
      );
      await page.close();
    } finally {
      server.close();
      lab.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
}
