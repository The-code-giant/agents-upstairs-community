import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { OfficeService } from "../../../server/operations/officeService";
import { Conversations } from "../../../server/conversation/conversations";
import { serve } from "../../../server/http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const execute = async () =>
      ++calls === 1
        ? { status: "ok" as const, text: "Saved observation", tokens: 2 }
        : { status: "quota" as const };
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      execute,
    );
    const board = new OfficeService(
      new Conversations(new Runner(lab, execute)),
    );
    const office = "studio" as const;
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      board.start(office, {
        id: randomUUID(),
        employee: "studio-researcher",
        origin: { person: "studio-manager" },
        goal: "Orchard report",
        limit: 4,
        recall: false,
        due: "",
      });
      await board.resume(office);
      assert.equal(calls, 2);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const addr = server.address();
      assert(addr && typeof addr === "object");
      page.setDefaultTimeout(6500);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/manager",
      );
      const card = page.locator(".returnedProject");
      const cardNotice = card.getByText(/Estimated next check/);
      await cardNotice.waitFor();
      assert.match(
        await cardNotice.innerText(),
        /Draft saved\. Review is waiting\./,
      );
      assert.doesNotMatch(await cardNotice.innerText(), /Saved observation/);
      assert.match(await card.innerText(), /2 of 4 runs/);
      assert.match(await card.innerText(), /2 runs left/);
      assert(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await card.screenshot({ path: ".data/quota-card-" + width + ".png" });
      await card.getByText("Open in Work ↗").press("Enter");
      await page
        .locator(".workMain")
        .getByText(/Estimated next check/)
        .waitFor();
      await page.reload();
      const workNotice = page
        .locator(".workMain")
        .getByText(/No work was sent to another provider/);
      await workNotice.waitFor();
      assert.match(
        await workNotice.innerText(),
        /Draft saved\. Review is waiting\./,
      );
      assert.doesNotMatch(await workNotice.innerText(), /Saved observation/);
      await page
        .getByRole("button", { name: "Pause project", exact: true })
        .click();
      const dialog=page.getByRole("dialog");
      await dialog.getByText(/2 recorded so far/).waitFor();
      await dialog.getByRole("button",{name:"Confirm pause"}).click();
      await page
        .locator(".workMain")
        .getByText(/Paused by you/)
        .first()
        .waitFor();
      const p = board.list(office)[0];
      assert.equal(p.used, 2);
      assert.equal(p.tickets[0].output, "Saved observation");
      lab.db.exec("UPDATE holds SET until_ms=0");
      await board.resume(office);
      assert.equal(calls, 2);
      assert.deepEqual(errors, []);
      console.log(width, "wait, reload, pause and retained draft passed");
    } finally {
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
