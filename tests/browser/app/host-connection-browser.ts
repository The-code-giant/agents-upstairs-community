import { chromium, type Page } from "playwright-core";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function waitLatch(
  page: Page,
  promise: Promise<void>,
  label: string,
) {
  await Promise.race([
    promise,
    page.waitForTimeout(5000).then(() => {
      throw Error("Timed out waiting for " + label);
    }),
  ]);
}

async function twoFrames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );
}

mkdirSync(".data", { recursive: true });

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0,
      writes = 0;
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
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));

    let mode: "abort" | "fail" | "malformed" | "ok" | "unauth" = "abort";
    let hold: {
      kind: "ok" | "fail" | "abort";
      held: ReturnType<typeof latch>;
      release: ReturnType<typeof latch>;
      done: ReturnType<typeof latch>;
    } | null = null;
    const releases: Array<() => void> = [];
    const createHold = (kind: "ok" | "fail" | "abort") => {
      const entry = {
        kind,
        held: latch(),
        release: latch(),
        done: latch(),
      };
      releases.push(entry.release.resolve);
      return entry;
    };

    try {
      await page.route("**/api/portfolio", async (r) => {
        if (hold) {
          const current = hold;
          hold = null;
          try {
            if (current.kind === "ok") {
              const response = await r.fetch();
              current.held.resolve();
              await current.release.promise;
              await r.fulfill({ response });
            } else {
              current.held.resolve();
              await current.release.promise;
              if (current.kind === "abort") await r.abort("connectionrefused");
              else await r.fulfill({ status: 503, body: "Host unavailable" });
            }
          } catch {
            current.held.resolve();
          } finally {
            current.done.resolve();
          }
          return;
        }
        if (mode === "unauth")
          return r.fulfill({ status: 401, body: "Unauthorized" });
        if (mode === "abort") return r.abort("connectionrefused");
        if (mode === "fail")
          return r.fulfill({ status: 503, body: "Host unavailable" });
        if (mode === "malformed")
          return r.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify([{ id: "bad" }]),
          });
        await r.fallback();
      });
      await page.route("**/api/**", async (r) => {
        if (r.request().method() !== "GET") writes++;
        await r.fallback();
      });

      const recovery = page.locator(".hostRecovery");
      const retry = recovery.locator("button.hostRecoveryRetry");
      const wake = () =>
        page.evaluate(() =>
          document.dispatchEvent(new Event("visibilitychange")),
        );

      // 1. Initial load missing network (abort) shows no-response recovery instead of spinning forever.
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/manager",
      );
      await recovery.waitFor();
      await page.getByText("Can’t reach the local Agents Upstairs host").waitFor();
      await page
        .getByText("No response from the local Agents Upstairs host.")
        .waitFor();
      assert.equal(await recovery.locator("time").count(), 0);
      assert(
        !(await recovery.innerText()).toLowerCase().includes("paused"),
      );
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      await page.screenshot({ path: `.data/host-retry-${width}.png` });

      // 2. Failed keyboard retry returning HTTP 503 distinguishes HTTP error and restores focus to retry button.
      const hFail = createHold("fail");
      hold = hFail;
      mode = "fail";
      await retry.focus();
      await page.keyboard.press("Enter");
      await waitLatch(page, hFail.held.promise, "initial failed keyboard retry");
      assert(await retry.isDisabled());
      assert(await recovery.isVisible());
      hFail.release.resolve();
      await waitLatch(page, hFail.done.promise, "initial failed retry response");
      await page.getByText("Local Agents Upstairs host returned an error").waitFor();
      await page.getByText("HTTP 503").waitFor();
      await page.waitForFunction(() => {
        const btn = document.querySelector<HTMLButtonElement>(
          ".hostRecoveryRetry",
        );
        return !!btn && !btn.disabled;
      });
      await twoFrames(page);
      assert(await retry.evaluate((el) => document.activeElement === el));
      assert(
        !(await recovery.innerText()).toLowerCase().includes("paused"),
      );

      // 3. Pressing Enter again without refocusing succeeds and clears recovery.
      const h1 = createHold("ok");
      hold = h1;
      mode = "ok";
      await page.keyboard.press("Enter");
      await waitLatch(page, h1.held.promise, "initial recovery keyboard retry");
      assert(await retry.isDisabled());
      assert(await recovery.isVisible());
      h1.release.resolve();
      await waitLatch(page, h1.done.promise, "initial recovery ok response");
      await recovery.waitFor({ state: "detached" });

      // 4. Create an unsaved draft in the live workspace.
      const input = page.locator(".composer textarea").first();
      await input.waitFor();
      const draft = "Keep this unsaved draft during host recovery";
      await input.fill(draft);
      assert.equal(await input.inputValue(), draft);

      // 5. Superseded 200 OK aborted by a newer missing-network check must not clear recovery.
      const h2 = createHold("ok");
      hold = h2;
      await wake();
      await waitLatch(page, h2.held.promise, "held wake portfolio read");
      mode = "abort";
      await wake();
      await recovery.waitFor();
      await page.getByText("Local host unreachable").waitFor();
      await page.getByText("No response from the local host").waitFor();
      assert(await recovery.locator("time").isVisible());
      h2.release.resolve();
      await waitLatch(page, h2.done.promise, "released superseded ok read");
      await twoFrames(page);
      assert(await recovery.isVisible());
      assert.equal(await input.inputValue(), draft);
      assert(
        !(await recovery.innerText()).toLowerCase().includes("paused"),
      );
      await page.evaluate(() => window.scrollTo(0, 0));
      await retry.scrollIntoViewIfNeeded();
      assert(await retry.isVisible());
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      await page.screenshot({ path: `.data/host-return-${width}.png` });

      // 6. Failed keyboard retry in workspace (HTTP 503) distinguishes HTTP error, keeps focus and draft.
      const hFail2 = createHold("fail");
      hold = hFail2;
      mode = "fail";
      await retry.focus();
      await page.keyboard.press("Enter");
      await waitLatch(
        page,
        hFail2.held.promise,
        "workspace failed keyboard retry",
      );
      assert(await retry.isDisabled());
      assert(await recovery.isVisible());
      hFail2.release.resolve();
      await waitLatch(
        page,
        hFail2.done.promise,
        "workspace failed retry response",
      );
      await page.getByText("Local host returned an error").waitFor();
      await page.getByText("HTTP 503").waitFor();
      await page.waitForFunction(() => {
        const btn = document.querySelector<HTMLButtonElement>(
          ".hostRecoveryRetry",
        );
        return !!btn && !btn.disabled;
      });
      await twoFrames(page);
      assert(await retry.evaluate((el) => document.activeElement === el));
      assert.equal(await input.inputValue(), draft);

      // 7. Pressing Enter directly clears recovery on 200 OK and preserves draft.
      const h3 = createHold("ok");
      hold = h3;
      mode = "ok";
      await page.keyboard.press("Enter");
      await waitLatch(page, h3.held.promise, "workspace keyboard retry");
      assert(await retry.isDisabled());
      assert(await recovery.isVisible());
      h3.release.resolve();
      await waitLatch(page, h3.done.promise, "workspace recovery ok response");
      await recovery.waitFor({ state: "detached" });
      assert.equal(await input.inputValue(), draft);

      // 8. Reverse superseded order: earlier 503 aborted by newer 200 OK must not re-show recovery.
      const h4 = createHold("fail");
      hold = h4;
      await wake();
      await waitLatch(page, h4.held.promise, "held failing portfolio read");
      mode = "ok";
      const newerOk = page.waitForResponse(
        (res) => res.url().endsWith("/api/portfolio") && res.ok(),
      );
      await wake();
      await (await newerOk).finished();
      h4.release.resolve();
      await waitLatch(page, h4.done.promise, "released superseded fail read");
      await twoFrames(page);
      assert.equal(await recovery.count(), 0);
      assert.equal(await input.inputValue(), draft);

      // 9. Malformed 200 portfolio payload triggers server-error recovery without crashing or losing draft.
      mode = "malformed";
      await wake();
      await recovery.waitFor();
      await page.getByText("Local host returned an error").waitFor();
      await page.getByText("unexpected response").waitFor();
      assert.equal(await input.inputValue(), draft);
      mode = "ok";
      await retry.click();
      await recovery.waitFor({ state: "detached" });
      assert.equal(await input.inputValue(), draft);

      // 10. 401 lock flow stays intact without showing host-unreachable UI.
      assert.equal(writes, 0);
      assert.equal(calls, 0);
      mode = "unauth";
      await wake();
      await page.waitForFunction(() => document.title.startsWith("Unlock"));
      assert.equal(await recovery.count(), 0);
      assert.equal(writes, 0);
      assert.equal(calls, 0);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "initial abort, HTTP 503 distinction, failed keyboard retry focus, superseded aborts, malformed payload, draft preserved, 401 lock passed",
      );
    } catch (e) {
      console.log((await page.locator("body").innerText()).slice(-390));
      throw e;
    } finally {
      for (const release of releases) release();
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
