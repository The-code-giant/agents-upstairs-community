import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { serve } from "../../../server/http";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const invoke = async () => {
      calls++;
      return { status: "timeout" as const };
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
    const r = new Runner(lab, invoke);
    for (const o of ["studio", "cloud"] as const)
      await r.run(o, {
        event: o + "-private",
        employee: o + "-researcher",
        chain: ["codex"],
      });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const a = server.address();
    assert(a && typeof a !== "string");
    const page = await browser.newPage({ viewport: { width, height: 960 } });
    page.setDefaultTimeout(6500);
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    try {
      await page.goto(
        "http://127.0.0.1:" + a.port + "/workspace/studio/runner",
      );
      const panel = page.getByRole("region", { name: "Usage and recovery" });
      await panel.getByText("Unknown", { exact: true }).waitFor();
      await panel.getByText(/Other offices · 24,000/).waitFor();
      assert(
        !(await page.locator("body").innerText()).includes("cloud-private"),
      );
      await panel.getByText(/Usage by connection/).press("Enter");
      await panel.getByText("Practice connection").waitFor();
      await panel
        .getByText("Quota pool", { exact: true })
        .locator("..")
        .filter({ hasText: "Shared Codex" })
        .waitFor();
      await panel.screenshot({ path: ".data/usage-" + width + ".png" });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await panel.getByText("Review capacity").press("Enter");
      await page.locator("#officeCapacity[open] summary:focus").waitFor();
      await panel.getByText("Verify usage in this office").press("Enter");
      await page.locator("#verifyUsage[open] summary:focus").waitFor();
      const input = page.getByPlaceholder("Verified tokens");
      await input.fill("0");
      page.once("dialog", (d) => d.dismiss());
      await input.press("Enter");
      assert.equal(r.admission("studio").slots, 0);
      page.once("dialog", (d) => d.accept());
      await input.press("Enter");
      await panel
        .getByText("Shared token allowance", { exact: true })
        .waitFor();
      assert.equal(r.admission("studio").slots, 1);
      assert.equal(r.list("cloud").pendingUsage.length, 1);
      assert.equal(calls, 2);
      await page.reload();
      await panel.getByText("0 owner verified").waitFor();
      await panel
        .getByText("Shared token allowance", { exact: true })
        .waitFor();
      assert.equal(
        await panel.getByText("Unknown", { exact: true }).count(),
        0,
      );
      let paused = false;
      await page.route("**/api/studio/crew", async (route) => {
        const response = await route.fetch();
        const d = await response.json();
        d.used = d.cap;
        d.capacity.enforced = !paused;
        d.capacity.limit = paused ? 0 : 10;
        d.admission.reason = paused ? "Paused" : "Shared attempts";
        d.admission.until = paused ? Date.now() + 60000 : 0;
        await route.fulfill({ response, json: d });
      });
      await page.reload();
      await panel.getByText(/Wait for an attempt/).waitFor();
      await panel.getByText("Review capacity").waitFor();
      paused = true;
      await page.reload();
      await panel.getByText(/Office attempts are set to zero/).waitFor();
      await panel.getByText(/Codex reported a provider limit/).waitFor();
      assert.equal(calls, 2);
      console.log(
        width,
        "budget recovery, other office isolation, keyboard navigation, verified zero passed",
      );
    } finally {
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
