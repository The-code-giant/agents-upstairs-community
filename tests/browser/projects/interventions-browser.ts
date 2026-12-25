import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    const calls: string[] = [],
      errors: string[] = [];
    const held = Array.from({ length: 3 }, () => {
      let release!: () => void, enter!: () => void;
      const gate = new Promise<void>((r) => (release = r)),
        started = new Promise<void>((r) => (enter = r));
      return { release, gate, enter, started };
    });
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async (_, prompt) => {
        const i = calls.length;
        calls.push(prompt);
        if (held[i]) {
          held[i].enter();
          await held[i].gate;
        }
        return {
          status: "ok",
          tokens: 7,
          text:
            i === 0
              ? "Delivery on Friday"
              : JSON.stringify({
                  action: "finish",
                  reason:
                    i === 3 ? "Confirmed in local time" : "DISCARDED_RESPONSE",
                }),
        };
      },
    );
    lab.db
      .prepare("INSERT OR REPLACE INTO limit_controls VALUES(?,0,1)")
      .run("studio");
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const a = server.address();
    assert(a && typeof a !== "string");
    const page = await browser.newPage({ viewport: { width, height: 920 } });
    page.setDefaultTimeout(8000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    try {
      let offline = true;
      let writes = 0;
      await page.route("**/api/studio/desk", async route => {
        if (route.request().method() === "POST") {
          if (++writes === 1) return route.fulfill({status:409,body:"Draft changed. Check your selection."});
        } else if (offline) return route.abort("failed");
        await route.continue();
      });
      await page.goto("http://127.0.0.1:" + a.port + "/workspace/studio/work");
      await page.getByText("Can’t open projects").waitFor();
      const retry = page.getByRole("button",{name:"Retry connection"});
      offline = false;
      await retry.press("Enter");
      await page.getByLabel("Project goal").fill("Confirm delivery date");
      await page.getByLabel("Who starts?").selectOption("studio-researcher");
      await page.getByLabel("Maximum Codex runs").selectOption("5");
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const preview = page.getByLabel("Assignment preview");
      await preview.getByText("Confirm delivery date").waitFor();
      await preview.getByText("Maya Chen").waitFor();
      await preview.getByText(/Up to 5 runs/).waitFor();
      assert.equal(calls.length, 0);
      assert(
        await preview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      if (width === 375)
        await preview.screenshot({ path: ".data/work-brief-phone.png" });
      await button("Start project").click();
      const rejected = page.getByText("Draft changed. Check your selection.");
      await rejected.waitFor();
      offline = true;
      await button("Reload").click();
      await page.getByText("Updates paused").waitFor();
      await rejected.waitFor();
      assert(await button("Start project").isDisabled());
      await page.screenshot({path:".data/work-recovery-"+width+".png"});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      offline = false;
      await retry.press("Enter");
      await retry.waitFor({state:"detached"});
      await rejected.waitFor();
      assert.equal(await page.getByLabel("Who starts?").inputValue(),"studio-researcher");
      assert.equal(await page.getByLabel("Project goal").inputValue(),"Confirm delivery date");
      assert.equal(writes,1);
      assert.equal(calls.length,0);
      await button("Start project").click();
      const control = page.getByRole("group", { name: "Project controls" });
      const change = control.getByText("Change instructions");
      const input = control.getByLabel("Instructions for this project");
      const ready = async (i: number) => {
        await Promise.race([held[i].started, page.waitForTimeout(5000)]);
        assert.equal(calls.length, i + 1);
        await page.reload();
        await change.press("Enter");
        await button("Queue for next step").waitFor();
      };
      await ready(0);
      assert(await button("Queue for next step").isDisabled());
      await input.fill("Check the time zone");
      const beforeRecovery = writes;
      offline = true;
      await button("Reload").click();
      await page.getByText("Updates paused").waitFor();
      assert.equal(await input.inputValue(),"Check the time zone");
      offline = false;
      // Let the normal background GET recover while the draft remains open.
      await retry.waitFor({state:"detached", timeout:14000});
      assert.equal(await input.inputValue(),"Check the time zone");
      assert.equal(writes,beforeRecovery);
      assert.equal(calls.length,1);
      await control.screenshot({ path: ".data/intervene-" + width + ".png" });
      assert(
        await control.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      const second = await browser.newPage({viewport:{width,height:920}});
      await second.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await second.goto(page.url());
      const pause = second.getByRole("button", {
        name: "Pause project",
        exact: true,
      });
      await pause.click();
      const confirmPause = second.getByRole("button", {
        name: "Confirm pause",
      });
      assert(await confirmPause.isEnabled());
      await button("Queue for next step").press("Enter");
      const dialog = page.locator("dialog.impactReview");
      await dialog.getByText("Check the time zone").waitFor();
      assert.equal(calls.length, 1);
      await button("Queue instructions").press("Enter");
      await control.getByText("Note queued for the next step").waitFor();
      await second
        .locator("dialog.impactReview")
        .getByRole("alert")
        .waitFor({ timeout: 16000 });
      assert(await confirmPause.isDisabled());
      await second.keyboard.press("Escape");
      await second
        .getByText("Check the time zone", { exact: true })
        .first()
        .waitFor();
      await pause.click();
      await second
        .locator("dialog.impactReview")
        .getByText(/will be withdrawn/)
        .waitFor();
      await second.keyboard.press("Escape");
      await second.close();
      assert.equal(calls.length, 1);
      await page.reload();
      await control.getByText("Check the time zone", { exact: true }).waitFor();
      await change.press("Enter");
      await input.fill("Unsent correction");
      held[0].release();
      const pendingNote = control.getByLabel("Unsent instructions");
      await pendingNote.waitFor({ timeout: 14000 });
      assert.equal(await control.count(), 1);
      assert.equal(await pendingNote.inputValue(), "Unsent correction");
      await button("Use for current step").press("Enter");
      await change.press("Enter");
      assert.equal(await input.inputValue(), "Unsent correction");
      assert.doesNotMatch(calls[1], /Unsent correction/);
      assert.match(calls[1], /Check the time zone/);
      await input.fill("Use local time");
      await button("Replace instructions now").press("Enter");
      await dialog.getByText("Use local time").waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await input.inputValue(), "Use local time");
      assert.equal(calls.length, 2);
      await button("Replace instructions now").press("Enter");
      await button("Restart step").press("Enter");
      await page
        .getByText(/Instructions replaced/)
        .first()
        .waitFor();
      held[1].release();
      await ready(2);
      assert.match(calls[2], /Use local time/);
      assert.doesNotMatch(calls[2], /Check the time zone/);
      await button("Pause project").press("Enter");
      await dialog.getByText(/Late results/).waitFor();
      await page.screenshot({ path: ".data/impact-pause-" + width + ".png" });
      assert(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      await button("Confirm pause").press("Enter");
      await page
        .getByText(/Paused by you/)
        .first()
        .waitFor();
      held[2].release();
      await button("Decisions").click();
      await page.reload();
      await page
        .getByText(/Paused by you/)
        .first()
        .waitFor();
      assert.equal(calls.length, 3);
      await page
        .locator(".projectActivity")
        .screenshot({ path: ".data/paused-" + width + ".png" });
      await page.getByLabel("Project feedback").fill("Use the confirmed time");
      await button("Resume").click();
      await button("Work").click();
      await page
        .getByText("Confirmed in local time", { exact: true })
        .first()
        .waitFor({ timeout: 13000 });
      const row = lab.db
        .prepare("SELECT body FROM projects WHERE office='studio'")
        .get();
      const p = JSON.parse(String(row!.body));
      assert.equal(p.state, "Ready");
      assert.equal(p.used, 4);
      assert.equal(p.limit, 5);
      const settings = page
        .locator("details.runPick")
        .filter({ hasText: "Update remaining steps" });
      await settings.locator(":scope > summary").click();
      await settings
        .getByLabel("Queue priority", { exact: true })
        .selectOption("urgent");
      await button("Update remaining steps").click();
      await dialog.getByText(/urgent priority/).waitFor();
      await button("Go back").click();
      const current = () =>
        JSON.parse(
          String(
            lab.db
              .prepare("SELECT body FROM projects WHERE office='studio'")
              .get()!.body,
          ),
        );
      assert.equal(current().revision, p.revision);
      await button("Update remaining steps").click();
      await button("Apply settings").click();
      await page
        .locator(".runPick summary")
        .filter({ hasText: "urgent priority" })
        .first()
        .waitFor();
      assert.equal(current().settings.priority, "urgent");
      assert.equal(calls.length, 4);
      assert.equal(
        p.receipts.filter((r: { result: string }) => r.result === "Interrupted")
          .length,
        2,
      );
      assert.doesNotMatch(JSON.stringify(p), /DISCARDED_RESPONSE/);
      assert.equal(calls.length, 4);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "queued note, rejected late decisions, replace, pause, reload, Decisions and resume passed",
      );
    } catch (e) {
      console.log(
        calls.length,
        (await page.locator("body").innerText()).slice(-1150),
      );
      throw e;
    } finally {
      for (const h of held) h.release();
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
