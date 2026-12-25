import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const server = serve(
      lab,
      "offline",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        calls++;
        throw Error("Offline only");
      },
    );
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const a = server.address();
      assert(a && typeof a !== "string");
      const url = "http://127.0.0.1:" + a.port;
      const p = await browser.newPage({ viewport: { width, height: 880 } });
      p.setDefaultTimeout(4800);
      const errors: string[] = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("request", (r) => {
        if (!r.url().startsWith(url + "/") && !r.url().startsWith("blob:"))
          errors.push(r.url());
      });
      await p.addInitScript(() => sessionStorage.setItem("owner", "offline"));
      await p.goto(url + "/#lab");
      const button = (name: string) =>
        p.getByRole("button", { name, exact: true });
      const press = (name: string) => button(name).press("Enter");
      const wait = (value: string) =>
        p.getByText(value, { exact: false }).first().waitFor();
      const fits = async () =>
        assert(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
          "overflow at " + width,
        );
      const run = async (id: string, mode = "normal") => {
        await p.getByRole("combobox", { name: "Scenario" }).selectOption(mode);
        await p.getByLabel("Event ID", { exact: true }).fill(id);
        await press("Run simulation");
        await wait("Run receipt · " + id);
      };
      await wait("Run a simulation to inspect");
      const launch = p
        .locator("summary")
        .filter({ hasText: "Practice an app launch" });
      await launch.press("Enter");
      await p.getByLabel("Evidence of demand").fill("Three quote requests");
      await p
        .getByLabel("Contrary evidence")
        .fill("Two users prefer flat fees");
      await p.getByRole("combobox", { name: "Decision" }).selectOption("Build");
      await press("Save decision");
      await p.getByLabel("Billable hours").press("ArrowRight");
      await wait("3 hours × $80 = $240");
      await press("Approve prototype scope");
      const artifact = p.getByLabel("Sample build SHA-256");
      await artifact.fill("a".repeat(64));
      await p.getByLabel("Desktop test receipt").fill("desktop-1");
      await p.getByLabel("Phone test receipt").fill("mobile-2");
      await p.getByLabel("Release notes").fill("Hourly estimator");
      await press("Stage sample build");
      await press("Approve simulated release");
      await wait("Simulated release approved");
      await fits();
      if (process.env.SHOTS)
        await launch
          .locator("..")
          .screenshot({ path: join(tmpdir(), "quote-" + width + ".png") });
      await artifact.fill("b".repeat(64));
      await wait("Stage the edited build");
      await press("Stage sample build");
      await button("Approve simulated release").waitFor();
      await p.getByLabel("Hourly rate").fill("100");
      assert.equal(await button("Approve simulated release").count(), 0);
      await launch.press("Enter");
      const teams = p
        .locator("summary")
        .filter({ hasText: "Try a business template" });
      await teams.press("Enter");
      await p.getByLabel("Chief of staff", { exact: true }).uncheck();
      await p.getByLabel("Compare role counts").check();
      await wait("Solo · 2");
      const select = p.getByRole("combobox", { name: "Sample team" });
      await select.selectOption("Store");
      assert(await button("Apply sample count").isDisabled());
      await press("Confirm unit mapping");
      await press("Verify 12 units");
      await press("Apply sample count");
      await wait("Count applied");
      await select.selectOption("Marketing");
      await press("Allow Newsletter");
      await press("Queue for review");
      await p.getByLabel("Sample copy").fill("New sample");
      assert.equal(await button("Approve practice publication").count(), 0);
      await press("Queue for review");
      await fits();
      if (process.env.SHOTS)
        await teams
          .locator("..")
          .screenshot({ path: join(tmpdir(), "teams-" + width + ".png") });
      await press("Approve practice publication");
      await wait("Nothing was sent.");
      await teams.press("Enter");
      await run("handoff", "handoff");
      await fits();
      await run("handoff", "handoff");
      await wait("Duplicate event");
      await run("handoff");
      await wait("different scenario");
      await press("Reject");
      await wait("Rejected");
      await run("outdated");
      await run("active");
      const inspect = p
        .locator("summary")
        .filter({ hasText: "Inspect test cases" })
        .first();
      await inspect.press("Enter");
      await wait("Held-out checks");
      await wait("Passed all checks");
      await fits();
      if (process.env.SHOTS)
        await inspect
          .locator("..")
          .screenshot({ path: join(tmpdir(), "learning-" + width + ".png") });
      await press("Adopt lesson");
      await wait("Adopted");
      await run("outdated");
      await wait("A newer policy replaced");
      assert.equal(await button("Adopt lesson").count(), 0);
      await p
        .locator("nav")
        .getByRole("button", { name: "Company memory" })
        .press("Enter");
      await wait("recent project brief");
      const [file] = await Promise.all([
        p.waitForEvent("download"),
        press("Export simulation history"),
      ]);
      assert.match(
        readFileSync(await file.path(), "utf8"),
        /recent project brief/,
      );
      await press("Roll back");
      await wait("Restored v1");
      await p.getByLabel("Company", { exact: true }).selectOption("cloud");
      await wait("Orbit Metrics");
      await wait("Original policy");
      assert.equal(await p.getByText(/recent project brief/).count(), 0);
      await fits();
      await press("Advanced");
      await press("Simulation lab");
      await run("blocked", "exhausted");
      await wait("All routes cooling down");
      assert(await button("Resume checkpoint").isDisabled());
      await fits();
      await press("Reset lab limits");
      await wait("Capacity restored");
      await press("Resume checkpoint");
      await wait("Checkpoint 2/2");
      await press("Reset lab limits");
      await wait("New simulation window");
      for (let i = 0; i < 7; i++) await run("budget-" + i);
      await wait("Workspace budget reached");
      assert(await button("Resume checkpoint").isDisabled());
      await p.reload();
      assert.equal(p.url(), url + "/workspace/cloud/lab");
      await wait("Run receipt · budget-6");
      await p.getByLabel("Company", { exact: true }).selectOption("studio");
      await wait("Run receipt · active");
      await fits();
      assert.equal(calls, 0);
      assert.deepEqual(errors, []);
      await p.close();
      console.log(width, "offline acceptance passed");
    } finally {
      server.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
