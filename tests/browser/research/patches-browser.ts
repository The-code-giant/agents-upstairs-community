import { chromium } from "playwright-core";
import { once } from "node:events";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const docker = process.argv.includes("--docker");
process.env.COMPANYOS_DOCKER_OFFICES = docker ? "studio" : "";
const b = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        throw Error("No AI");
      },
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const origin = "http://127.0.0.1:" + addr.port;
    const page = await b.newPage({ viewport: { width, height: 960 } });
    page.setDefaultTimeout(9500);
    try {
      const url = origin + "/api/studio/patches";
      const headers = {
        origin,
        authorization: "Bearer fixture",
        "content-type": "application/json",
      };
      const post = { method: "POST", body: '{"kind":"open"}' };
      assert.equal((await fetch(url, post)).status, 401);
      assert.equal(
        (
          await fetch(url, {
            ...post,
            headers: { ...headers, origin: "https://foreign.invalid" },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(url, {
            ...post,
            headers,
            body: '{"kind":"open","file":"override"}',
          })
        ).status,
        400,
      );
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(origin + "/workspace/studio/runner");
      const panel = page.locator(".patchReview");
      const btn = (name: string) => panel.getByRole("button", { name });
      async function start() {
        await panel.locator("summary").press("Enter");
        await btn("Open shared file").click();
      }
      await start();
      const field = panel.getByLabel("Proposed file contents");
      await field.waitFor();
      assert(await btn("Compare changes").isDisabled());
      if (docker) {
        const option = panel.getByLabel("Check in Docker before review");
        await option.press("Space");
        assert.ok(await option.isChecked());
        await field.fill("<<<<<<< mine\nconflict\n>>>>>>> theirs\n");
        await btn("Compare changes").click();
        await panel.getByText(/Resolve the merge markers/).waitFor();
        assert.match(await field.inputValue(), /conflict/);
        assert.ok(await option.isChecked());
      }
      await field.fill("# Welcome\n\nStart with your manager.\n");
      await btn("Compare changes").press("Enter");
      await panel
        .getByText("+Start with your manager.", { exact: true })
        .waitFor();
      assert(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      if (docker) await panel.getByText("Docker check passed").waitFor();
      await panel.screenshot({
        path: ".data/" + (docker ? "docker" : "patch") + "-" + width + ".png",
      });
      await page.reload();
      await start();
      if (docker) await panel.getByText("Docker check passed").waitFor();
      await btn("Discard review").click();
      await btn("Open shared file").click();
      if (docker)
        await panel.getByLabel("Check in Docker before review").check();
      await field.fill("Revised instructions.\n");
      await btn("Compare changes").click();
      await btn("Approve and download patch").waitFor();
      lab.db.exec("DELETE FROM patch_reviews");
      await btn("Approve and download patch").click();
      await panel.getByRole("alert").waitFor();
      await btn("Reopen original").click();
      await field.fill("Revised instructions.  \n\n");
      await btn("Compare changes").click();
      const preview = await panel.locator("pre").textContent();
      const pending = page.waitForEvent("download");
      await btn("Approve and download patch").press("Enter");
      const download = await pending;
      const path = await download.path();
      assert(
        path && readFileSync(path, "utf8").includes("+Revised instructions."),
      );
      assert.equal(preview, readFileSync(path, "utf8"));
      await panel.getByText(/Download requested/).waitFor();
      assert.equal(
        lab.db.prepare("SELECT count(*) n FROM patch_exports").get()?.n,
        1,
      );
      if (docker)
        assert.equal(
          lab.db
            .prepare(
              "SELECT count(*) n FROM patch_checks JOIN patch_exports USING(id,office)",
            )
            .get()?.n,
          1,
        );
      console.log(
        width,
        "scope, comparison, restart, discard, download passed",
      );
    } finally {
      await page.close();
      server.close();
      lab.db.close();
    }
  }
} finally {
  await b.close();
}
