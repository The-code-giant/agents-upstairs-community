import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { Staff } from "../../../server/team/staff";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    const calls: string[] = [],
      errors: string[] = [];
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async (_, prompt) => {
        calls.push(prompt);
        return {
          status: "ok",
          tokens: 4,
          text: [
            JSON.stringify({
              action: "ask",
              reason: "What is the delivery date?",
            }),
            "Friday per line one",
            "Delivery is Friday.",
            JSON.stringify({
              action: "finish",
              reason: "Date checked against the reference",
            }),
          ][calls.length - 1],
        };
      },
    );
    lab.db
      .prepare("INSERT OR REPLACE INTO limit_controls VALUES(?,0,1)")
      .run("studio");
    new Staff(lab.db).apply("studio", {
      kind: "ownerHire",
      role: "Researcher",
      name: "Jess",
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const page = await browser.newPage({ viewport: { width, height: 960 } });
    page.setDefaultTimeout(8500);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    try {
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/work",
      );
      await page.getByLabel("Project goal").fill("Confirm delivery date");
      await page.getByLabel("Who starts?").selectOption("studio-researcher");
      await page.getByLabel("Maximum Codex runs").selectOption("5");
      await page.locator(".briefOptions > summary").click();
      await page.getByText("Add reference material", { exact: true }).click();
      await page
        .getByLabel("Reference material", { exact: true })
        .fill("Delivery slot booked Friday.");
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      await button("Start project").click();
      const panel = page.locator(".peerQuestion");
      await panel.locator("summary").press("Enter");
      await panel.getByRole("combobox").selectOption({ index: 1 });
      await panel.getByText("Delivery slot booked Friday.").waitFor();
      assert.equal(calls.length, 1);
      assert(
        await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      await panel.screenshot({ path: ".data/peer-approve-" + width + ".png" });
      await button("Share and ask Jess").press("Enter");
      await page
        .getByText("Date checked against the reference", { exact: true })
        .first()
        .waitFor({ timeout: 16000 });
      await page.reload();
      const evidence = page.getByRole("group", { name: "Research evidence" });
      await evidence.getByText("Friday per line one").waitFor();
      await evidence.getByText("Jess", { exact: true }).waitFor();
      assert.equal(calls.length, 4);
      assert.deepEqual(errors, []);
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      console.log(
        width,
        "approved single question, original writer, review, reload passed",
      );
    } catch (e) {
      console.log(
        calls.length,
        (await page.locator("body").innerText()).slice(-950),
      );
      throw e;
    } finally {
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
