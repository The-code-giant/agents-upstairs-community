import { Vault } from "../../../server/workspace/vault";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { once } from "node:events";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";

assert.equal(
  readFileSync("src/use-stick-to-bottom.LICENSE.txt", "utf8"),
  readFileSync("node_modules/use-stick-to-bottom/LICENSE.txt", "utf8"),
);
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    let release = () => {};
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        calls++;
        return { status: "ok", tokens: 6, text: "Synthetic reply " + calls };
      },
    );
    new Vault(lab).handle("studio", {
      kind: "save",
      draft: { source: "Handoff guide", text: "Prepare a handoff outline with dates." },
      days: 7,
    });
    const seed = lab.db.prepare("INSERT INTO dialogue VALUES(?,?,?,?,?,?,?)");
    for (let i = 0; i < 26; i++)
      seed.run(
        "studio",
        randomUUID(),
        "studio-manager",
        "Older question " + i,
        "Earlier answer " + i,
        "Answered",
        Date.now() + i,
      );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const a = server.address();
    assert(a && typeof a === "object");
    const p = await browser.newPage({
      viewport: { width, height: 900 },
      hasTouch: width === 375,
      reducedMotion: "reduce",
    });
    const errors: string[] = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(5500);
    try {
      await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
      await p.goto(
        "http://127.0.0.1:" + a.port + "/workspace/studio/office?view=focus",
      );
      const log = p.getByRole("log");
      const box = p.getByLabel("Message Office manager", { exact: true });
      const button = (name: string) =>
        p.getByRole("button", { name, exact: true });
      const send = button("Send");
      await box.waitFor();
      const atEnd = () =>
        p.waitForFunction(() => {
          const el = document.querySelector(".thread")!;
          return el.scrollHeight - el.clientHeight - el.scrollTop < 6;
        });
      await atEnd();
      const posts: { person: string; id: string; text: string }[] = [];

      let gate = new Promise<void>((r) => (release = r));
      let hold = true;
      let drop = false,
        rejectOnce = false;
      let snapshot = "";
      await p.route("**/api/studio/desk", async (route) => {
        const request = route.request();
        if (request.method() === "POST") {
          posts.push(request.postDataJSON());
          if (hold) await gate;
          if (rejectOnce) {
            rejectOnce = false;
            const res = await route.fetch({
              postData: {
                ...request.postDataJSON(),
                person: "retired-fixture",
              },
            });
            assert.equal(res.status(), 400);
            assert.equal(res.headers()["x-companyos-chat"], "declined");
            await route.fulfill({ response: res });
            return;
          }
          const res = await route.fetch();
          if (drop) {
            drop = false;
            await route.abort("failed");
            return;
          }
          await route.fulfill({ response: res });
        } else if (snapshot)
          await route.fulfill({
            contentType: "application/json",
            body: snapshot,
          });
        else await route.continue();
      });
      await box.fill("Can you review the summary?");
      if (width === 375) {
        await box.press("Enter");
        assert.equal(posts.length, 0);
        await send.click();
      } else await box.press("Enter");
      await log.getByRole("status").waitFor();
      assert(await send.isDisabled());
      await atEnd();
      await log.focus();
      if (width === 1440) {
        await log.hover();
        await p.mouse.wheel(0, -500);
      } else {
        await log.press("Home");
        await p.waitForFunction(
          () => document.querySelector(".thread")!.scrollTop === 0,
        );
      }
      await p.waitForFunction(() => {
        const el = document.querySelector(".thread")!;
        return el.scrollTop + el.clientHeight + 300 < el.scrollHeight;
      });
      const jump = p.locator(".jumpLatest");
      await jump.waitFor();
      const top = await log.evaluate((el) => el.scrollTop);
      hold = false;
      release();
      await log.getByText("Synthetic reply 1", { exact: true }).waitFor();
      await jump.filter({ hasText: "New reply" }).waitFor();
      assert(Math.abs((await log.evaluate((el) => el.scrollTop)) - top) < 5);
      await p.screenshot({ path: ".data/chat-reading-" + width + ".png" });
      await jump.press("Enter");
      await atEnd();
      await jump.waitFor({ state: "hidden" });
      assert.equal(posts.length, 1);
      gate = new Promise<void>((r) => (release = r));
      hold = true;
      const oldField = await box.elementHandle();
      await box.fill("Outline the next milestone.");
      await send.click();
      await log.getByRole("status").waitFor();
      await p.getByRole("button", { name: /Talk to Maya Chen/ }).click();
      const maya = p.getByLabel("Message Maya Chen", { exact: true });
      assert.equal(await oldField.evaluate((el) => el.isConnected), false);
      await maya.fill("For Maya only");
      const recall = p.locator('.composer input[name="recall"]');
      await recall.check();
      if (width === 375) await maya.focus();
      else await recall.evaluate((el) => el.blur());
      assert.equal(
        await p.evaluate(() => document.activeElement === document.body),
        width === 1440,
      );
      assert(await send.isDisabled());
      hold = false;
      release();
      await p.waitForFunction(() =>
        document.querySelector(".composer button[type=submit]:enabled"),
      );
      assert.equal(await maya.inputValue(), "For Maya only");
      assert.equal(
        await maya.evaluate((el) => document.activeElement === el),
        width === 375,
      );
      assert(await recall.isChecked());
      assert(!(await log.innerText()).includes("Synthetic reply 2"));
      await p.getByRole("button", { name: /Talk to Office manager/ }).click();
      await log.getByText("Synthetic reply 2").waitFor();
      snapshot = await p.evaluate(async () =>
        (
          await fetch("/api/studio/desk", {
            headers: { Authorization: "Bearer fixture" },
          })
        ).text(),
      );
      drop = true;
      await box.fill("Prepare a handoff outline.");
      await recall.check();
      await button("Preview matching notes").click();
      await button("Use 1 note").click();
      await send.click();
      const retry = p
        .locator(".composer button[type=submit]")
        .filter({ hasText: "Retry" });
      await retry.waitFor();
      assert.equal(calls, 3);
      assert.equal(await box.inputValue(), "Prepare a handoff outline.");
      await p.getByRole("button", { name: /Talk to Maya Chen/ }).click();
      assert.equal(await maya.inputValue(), "For Maya only");
      await p.getByRole("button", { name: /Talk to Office manager/ }).click();
      await p.waitForFunction(
        () =>
          document.activeElement ===
          document.querySelector(".composer textarea"),
      );
      await p.locator(".focusFacts").waitFor({ state: "attached" });
      assert.equal(await p.locator(".focusIdentity").count(), 1);
      assert.equal(await p.locator(".focusFacts").count(), 1);
      await button("Review 1 selected note").waitFor();
      assert(await recall.isChecked());
      await box.fill("New question");
      assert.equal(await retry.count(), 0);
      assert(await send.isDisabled());
      await box.fill("Prepare a handoff outline.");
      await retry.waitFor();
      await p.screenshot({ path: ".data/chat-retry-" + width + ".png" });
      snapshot = "";
      await retry.press("Enter");
      await log.getByText("Synthetic reply 3").waitFor();
      assert.equal(calls, 3);
      assert.equal(posts.length, 4);
      assert.deepEqual(posts[2], posts[3]);
      assert.equal(await recall.isChecked(), false);
      assert.equal(
        await log
          .getByText("Prepare a handoff outline.", { exact: true })
          .count(),
        1,
      );
      await box.fill("Can we set up a weekly sales review?");
      await send.click();
      await log.getByText(/Review sales report in Extensions/).waitFor();
      assert.equal(calls, 3);
      rejectOnce = true;
      await box.fill("Check this draft.");
      await send.click();
      await p.getByText(/Message declined/).waitFor();
      assert.equal(await box.inputValue(), "Check this draft.");
      assert.equal(await button("Retry").count(), 0);
      await box.fill("Studio draft only");
      const company = p.getByLabel("Company", { exact: true });
      await company.selectOption("cloud");
      await p.waitForURL(/cloud\/office/);
      const active = p.locator(".hqDesk .composer textarea");
      await active.waitFor();
      assert.equal(await active.inputValue(), "");
      await active.fill("Cloud draft");
      lab.db.prepare("INSERT INTO prior_usage VALUES(?,46288)").run(Date.now());
      await company.selectOption("studio");
      await p.waitForURL(/studio\/office/);
      await box.waitFor();
      assert.equal(await box.inputValue(), "Studio draft only");
      await p.locator(".chatLimit").waitFor();
      assert(await send.isDisabled());
      await box.fill("hi");
      await send.click();
      await log.getByText(/Hi! I’m Office manager/).waitFor();
      assert.equal(calls, 3);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "reading anchor, jump, recipient, interrupted response, replay, local review, rejection, office isolation, budget passed",
      );
    } finally {
      release();
      await p.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
