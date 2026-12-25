import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Setup } from "../../../server/workspace/setup.ts";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const width of [1360, 390]) {
    const root = mkdtempSync(join(tmpdir(), "local-crm-board-"));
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
      company: "Studio Growth",
      manager: "Astrid",
      goal: "Build pipeline and track outreach drafts in Local CRM",
      staff: [{ name: "Nora", specialty: "Research" }],
      limit: 0,
      remember: false,
      hiring: false,
    });
    assert("id" in team && team.id);

    const employees = runner.team.get(team.id).employees;
    const manager = employees.find((e) => e.role === "Manager");
    const researcher = employees.find((e) => e.role !== "Manager") ?? manager;
    assert(manager, "Expected manager in seeded team");
    assert(researcher, "Expected team member in seeded team");

    // Seed active Local CRM with 2 leads (Research + Qualified)
    lab.db.exec(
      "CREATE TABLE IF NOT EXISTS company_tools(office TEXT PRIMARY KEY,body TEXT NOT NULL)",
    );
    lab.db
      .prepare(
        "INSERT OR REPLACE INTO company_tools(office, body) VALUES(?, ?)",
      )
      .run(
        team.id,
        JSON.stringify({
          version: "crm-seed-1",
          manager: manager.id,
          staging: true,
          createdBy: manager.id,
          leads: [
            {
              domain: "harborcraft.example",
              company: "Harbor Craft Studio",
              stage: "Research",
              serviceFit: "Brand refresh & website speed audit",
              source: "Founder referral",
              next: "Review portfolio and confirm key contact",
            },
            {
              domain: "northstar.example",
              company: "Northstar Labs",
              stage: "Qualified",
              serviceFit: "Custom web app & SEO modernization",
              source: "Recurring research",
              owner: "Astrid",
              next: "Send tailored ROI demo and proposal outline",
            },
          ],
          requests: [],
        }),
      );

    // Seed 1 recurring operation + 1 staged outreach draft matching Qualified lead
    const now = Date.now();
    lab.db
      .prepare(
        `INSERT INTO recurring_operations (
          id, office, title, prompt, assignee, created_by, department,
          interval_minutes, kind, max_outreach, auto_send, status,
          next_due, last_run_at, last_project_id, last_status, last_summary,
          run_count, consecutive_failures, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "op-crm-seed-1",
        team.id,
        "Daily B2B prospect research",
        "Research high-fit studios and prepare one personalized outreach draft per qualified lead.",
        researcher.id,
        manager.id,
        "Growth",
        1440,
        "lead_outreach",
        2,
        0,
        "active",
        now + 86_400_000,
        now - 3_600_000,
        null,
        "ok",
        "Staged 1 outreach draft for Northstar Labs.",
        1,
        0,
        now - 7_200_000,
        now - 3_600_000,
      );

    lab.db
      .prepare(
        `INSERT INTO recurring_outreach_drafts (
          id, operation_id, office, project_id, company, domain,
          recipient, subject, body, rationale, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "draft-northstar-1",
        "op-crm-seed-1",
        team.id,
        null,
        "Northstar Labs",
        "northstar.example",
        "partnerships@northstar.example",
        "Quick modernization outline for Northstar Labs",
        "Hi Northstar team, we reviewed northstar.example and outlined two quick wins for your web app and SEO funnel.",
        "Strong match for web app & SEO modernization",
        "draft",
        now - 3_500_000,
      );

    const baseUrl = `http://127.0.0.1:${address.port}/workspace/${team.id}`;
    const ctx = await browser.newContext({ viewport: { width, height: 860 } });
    ctx.setDefaultTimeout(8000);
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    try {
      const p = await ctx.newPage();
      p.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      p.on("pageerror", (err) => {
        pageErrors.push(err.message);
      });

      const assertNoOverflow = async (label: string) => {
        const overflow = await p.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 2,
        );
        assert.equal(
          overflow,
          false,
          `${label} horizontal overflow at ${width}px`,
        );
      };

      await p.goto(`${baseUrl}/apps?tab=crm`);
      await p.getByLabel("Local password").fill(password);
      await p.getByRole("button", { name: "Unlock", exact: true }).click();

      // Wait for Local CRM pipeline board to render, then reset expected pre-unlock 401 boot logs
      await p.locator(".crmBoardRoot").waitFor();
      consoleErrors.length = 0;

      // 1. Verify KPI counts (2 total leads, 1 qualified, 0 proposal ready, 1 outreach draft)
      assert.equal(
        (await p.locator('[data-kpi="total"] .crmKpiValue').textContent())?.trim(),
        "2",
      );
      assert.equal(
        (
          await p.locator('[data-kpi="qualified"] .crmKpiValue').textContent()
        )?.trim(),
        "1",
      );
      assert.equal(
        (
          await p.locator('[data-kpi="proposal"] .crmKpiValue').textContent()
        )?.trim(),
        "0",
      );
      assert.equal(
        (await p.locator('[data-kpi="drafts"] .crmKpiValue').textContent())?.trim(),
        "1",
      );
      await p
        .locator('[data-kpi="drafts"] .crmKpiSub', { hasText: "1 ready" })
        .waitFor();

      // 2. Verify Contacted stage column exists and linked outreach draft badge appears on Northstar Labs card
      await p.locator('.crmStageCol[data-stage="Contacted"]').waitFor();
      const northstarCard = p.locator(
        '.crmLeadCard[data-domain="northstar.example"]',
      );
      await northstarCard.waitFor();
      const draftPill = northstarCard.getByRole("button", {
        name: /Draft ready for approval/i,
      });
      await draftPill.waitFor();
      await draftPill.click();
      await northstarCard.getByText("partnerships@northstar.example").waitFor();
      await northstarCard
        .getByRole("button", { name: /Open in Automations/i })
        .waitFor();
      await assertNoOverflow("Pipeline with expanded draft preview");

      // 2b. Verify CRM stage select has zero duplicate CSS chevron and compact height
      const selectCheck = await p
        .getByLabel("Stage for Northstar Labs")
        .evaluate((el) => {
          const cs = getComputedStyle(el);
          return {
            bgImage: cs.backgroundImage,
            height: el.getBoundingClientRect().height,
          };
        });
      assert.equal(
        selectCheck.bgImage,
        "none",
        "CRM stage select must not overlap global CSS chevron with Lucide icon",
      );
      assert.ok(
        selectCheck.height <= 34,
        `CRM stage select should stay compact (got ${selectCheck.height}px)`,
      );

      // 2c. Verify 1-click Draft proposal launches a proposal brief project for Qualified lead
      const proposalBtn = northstarCard.getByRole("button", {
        name: /Draft proposal/i,
      });
      await proposalBtn.waitFor();
      await proposalBtn.click();
      await northstarCard
        .getByRole("button", { name: /Proposal (started|in progress)/i })
        .waitFor();
      await assertNoOverflow("Pipeline after starting proposal brief");

      // 3. Inline stage switcher moves Harbor Craft Studio from Research -> Proposal ready and persists across reload
      const harborStageSelect = p.getByLabel("Stage for Harbor Craft Studio");
      await harborStageSelect.selectOption("Proposal ready");
      await p
        .locator(
          '.crmStageCol[data-stage="Proposal ready"] .crmLeadCard[data-domain="harborcraft.example"]',
        )
        .waitFor();
      assert.equal(
        (
          await p.locator('[data-kpi="proposal"] .crmKpiValue').textContent()
        )?.trim(),
        "1",
      );

      await p.reload({ waitUntil: "networkidle" });
      await p.locator(".crmBoardRoot").waitFor();
      await p
        .locator(
          '.crmStageCol[data-stage="Proposal ready"] .crmLeadCard[data-domain="harborcraft.example"]',
        )
        .waitFor();
      assert.equal(
        (
          await p.locator('[data-kpi="proposal"] .crmKpiValue').textContent()
        )?.trim(),
        "1",
      );

      // 4. + Add lead creates a 3rd lead (acmecorp.example, Acme Corp, Qualified) and persists across reload
      await p.getByRole("button", { name: /Add lead/i }).click();
      const form = p.locator("form.crmLeadForm");
      await form.waitFor();
      await assertNoOverflow("Inline Add lead form");

      await form.getByLabel("Company name").fill("Acme Corp");
      await form.getByLabel("Company domain").fill("acmecorp.example");
      await form.getByLabel("Stage").selectOption("Qualified");
      await form
        .getByLabel("Service fit")
        .fill("Pipeline automation & landing redesign");
      await form.getByLabel("Source").fill("Direct outreach");
      await form.getByLabel("Next step").fill("Schedule discovery call");
      await form.getByRole("button", { name: "Save lead", exact: true }).click();

      await p
        .locator(
          '.crmStageCol[data-stage="Qualified"] .crmLeadCard[data-domain="acmecorp.example"]',
        )
        .waitFor();
      assert.equal(
        (await p.locator('[data-kpi="total"] .crmKpiValue').textContent())?.trim(),
        "3",
      );
      assert.equal(
        (
          await p.locator('[data-kpi="qualified"] .crmKpiValue').textContent()
        )?.trim(),
        "2",
      );

      await p.reload({ waitUntil: "networkidle" });
      await p.locator(".crmBoardRoot").waitFor();
      await p
        .locator(
          '.crmStageCol[data-stage="Qualified"] .crmLeadCard[data-domain="acmecorp.example"]',
        )
        .waitFor();
      assert.equal(
        (await p.locator('[data-kpi="total"] .crmKpiValue').textContent())?.trim(),
        "3",
      );
      assert.equal(
        (
          await p.locator('[data-kpi="qualified"] .crmKpiValue').textContent()
        )?.trim(),
        "2",
      );

      // 5. Search filters the board accurately, and List view renders cleanly
      const searchInput = p.getByLabel("Search leads");
      await searchInput.fill("Acme");
      await p.locator('.crmLeadCard[data-domain="acmecorp.example"]').waitFor();
      assert.equal(
        await p.locator('.crmLeadCard[data-domain="northstar.example"]').count(),
        0,
        "Search should filter out non-matching leads",
      );
      await p.getByText("Showing 1 of 3 leads").waitFor();

      await searchInput.fill("");
      await p
        .locator('.crmLeadCard[data-domain="northstar.example"]')
        .waitFor();

      await p.getByRole("button", { name: "List", exact: true }).click();
      await p.locator(".crmListView").waitFor();
      assert.equal(
        await p.locator(".crmListRow").count(),
        3,
        "List view must render all 3 leads",
      );
      await p
        .locator('.crmListRow[data-domain="northstar.example"]')
        .getByRole("button", { name: /Draft ready for approval/i })
        .waitFor();
      await assertNoOverflow("List view");

      // 6. Verify 0 console errors & 0 page errors
      assert.deepEqual(
        consoleErrors,
        [],
        `Unexpected console errors at ${width}px: ${consoleErrors.join("; ")}`,
      );
      assert.deepEqual(
        pageErrors,
        [],
        `Unexpected page errors at ${width}px: ${pageErrors.join("; ")}`,
      );

      console.log(
        `${width} Local CRM Board KPIs, linked outreach draft, inline stage persistence, add lead persistence, search, list view, zero errors & zero overflow passed`,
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
