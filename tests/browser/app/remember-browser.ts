import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserRegistration } from "../../../server/workspace/startup.ts";
import { chromium } from "playwright-core";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Setup } from "../../../server/workspace/setup.ts";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const width of [1360, 390]) {
    const root = mkdtempSync(join(tmpdir(), "registration-"));
    const file = join(root, "remember-browser");
    const lab = new Lab(":memory:", false);
    const start = async (port: number) => {
      const registration = browserRegistration(root);
      const server = serve(
        lab,
        "fixture-owner",
        "dist",
        undefined,
        undefined,
        undefined,
        async () => ({ status: "error", failure: "malformed-output" }),
        undefined, false, undefined, undefined, undefined, registration,
      );
      server.once("close", registration.clear);
      await new Promise<void>((resolve) =>
        server.listen(port, "127.0.0.1", resolve),
      );
      return server;
    };
    let server = await start(0);
    const address = server.address();
    assert(address && typeof address !== "string");
    const setup = new Setup(new Runner(lab));
    const password = "testing-only-local-password";
    await setup.act("owner", { name: "Test owner", password });
    const team = await setup.act("team", {
      company: "Test Studio",
      manager: "Kim",
      goal: "Prepare the team plan",
      staff: [{ name: "Mo", specialty: "Editing" }],
      limit: 0,
      remember: false,
      hiring: false,
    });
    assert("id" in team && team.id);
    const url =
      "http://127.0.0.1:" +
      address.port +
      "/workspace/" +
      team.id +
      "/work?board=team";
    const ctx = await browser.newContext({ viewport: { width, height: 840 } });
    ctx.setDefaultTimeout(5500);
    try {
      const p = await ctx.newPage();
      await p.goto(url);
      const remember = p.getByLabel("Remember this computer");
      await remember.waitFor();
      assert(await remember.isChecked());
      await p.getByLabel("Local password").fill(password);
      await p.keyboard.press("Tab");
      await p.keyboard.press("Space");
      assert(!(await remember.isChecked()));
      await p.keyboard.press("Space");
      assert(await remember.isChecked());
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (width === 390) {
        await p.getByRole("button", { name: "Unlock", exact: true }).click();
      } else {
        await p.getByRole("button", { name: "Choose registration file" }).waitFor();
        const proof = readFileSync(file, "utf8");
        const attempt = (proof: string) => ctx.request.post(new URL("/api/browser/register", url).href, {
          headers: { Origin: new URL(url).origin }, data: { proof },
        });
        assert.equal((await attempt("fixture-owner")).status(), 403);
        await p.getByLabel("Local password").fill("");
        await p.getByLabel("Local registration file").setInputFiles(file);
        await p.locator(".teamBoard").first().waitFor();
        assert(!existsSync(file));
        assert.equal((await attempt(proof)).status(), 403);
      }
      const ready = async (page: typeof p) => {
        await page
          .locator('button[aria-label="Sign out"]')
          .waitFor({ state: "attached" });
        await page.locator(".teamBoard").first().waitFor();
        assert.equal(page.url(), url);
      };
      await ready(p);
      assert.equal(
        await p.evaluate(
          () =>
            new Promise((resolve) => {
              const request = indexedDB.open("agents-upstairs-browser");
              request.onsuccess = () => {
                const r = request.result
                  .transaction("login")
                  .objectStore("login")
                  .get("device");
                r.onsuccess = () => resolve(r.result.key.extractable);
              };
            }),
        ),
        false,
      );
      await server.drain();
      lab.db.exec("UPDATE local_signins SET expires=0");
      server = await start(address.port);
      await p.reload();
      await ready(p);
      const other = await ctx.newPage();
      await other.goto(url);
      await ready(other);
      lab.db.exec("UPDATE local_signins SET expires=0");
      if (width === 390)
        await p.getByRole("button", { name: "Company menu" }).click();
      await p.getByRole("button", { name: "Sign out", exact: true }).click();
      await remember.waitFor();
      await other.getByLabel("Local password").waitFor();
      await p.reload();
      await remember.waitFor();
      assert.equal(
        lab.db.prepare("SELECT COUNT(*) n FROM trusted_browsers").get()?.n,
        0,
      );
      console.log(
        width,
        "keyboard, same Kanban, restart, expiry, second tab, sign-out passed",
      );
    } finally {
      await ctx.close();
      await server.drain();
      lab.db.close();
      rmdirSync(root);
    }
  }
} finally {
  await browser.close();
}
