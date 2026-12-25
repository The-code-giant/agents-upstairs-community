import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375])
    for (const route of ["manager", "inbox?person=studio-researcher"]) {
      const lab = new Lab(":memory:");
      let calls = 0,
        posts = 0;
      const server = serve(
        lab,
        "fixture",
        "dist",
        undefined,
        undefined,
        undefined,
        async () => {
          calls++;
          return { status: "ok", text: "Unexpected", tokens: 1 };
        },
      );
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const addr = server.address();
      assert(addr && typeof addr !== "string");
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      page.setDefaultTimeout(5500);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      let fail = true,
        hold = false;
      const held = latch();
      const release = latch();
      try {
        await page.route("**/api/studio/desk", async (r) => {
          if (r.request().method() !== "GET") {
            posts++;
            return r.fallback();
          }
          if (hold) {
            hold = false;
            const response = await r.fetch();
            held.resolve();
            await release.promise;
            return r.fulfill({ response });
          }
          if (fail) return r.fulfill({ status: 503, body: "Host unavailable" });
          await r.fallback();
        });
        await page.goto(
          "http://127.0.0.1:" + addr.port + "/workspace/studio/" + route,
        );
        const retry = page.locator(".workRecovery button");
        await page.getByText("Can’t open chat").waitFor();
        fail = false;
        await retry.press("Enter");
        const input = page.locator(".composer textarea").first();
        const send = page.locator(".composer button[type=submit]").first();
        await input.fill("Hi");
        assert(await send.isEnabled());
        const wake = () =>
          page.evaluate(() =>
            document.dispatchEvent(new Event("visibilitychange")),
          );
        if (route.startsWith("inbox")) {
          hold = true;
          await wake();
          await Promise.race([
            held.promise,
            page.waitForTimeout(5000).then(() => {
              throw Error("Expected desk refresh");
            }),
          ]);
          fail = true;
          await page.locator(".inboxRefresh").click();
          await retry.waitFor();
          const late = page.waitForResponse(
            (r) => r.url().endsWith("/api/studio/desk") && r.ok(),
          );
          release.resolve();
          await (await late).finished();
          await page.evaluate(
            () =>
              new Promise<void>((done) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => done()),
                ),
              ),
          );
        } else {
          fail = true;
          await wake();
        }
        await page.getByText("Updates paused").waitFor();
        assert(await send.isDisabled());
        await input.press("Enter");
        assert.equal(await input.inputValue(), "Hi");
        await input.fill("What are you working on?");
        await retry.scrollIntoViewIfNeeded();
        assert(await retry.isVisible());
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
        );
        await page.screenshot({
          path: ".data/chat-loss-" + route.split("?")[0] + "-" + width + ".png",
        });
        fail = false;
        await retry.press("Enter");
        await retry.waitFor({ state: "detached" });
        assert.equal(await input.inputValue(), "What are you working on?");
        assert(await send.isEnabled());
        assert.equal(posts, 0);
        assert.equal(calls, 0);
        assert.deepEqual(errors, []);
        console.log(
          route,
          width,
          "cold retry, stale draft, reconnect without writes passed",
        );
      } catch (e) {
        console.log((await page.locator("body").innerText()).slice(-390));
        throw e;
      } finally {
        release.resolve();
        await page.close();
        await server.drain();
        lab.db.close();
      }
    }
} finally {
  await browser.close();
}
