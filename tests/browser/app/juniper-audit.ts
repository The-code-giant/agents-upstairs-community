import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        calls++;
        throw Error();
      },
    );
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const a = server.address();
      if (!a || typeof a === "string") throw Error();
      const p = await browser.newPage({ viewport: { width, height: 900 } });
      p.setDefaultTimeout(5000);
      await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
      await p.goto(
        "http://127.0.0.1:" + a.port + "/workspace/studio/portfolio",
      );
      const box = p.locator(".draftImport");
      const button = (name: string) =>
        box.getByRole("button", { name, exact: true });
      await p.getByRole("button",{name:"Start from a company template"}).click();
      const writes: string[] = [];
      p.on("request", (r) => {
        if (r.method() !== "GET") writes.push(r.method());
      });
      const panel = box.locator(".juniperTry");
      await panel.locator("summary").click();
      await button("Ask Ashil who should check traffic").press("Enter");
      await button("Delegate the practice audit").click();
      const share = () => button("Share this sample with Maya").click();
      const march = panel.getByLabel("March report");
      await share();
      await panel.getByText(/March is incomplete/).waitFor();
      await march.selectOption("missing");
      await share();
      await panel.getByText(/March is missing/).waitFor();
      await march.selectOption("whole");
      await share();
      await panel.getByText(/= 12%/).waitFor();
      await button("Accept internal findings").press("Enter");
      await button("Preview a reusable lesson").click();
      await panel.getByText("Lesson draft").waitFor();
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await panel.screenshot({ path: ".data/juniper-audit-" + width + ".png" });
      await march.selectOption("corrected");
      await panel.getByText(/earlier review has expired/).waitFor();
      assert.equal(await panel.getByText("Lesson draft").count(), 0);
      await share();
      await panel.getByText(/= 9%/).waitFor();
      await panel.getByLabel("February visits").selectOption("0");
      await share();
      await panel.getByText(/No comparable baseline/).waitFor();
      await button("Reset practice").click();
      await button("Ask Ashil who should check traffic").waitFor();
      assert.equal(calls, 0);
      assert.deepEqual(writes, []);
      assert.equal(lab.db.prepare("SELECT count(*) n FROM work").get()?.n, 0);
      await p.close();
      console.log(width, "offline Juniper passed");
    } finally {
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
