import { Runner } from "../../../server/runtime/runner";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";

import { serve } from "../../../server/http";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const manager of [false, true])
    for (const width of [1440, 375]) {
      const lab = new Lab(":memory:");
      const calls: string[] = [];
      const server = serve(
        lab,
        "fixture",
        "dist",
        undefined,
        undefined,
        undefined,
        async (_, p) => {
          calls.push(p);
          return {
            status: "ok",
            tokens: 2,
            text:
              calls.length === 1
                ? "Private copy of PINNED_LINE"
                : JSON.stringify({
                    action: "finish",
                    reason: "The sample is ready.",
                  }),
          };
        },
      );
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      try {
        const addr = server.address();
        assert(addr && typeof addr !== "string");
        const base = "http://127.0.0.1:" + addr.port + "/workspace/studio/";

        const employee = "studio-researcher";
        const page = await browser.newPage({
          viewport: { width, height: 950 },
        });
        page.setDefaultTimeout(5000);
        await page.addInitScript(() =>
          sessionStorage.setItem("owner", "fixture"),
        );
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        const requests: string[] = [];
        page.on("request", (r) => {
          if (!r.url().startsWith(new URL(base).origin + "/"))
            errors.push(r.url());
          if (r.postData()) requests.push(r.postData()!);
        });

        const button = (name: string) =>
          page.getByRole("button", { name, exact: true });
        await page.goto(base + "office?view=focus");
        if (!manager) {
          await page.getByLabel("Find anyone").fill("Maya");
          await page.locator(".viewRow button").first().click();
        }
        const box = page.getByLabel(
          manager ? "Message Office manager" : "Message Maya Chen",
          { exact: true },
        );
        await box.fill("Summarize changes in weekly traffic");
        await button("Plan a task").click();
        const panel = page.locator(".chatProposal");
        const who = panel.getByLabel("First assignment");
        if (manager) {
          const plan = panel.getByLabel("Review the plan first");
          await plan.check();
          assert.ok(await who.isDisabled());
          assert.equal(await panel.locator(".privateDoc").count(), 0);
          await plan.uncheck();
          await who.selectOption(employee);
          const open = panel.getByText(/Share selected lines with Maya/);
          const localFile = panel.getByLabel("Private document");
          const attach = async () => {
            await open.click();
            await localFile.setInputFiles({
              name: "discard.txt",
              mimeType: "text/plain",
              buffer: Buffer.from("DISCARD_ME"),
            });
            await panel.getByLabel(/Allow Maya Chen to use/).check();
          };
          await attach();
          if (width === 1440) {
            new Runner(lab).settings.set("studio", employee, {
              effort: "high",
            });
            await panel
              .getByText(/processing settings changed/)
              .waitFor({ timeout: 26000 });
            assert.ok(await panel.locator(".briefGo").isDisabled());
          }
          await button("Remove document").click();
          assert.ok(await who.isEnabled());
          assert.ok(await panel.getByText(/Add sources or edit/).isEnabled());
          await who.selectOption("");
          await who.selectOption(employee);
          await attach();
          await panel.getByText("Cancel", { exact: true }).click();
          await button("Plan a task").click();
          await who.selectOption(employee);
          assert.equal(await localFile.inputValue(), "");
          assert.doesNotMatch(requests.join(""), /DISCARD_ME/);
        }
        assert.equal(await who.inputValue(), employee);
        await panel.getByText(/Share selected lines with Maya/).press("Enter");
        const file = panel.getByLabel("Private document");
        const data = "OMIT_FIRST\nPINNED_LINE\nOMIT_LAST";
        if (width === 375)
          await file.setInputFiles({
            name: "summary.md",
            mimeType: "text/markdown",
            buffer: Buffer.from(data),
          });
        else {
          const transfer = await page.evaluateHandle((text) => {
            const dt = new DataTransfer();
            dt.items.add(
              new File([text], "summary.md", { type: "text/markdown" }),
            );
            return dt;
          }, data);
          await panel
            .locator(".excerptDrop")
            .dispatchEvent("drop", { dataTransfer: transfer });
        }
        assert.match(await file.inputValue(), /summary.md$/);
        await panel.getByLabel("From line").fill("2");
        await panel.getByLabel("Through line").fill("2");
        const start = panel.locator(".briefGo");
        assert.ok(await start.isDisabled());
        assert.ok(await who.isDisabled());
        assert.ok(await panel.getByText(/Add sources or edit/).isDisabled());
        const consent = panel.getByLabel(/Allow Maya Chen to use line 2/);
        await consent.check();
        await panel.getByText(/summary.md · Lines 2/).waitFor();
        assert.ok(await start.isEnabled());
        assert.equal(calls.length, 0);
        assert.ok(!requests.join("").includes("PINNED_LINE"));
        await panel.locator(".privateDoc").scrollIntoViewIfNeeded();
        await page.screenshot({ path: ".data/chatfile-" + width + ".png" });
        assert.ok(
          await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        );
        await page.route("**/api/studio/desk", (route) =>
          route.request().method() === "POST"
            ? route.abort()
            : route.continue(),
        );
        await start.click();
        await panel.getByText(/Couldn’t confirm/).waitFor();
        assert.equal(calls.length, 0);
        assert.equal(await who.inputValue(), employee);
        assert.ok(await consent.isChecked());
        assert.equal(
          await panel.getByLabel("What should the team deliver?").inputValue(),
          "Summarize changes in weekly traffic",
        );
        await page.unroute("**/api/studio/desk");
        await start.click();
        await panel.waitFor({ state: "hidden" });
        await page.waitForFunction(
          () =>
            document.body.innerText.includes("Review sharing request") ||
            document.body.innerText.includes("Sharing request"),
          null,
          { timeout: 12000 },
        );
        assert.equal(calls.length, 1);
        assert.match(calls[0], /PINNED_LINE/);
        assert.doesNotMatch(requests.join(""), /OMIT_FIRST|OMIT_LAST/);
        assert.equal(
          lab.db.prepare("SELECT count(*) n FROM projects").get()?.n,
          1,
        );
        assert.equal(
          lab.db.prepare("SELECT count(*) n FROM dialogue").get()?.n,
          0,
        );
        assert.doesNotMatch(
          await page.locator("body").innerText(),
          /PINNED_LINE/,
        );
        assert.deepEqual(errors, []);
        console.log(
          width,
          "private assignment, recipient lock, failed submit and retry passed",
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
