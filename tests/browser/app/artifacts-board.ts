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
    const root = mkdtempSync(join(tmpdir(), "artifacts-board-"));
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
      goal: "Build client portal",
      staff: [{ name: "Nora", specialty: "Design" }],
      limit: 0,
      remember: false,
      hiring: false,
    });
    assert("id" in team && team.id);

    const artifacts = new CompanyArtifacts(lab.db);
    const verifications = new ArtifactVerifications(lab.db);
    artifacts.recordDeliverable(team.id, {
      projectId: "proj-ui-1",
      goalId: "goal-ui-1",
      department: "Software Delivery",
      author: "Nora",
      revision: 1,
      task: "Client Intake Portal",
      summary: "Built the self-contained client intake portal.",
      output: [
        "Built the self-contained client intake portal.",
        "```file:portal/index.html",
        '<!doctype html><html lang="en"><head><title>Portal</title></head><body><main><h1>Client Intake</h1><p id="estimate">Calculating...</p><img src="logo.png" alt="Logo"></main><script type="module" src="./app.js"></script></body></html>',
        "```",
        "```file:portal/app.js",
        'export function estimate(hours) { return hours * 150; } if (typeof document !== "undefined") { const el = document.getElementById("estimate"); if (el) el.textContent = "Estimate ready: $" + estimate(4); }',
        "```",
        "```file:portal/app.test.mjs",
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        'import { estimate } from "./app.js";',
        'test("estimate", () => { assert.equal(estimate(4), 600); });',
        "```",
      ].join("\n"),
    });
    const report = verifications.verifyAndSave(
      team.id,
      "proj-ui-1",
      artifacts.forProjects(team.id, ["proj-ui-1"], Number.MAX_SAFE_INTEGER),
    );
    assert.equal(report.ok, true);

    const baseUrl = `http://127.0.0.1:${address.port}/workspace/${team.id}/work`;
    const ctx = await browser.newContext({ viewport: { width, height: 860 } });
    ctx.setDefaultTimeout(7000);
    try {
      const p = await ctx.newPage();
      await p.goto(`${baseUrl}?board=artifacts`);
      await p.getByLabel("Local password").fill(password);
      await p.getByRole("button", { name: "Unlock", exact: true }).click();

      // Verify Artifacts view renders saved files & Verified badge
      await p.getByText("portal/index.html").first().waitFor();
      await p.getByText("Verified").first().waitFor();

      // Verify "Internal apps built by your team" launcher appears for portal/index.html
      await p.getByText("Internal apps built by your team").first().waitFor();
      await p
        .locator(".artifactAppsSection")
        .getByRole("button", { name: "Open app", exact: true })
        .first()
        .click();

      // Verify live sandboxed iframe loads with strict sandbox policy
      const iframe = p.locator("iframe.artifactAppFrame");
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

      // Verify bundled HTML heading and bundled JS execution inside iframe
      const appFrame = p.frameLocator("iframe.artifactAppFrame");
      await appFrame
        .getByRole("heading", { name: "Client Intake" })
        .waitFor();
      await appFrame.getByText("Estimate ready: $600").waitFor();

      // Check zero horizontal overflow while live app preview is open
      const appOpenOverflow = await p.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2,
      );
      assert.equal(
        appOpenOverflow,
        false,
        `Live app preview horizontal overflow at ${width}px`,
      );

      // Close live app cleanly via Escape
      await p.keyboard.press("Escape");
      await iframe.waitFor({ state: "detached" });

      // Open artifact via readArtifact API
      await p.getByText("portal/app.js").first().click();
      await p.getByText("export function estimate(hours)").first().waitFor();

      // Close viewer via Escape
      await p.keyboard.press("Escape");
      await p.waitForTimeout(150);

      // Check zero horizontal overflow on Artifacts board
      const artifactsOverflow = await p.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2,
      );
      assert.equal(artifactsOverflow, false, `Artifacts horizontal overflow at ${width}px`);

      // Switch to Team board and check zero overflow
      await p.getByRole("button", { name: /Team board/i }).first().click();
      await p.waitForTimeout(250);
      assert.ok(p.url().includes("board=team"), `Expected URL to sync to board=team at ${width}px`);
      const teamOverflow = await p.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2,
      );
      assert.equal(teamOverflow, false, `Team board horizontal overflow at ${width}px`);

      console.log(
        `${width} Artifacts tab, Internal app sandbox launcher, Verified badge, readArtifact viewer, Escape close, Team board sync, zero overflow passed`,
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
