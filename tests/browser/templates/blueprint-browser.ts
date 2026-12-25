import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";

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
        throw Error("Unexpected inference");
      },
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw Error();
      const page = await browser.newPage({ viewport: { width, height: 920 } });
      page.setDefaultTimeout(5000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      const base = "http://127.0.0.1:" + address.port;
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const click = (name: string) => button(name).click();
      const panel = page.locator(".teamFiles");

      lab.db.exec(
        "INSERT INTO employee_checks VALUES('studio','studio-researcher',1,60,9999999999999,1,'Private office history')",
      );
      lab.db
        .prepare(
          "INSERT INTO report_schedules VALUES('studio','studio-manager',1,'Scheduled',9999999999999,?)",
        )
        .run(
          JSON.stringify({
            time: "08:05",
            zone: "America/Vancouver",
            days: [2, 5],
            policy: "skip",
          }),
        );
      await page.goto(base + "/workspace/studio/team");
      await click("Team files");
      await button("Company blueprint").press("Enter");
      const mapping = panel.getByRole("combobox");
      if (await mapping.count()) await mapping.selectOption("Research");
      const review = panel.getByLabel("I reviewed what this file shares");
      await review.check();
      await panel.getByLabel("Include original time zones").check();
      assert(await button("Download blueprint").isDisabled());
      await panel.locator(".blueprintDetails").getByText(/America\/Vancouver/).waitFor();
      await panel.getByLabel("Include original time zones").uncheck();
      await review.check();
      await panel.screenshot({ path: ".data/blueprint-" + width + ".png" });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        button("Download blueprint").press("Enter"),
      ]);
      const file = readFileSync(await download.path());
      assert.doesNotMatch(
        file.toString(),
        /Vancouver|private|studio|Alder|Maya|999999999/i,
      );
      await page.goto(base + "/workspace/studio/portfolio");
      await page.getByText("Start from a company template").click();
      const upload = page.getByLabel("Import JSON");
      await upload.setInputFiles({
        name: "broken.json",
        mimeType: "application/json",
        buffer: Buffer.from("{}"),
      });
      await click("Preview team");
      await page.locator(".draftImport").getByRole("alert").waitFor();
      await upload.setInputFiles({
        name: "company.json",
        mimeType: "application/json",
        buffer: file,
      });
      await click("Preview team");
      await page.getByText("Loaded company.json").waitFor();
      await page.getByLabel("New company name").fill("New local team");
      await page.getByText(/08:05 UTC/).waitFor();
      await page
        .locator(".draftImport")
        .screenshot({ path: ".data/blueprint-import-" + width + ".png" });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await button("Create paused company").press("Enter");
      await page
        .getByText(/New local team created with AI runs paused/)
        .waitFor();
      const office = String(
        lab.db
          .prepare("SELECT office FROM profiles WHERE name='New local team'")
          .get()?.office,
      );
      assert.match(office, /^org/);
      await page.goto(base + "/workspace/" + office + "/team");
      await button("Team files").waitFor();
      assert.equal(
        lab.db
          .prepare("SELECT held FROM execution_holds WHERE scope=?")
          .get(office)?.held,
        1,
      );
      assert.equal(
        lab.db
          .prepare("SELECT status FROM report_schedules WHERE office=?")
          .get(office)?.status,
        "Draft",
      );
      assert.equal(
        lab.db
          .prepare("SELECT minutes FROM proposed_heartbeats WHERE office=?")
          .get(office)?.minutes,
        60,
      );
      assert.equal(calls, 0);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "anonymous download, malformed import recovery, paused new company, dormant timers passed",
      );
      await page.close();
    } finally {
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
