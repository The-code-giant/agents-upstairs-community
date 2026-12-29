import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Setup } from "../../../server/workspace/setup.ts";
import { CompanyArtifacts } from "../../../server/projects/artifacts.ts";
import { ArtifactVerifications } from "../../../server/projects/artifactVerifier.ts";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const width of [1360, 390]) {
    const root = mkdtempSync(join(tmpdir(), "apps-menu-"));
    const lab = new Lab(join(root, "office.sqlite"), false);
    const server = serve(
      lab,
      "fixture-owner",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => ({ status: "error", failure: "malformed-output" }),
      undefined,
      false,
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    assert(address && typeof address !== "string");

    const runner = new Runner(lab);
    const setup = new Setup(runner);
    const password = "testing-only-local-password";
    await setup.act("owner", { name: "Test owner", password });
    const team = await setup.act("team", {
      company: "Test Agency",
      manager: "Astrid",
      goal: "Build ROI demo app and track leads in Local CRM",
      staff: [{ name: "Nora", specialty: "Design" }],
      limit: 0,
      remember: false,
      hiring: false,
    });
    assert("id" in team && team.id);

    const artifacts = new CompanyArtifacts(lab.db);
    const verifications = new ArtifactVerifications(lab.db);
    artifacts.recordDeliverable(team.id, {
      projectId: "proj-roi-1",
      goalId: "goal-roi-1",
      department: "Software Delivery",
      author: "Nora",
      revision: 1,
      task: "ROI Demo Calculator",
      summary: "Built the interactive ROI demo calculator.",
      output: [
        "Built the interactive ROI demo calculator.",
        "```file:roi-demo/index.html",
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>ROI Demo</title><link rel="stylesheet" href="./styles.css"></head><body><main><h1>ROI Demo</h1><p id="estimate">Calculating...</p></main><script type="module" src="./app.js"></script></body></html>',
        "```",
        "```file:roi-demo/styles.css",
        "body { font-family: system-ui, sans-serif; margin: 24px; background: #fffaf3; color: #2b1e14; }",
        "```",
        "```file:roi-demo/app.js",
        'export function estimate(hours) { return hours * 150; } if (typeof document !== "undefined") { const el = document.getElementById("estimate"); if (el) el.textContent = "Estimate ready: $" + estimate(4); }',
        "```",
      ].join("\n"),
    });
    const report = verifications.verifyAndSave(
      team.id,
      "proj-roi-1",
      artifacts.forProjects(team.id, ["proj-roi-1"], Number.MAX_SAFE_INTEGER),
    );
    assert.equal(report.ok, true);

    // Seed active Local CRM owned by the manager
    lab.db.exec(
      "CREATE TABLE IF NOT EXISTS company_tools(office TEXT PRIMARY KEY,body TEXT NOT NULL)",
    );
    const manager = runner.team
      .get(team.id)
      .employees.find((e) => e.role === "Manager");
    assert(manager, "Expected manager in seeded team");
    lab.db
      .prepare(
        "INSERT OR REPLACE INTO company_tools(office, body) VALUES(?, ?)",
      )
      .run(
        team.id,
        JSON.stringify({
          version: "seed-1",
          manager: manager.id,
          staging: true,
          createdBy: manager.id,
          leads: [
            {
              domain: "northstar.example",
              company: "Northstar Labs",
              stage: "Qualified",
              next: "Share ROI demo link",
            },
          ],
          requests: [],
        }),
      );

    const baseUrl = `http://127.0.0.1:${address.port}/workspace/${team.id}`;
    const ctx = await browser.newContext({ viewport: { width, height: 860 } });
    ctx.setDefaultTimeout(8000);
    try {
      const p = await ctx.newPage();
      await p.goto(`${baseUrl}/work?board=team`);
      await p.getByLabel("Local password").fill(password);
      await p.getByRole("button", { name: "Unlock", exact: true }).click();

      // Wait for workspace shell and sidebar nav to render
      await p.locator("#companyNav").waitFor();

      const openNav = async () => {
        if (width >= 1021) {
          const toggle = p.locator(".railToggle");
          if ((await toggle.getAttribute("aria-expanded")) !== "true") {
            await toggle.click();
          }
        } else {
          const toggle = p.locator(".phoneToggle");
          if ((await toggle.getAttribute("aria-expanded")) !== "true") {
            await toggle.click();
          }
        }
      };

      const assertNoOverflow = async (label: string) => {
        const overflow = await p.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 2,
        );
        assert.equal(overflow, false, `${label} horizontal overflow at ${width}px`);
      };

      // On desktop, verify collapsed slim rail hides submenu controls cleanly
      if (width >= 1021) {
        const expandBtnHidden = await p
          .locator(".navExpandBtn")
          .isVisible();
        assert.equal(
          expandBtnHidden,
          false,
          "Collapsed desktop slim rail must hide .navExpandBtn",
        );
      }

      // Open navigation drawer / wide rail
      await openNav();

      // Verify Apps item shows badge count (ROI Demo + Local CRM = 2)
      const appsGroup = p.locator("#companyNav .navGroup");
      await appsGroup.waitFor();
      await appsGroup.locator(".navCount", { hasText: "2" }).waitFor();

      // Expand Apps sub-menu from Work board without leaving page
      const expandToggle = appsGroup.getByRole("button", {
        name: "Toggle Apps submenu",
      });
      await expandToggle.click();
      assert.equal(await expandToggle.getAttribute("aria-expanded"), "true");

      const submenu = p.locator("#companyNav .navSubmenu");
      await submenu.waitFor();
      await submenu.getByRole("button", { name: /ROI Demo/i }).waitFor();
      await submenu.getByRole("button", { name: /Local CRM/i }).waitFor();
      await submenu.getByRole("button", { name: /Source files/i }).waitFor();

      // Click ROI Demo directly in sidebar sub-menu
      await submenu.getByRole("button", { name: /ROI Demo/i }).click();

      await p.waitForFunction(() =>
        location.pathname.endsWith("/apps") &&
        location.search.includes("app=roi-demo%2Findex.html"),
      );

      // Verify live sandboxed iframe loads with strict sandbox policy (no allow-same-origin)
      const iframe = p.locator("iframe.caAppFrame");
      await iframe.waitFor();
      const sandboxAttr = await iframe.getAttribute("sandbox");
      assert.equal(
        sandboxAttr,
        "allow-scripts allow-forms",
        `Unexpected sandbox attribute at ${width}px: ${sandboxAttr}`,
      );
      assert.ok(
        !sandboxAttr?.includes("allow-same-origin"),
        "Iframe sandbox must never include allow-same-origin",
      );

      const appFrame = p.frameLocator("iframe.caAppFrame");
      await appFrame.getByRole("heading", { name: "ROI Demo" }).waitFor();
      await appFrame.getByText("Estimate ready: $600").waitFor();
      await assertNoOverflow("Direct App Runner");

      // Reload deep-linked ?app=... URL directly to confirm SPA shell returns 200
      const reloadResp = await p.reload({ waitUntil: "networkidle" });
      assert.equal(reloadResp?.status(), 200, "Deep-linked /apps?app=... reload must return 200");
      await p.frameLocator("iframe.caAppFrame").getByText("Estimate ready: $600").waitFor();

      // Click All apps -> Overview grid
      await p
        .locator(".caSubnav")
        .getByRole("button", { name: /All apps/i })
        .click();
      await p
        .locator(".caGrid")
        .getByRole("heading", { name: "ROI Demo" })
        .waitFor();
      await p
        .locator(".caToolCard")
        .getByRole("heading", { name: "Local CRM" })
        .waitFor();
      await assertNoOverflow("Apps Overview");

      // Click Local CRM via sidebar sub-menu
      await openNav();
      await p
        .locator("#companyNav .navSubmenu")
        .getByRole("button", { name: /Local CRM/i })
        .click();
      await p.waitForFunction(() => location.search.includes("tab=crm"));
      await p.getByText("Northstar Labs").first().waitFor();
      await assertNoOverflow("Local CRM tab");

      // Click Source files via sidebar sub-menu
      await openNav();
      await p
        .locator("#companyNav .navSubmenu")
        .getByRole("button", { name: /Source files/i })
        .click();
      await p.waitForFunction(() => location.search.includes("tab=files"));
      await p.getByText("roi-demo/index.html").first().waitFor();
      await assertNoOverflow("Source files tab");

      // Escape dismisses the shortcut guide before the artifact viewer.
      await p.getByRole("button", { name: "Inspect artifact roi-demo/index.html" }).click();
      const closeViewer = p.getByRole("button", { name: "Close artifact viewer" });
      await closeViewer.focus();
      await p.keyboard.press("?");
      const guide = p.getByRole("dialog", { name: "Keyboard shortcuts" });
      await guide.waitFor();
      await p.keyboard.press("Escape");
      await guide.waitFor({ state: "hidden" });
      assert(await closeViewer.isVisible(), "Escape closed the underlying viewer");
      assert(await closeViewer.evaluate((button) => button === document.activeElement));
      await p.keyboard.press("Escape");
      await closeViewer.waitFor({ state: "hidden" });

      console.log(
        `${width} Apps sidebar sub-menu, Direct App Runner sandbox, Overview grid, Local CRM, Source files, zero overflow passed`,
      );
    } finally {
      await ctx.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      lab.db.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
}
