import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
type AxeStatic = typeof import("axe-core");
const source = readFileSync("node_modules/axe-core/axe.min.js", "utf8");
const browser = await chromium.launch({ channel: "chrome" });
let failures = 0;
try {
  for (const width of [1440, 375]) {
    for (const view of ["welcome", "studio", "office", "lab", "team", "finder"]) {
      const lab = new Lab(":memory:", view !== "welcome");
      const server = serve(
        lab,
        "sample",
        "dist",
        undefined,
        undefined,
        undefined,
        async () => {
          throw Error("offline");
        },
      );
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      const a = server.address();
      assert(a && typeof a !== "string");
      const page = await browser.newPage({
        viewport: { width, height: 880 },
        reducedMotion: "reduce",
      });
      try {
        page.setDefaultTimeout(6000);
        await page.addInitScript({ content: source });
        if (view !== "welcome")
          await page.addInitScript(() =>
            sessionStorage.setItem("owner", "sample"),
          );
        await page.goto(
          "http://127.0.0.1:" +
            a.port +
            "/#" +
            (view === "finder" || view === "studio" ? "office" : view),
        );
        await page.getByText("Loading workspace…").waitFor({ state: "hidden" });
        if (view === "finder") {
          await page.getByRole("button", { name: "Search company" }).click();
          await page.getByRole("listbox").getByRole("option", { selected: true }).waitFor();
        } else if (view === "lab") {
          await page.getByText("Try a business template").click();
          await page.getByText("Practice an app launch").click();
          await page.getByLabel("Evidence of demand").waitFor();
        } else if (view === "studio") {
          await page.locator(".sharedStudio").waitFor();
          await page.getByRole("button",{name:"Studio",exact:true,pressed:true}).waitFor();
        } else if (view === "office") {
          await page.getByText("Chat with Office manager").first().waitFor();
          await page.getByRole("button",{name:"All rooms",exact:true}).press("Enter");
          const launcher = page.getByRole("button", {
            name: "Meeting Room",
            exact: true,
          });
          const dialog = page.getByRole("dialog", { name: "Meeting Room" });
          for (const action of ["Escape", "Close"]) {
            await launcher.press("Enter");
            await dialog.waitFor();
            assert.match(await dialog.ariaSnapshot(), /heading "Meeting Room"/);
            assert(
              await dialog.evaluate((el) =>
                el.contains(document.activeElement),
              ),
            );
            if (action === "Escape") await page.keyboard.press("Escape");
            else
              await dialog
                .getByRole("button", { name: "Close" })
                .press("Enter");
            await dialog.waitFor({ state: "hidden" });
            assert(
              await launcher.evaluate((el) => document.activeElement === el),
              "Restore focus after " + action,
            );
          }
        } else if (view === "team")
          await page
            .getByRole("button", { name: /^Inspect .* Maya Chen / })
            .waitFor();
        else {
          await page
            .getByRole("heading", { name: "Welcome to Agents Upstairs" })
            .waitFor();
          await page.getByLabel("Owner key", { exact: true }).fill("wrong-key");
          await page.keyboard.press("Enter");
          const error = page.getByRole("alert");
          await error.waitFor();
          assert.match(await error.ariaSnapshot(), /Could not unlock/);
          await page
            .getByRole("button", {
              name: "Already have a password? Use password",
              exact: true,
            })
            .press("Enter");
          await page.getByLabel("Local password").fill("wrong-sample-password");
          await page.keyboard.press("Enter");
          await error.waitFor();
          assert.match(await error.ariaSnapshot(), /Could not unlock/);
          await page.getByText("First time? Use owner key").press("Enter");
          await page.getByLabel("Owner key", { exact: true }).fill("sample");
          await page.keyboard.press("Enter");
          await page.getByText("Set up on this device").waitFor();
        }
        await page.keyboard.press("Tab");
        assert(
          await page.evaluate(() => document.activeElement !== document.body),
          "Tab did not reach a control",
        );
        const checks = await page.evaluate(async () => {
          const axe = (window as typeof window & { axe: AxeStatic }).axe;
          const report = await axe.run(document, {
            runOnly: {
              type: "tag",
              values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
            },
          });
          return report.violations.map((r) => ({
            id: r.id,
            count: r.nodes.length,
            samples: r.nodes
              .slice(0, 3)
              .map((n) => [n.target, n.failureSummary]),
          }));
        });
        console.log(width, view, JSON.stringify(checks));
        failures += checks.length;
      } finally {
        await page.close();
        await server.drain();
        lab.db.close();
      }
    }
  }
} finally {
  await browser.close();
}
assert.equal(failures, 0);
