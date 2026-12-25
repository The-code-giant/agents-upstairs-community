import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
import type { Invoke } from "../../../server/runtime/cli.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Setup } from "../../../server/workspace/setup.ts";
import type { Office } from "../../../src/contracts.ts";

const MOCK_LEADS = [
  {
    company: "Northstar Logistics",
    domain: "northstarlogistics.example",
    stage: "Qualified",
    serviceFit: "Dispatch & Warehouse Workflow Automation",
    next: "Owner review of staged intro draft",
  },
  {
    company: "Harborview Clinics",
    domain: "harborviewclinics.example",
    stage: "Qualified",
    serviceFit: "Multi-Site Patient Intake Automation",
    next: "Owner review of staged intro draft",
  },
];

const MOCK_OUTREACH_DRAFTS = [
  {
    company: "Northstar Logistics",
    domain: "northstarlogistics.example",
    to: "ops@northstarlogistics.example",
    subject: "Cutting dispatch handoff delays at Northstar Logistics",
    body: "Hi Northstar team,\n\nWe reviewed your regional hub updates and put together a brief workflow walkthrough for automating shift handoffs.\n\nHappy to share a 2-minute demo if helpful.",
    rationale:
      "Validated 12-hub regional footprint and manual dispatch workflow; inbox needs verification.",
  },
  {
    company: "Harborview Clinics",
    domain: "harborviewclinics.example",
    to: "hello@harborviewclinics.example",
    subject: "Streamlining multi-site intake at Harborview Clinics",
    body: "Hi Harborview team,\n\nSaw your expansion across four sites and noticed referral intake still relies on manual follow-ups.\n\nWould love to send a concise workflow checklist tailored to your clinics.",
    rationale:
      "Confirmed 4-clinic footprint and high-fit referral intake workflow; inbox inferred.",
  },
];

const mockInvoke: Invoke = async (_engine, prompt) => {
  const newlineIdx = prompt.indexOf("\n");
  const instructions = newlineIdx > 0 ? prompt.slice(0, newlineIdx) : prompt;

  // Manager Planning step
  if (
    instructions.includes("Use assign to select one exact employee name") &&
    !instructions.includes("Check current.output") &&
    !instructions.includes("Do the current task")
  ) {
    return {
      status: "ok",
      tokens: 24,
      text: JSON.stringify({
        action: "assign",
        employee: "Nora",
        task: "Research 2 qualified prospects and prepare 2 personalized outreach drafts for owner approval.",
        criteria:
          "Name each domain in prose and include a fenced json block with leads and outreachDrafts.",
        reason: "Nora handles prospect research and validation.",
      }),
    };
  }

  // Manager Review step
  if (instructions.includes("Check current.output")) {
    return {
      status: "ok",
      tokens: 24,
      text: JSON.stringify({
        action: "finish",
        reason:
          "Verified 2 qualified leads and 2 personalized outreach drafts staged for owner approval.",
      }),
    };
  }

  // Specialist Research & Outreach Draft output
  return {
    status: "ok",
    tokens: 180,
    text: [
      "## Qualified Prospects — Cycle 1",
      "",
      "1. **Northstar Logistics** (`northstarlogistics.example`) — Regional logistics operator across 12 hubs with manual dispatch handoffs. Contact address `ops@northstarlogistics.example` requires verification before any external send.",
      "2. **Harborview Clinics** (`harborviewclinics.example`) — Four-site regional clinic group expanding referral intake. Contact address `hello@harborviewclinics.example` is inferred and marked unverified.",
      "",
      "Open gap: Neither inbox has been externally verified; both messages remain staged drafts only.",
      "",
      "```json",
      JSON.stringify(
        {
          leads: MOCK_LEADS,
          outreachDrafts: MOCK_OUTREACH_DRAFTS,
        },
        null,
        2,
      ),
      "```",
    ].join("\n"),
  };
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const [width, height] of [
    [1360, 900],
    [390, 844],
  ] as const) {
    const lab = new Lab(":memory:", false);
    const server = serve(
      lab,
      "fixture-owner",
      "dist",
      undefined,
      undefined,
      undefined,
      mockInvoke,
      undefined,
      false,
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    assert(address && typeof address !== "string");

    const runner = new Runner(lab, mockInvoke);
    const setup = new Setup(runner);
    const password = "testing-only-local-password";
    await setup.act("owner", { name: "Test owner", password });
    const team = await setup.act("team", {
      company: "Signal Labs",
      manager: "Astrid",
      goal: "Research qualified leads and stage personalized outreach drafts",
      staff: [{ name: "Nora", specialty: "Research" }],
      limit: 3,
      disableLimits: true,
      remember: false,
      hiring: false,
    });
    assert("id" in team && team.id);

    const ctx = await browser.newContext({
      viewport: { width, height },
      reducedMotion: "reduce",
    });
    ctx.setDefaultTimeout(12000);
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    try {
      const page = await ctx.newPage();
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      page.on("pageerror", (err) => {
        pageErrors.push(err.message);
      });

      const assertNoOverflow = async (stage: string) => {
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 1,
        );
        assert.equal(
          overflow,
          false,
          `Horizontal overflow at ${width}x${height} during ${stage}`,
        );
      };

      const url = `http://127.0.0.1:${address.port}/workspace/${team.id}/automations`;
      await page.goto(url);
      await page.getByLabel("Local password").fill(password);
      await page.getByRole("button", { name: "Unlock", exact: true }).click();

      const autoDesk = page.locator(".autoDesk");
      await autoDesk.waitFor();
      await autoDesk
        .getByRole("button", { name: "Recurring workflows", exact: true })
        .click();

      const panel = page.locator(".recOpsPanel");
      await panel.waitFor();
      consoleErrors.length = 0;
      await panel.getByText(/No recurring operations yet/i).waitFor();
      await assertNoOverflow("empty state");

      // Create a 30-min Lead Research & Outreach recurring operation
      const newBtn = panel.getByRole("button", {
        name: "+ New recurring operation",
        exact: true,
      });
      await newBtn.click();
      assert.equal(await newBtn.getAttribute("aria-expanded"), "true");

      await panel.getByLabel("Title").fill("30-min Lead Research & Outreach");
      await panel.getByLabel("Cadence").selectOption("30");
      await panel.getByLabel("Type").selectOption("lead_outreach");
      await panel.getByLabel("Max outreach drafts per run").selectOption("2");
      await panel
        .getByLabel("Instructions")
        .fill(
          "Find 2 potential clients, validate their websites and fit, save qualified leads to Local CRM, and prepare 2 personalized intro emails.",
        );
      await assertNoOverflow("create form open");

      await panel
        .getByRole("button", {
          name: "Create recurring operation",
          exact: true,
        })
        .click();

      const card = panel.locator(".recOpsCard").first();
      await card
        .getByRole("heading", {
          name: "30-min Lead Research & Outreach",
          exact: true,
        })
        .waitFor();
      await card.getByText("Every 30 min", { exact: true }).waitFor();
      await card.getByText("Active", { exact: true }).waitFor();
      await card
        .getByText("Up to 2 email drafts / run · Approval required", {
          exact: true,
        })
        .waitFor();
      await autoDesk
        .locator(".routineList .savedDuty")
        .getByText("30-min Lead Research & Outreach")
        .waitFor();
      await autoDesk
        .locator(".autoDetail")
        .getByRole("heading", { name: "Recurring workflow", exact: true })
        .waitFor();
      await assertNoOverflow("created operation card");

      // Run now and wait for staged outreach drafts to appear
      await card.getByRole("button", { name: "Run now", exact: true }).click();
      await card
        .locator(".recOpsDraftCard")
        .getByText("Ready for approval", { exact: true })
        .first()
        .waitFor({ timeout: 12000 });
      const draftCountBefore = await card.locator(".recOpsDraftCard").count();
      assert.equal(
        draftCountBefore,
        2,
        `Expected 2 staged outreach drafts at ${width}px, got ${draftCountBefore}`,
      );
      await autoDesk
        .locator('.cadenceStrip .cadencePill[data-kind="recurring"]')
        .first()
        .waitFor();
      await autoDesk
        .locator('.weekDays button[data-kind="recurring"]')
        .first()
        .waitFor();
      await assertNoOverflow("after run with staged drafts");

      // Test Pause -> Paused, Resume -> Active
      await card.getByRole("button", { name: "Pause", exact: true }).click();
      await card.getByText("Paused", { exact: true }).waitFor();
      await card.getByRole("button", { name: "Resume", exact: true }).click();
      await card.getByText("Active", { exact: true }).waitFor();

      // Dismiss one outreach draft
      await card
        .locator(".recOpsDraftCard")
        .first()
        .getByRole("button", { name: "Dismiss", exact: true })
        .click();
      await page.waitForFunction(
        (expected) =>
          document.querySelectorAll(".recOpsPanel .recOpsDraftCard").length <
          expected,
        draftCountBefore,
      );
      await assertNoOverflow("after dismissing draft");

      assert.deepEqual(
        consoleErrors,
        [],
        `Console errors at ${width}x${height}: ${consoleErrors.join("; ")}`,
      );
      assert.deepEqual(
        pageErrors,
        [],
        `Page errors at ${width}x${height}: ${pageErrors.join("; ")}`,
      );

      console.log(
        `${width}x${height} Recurring Operations create, runNow, drafts, pause/resume, dismiss, zero overflow & zero errors passed`,
      );
    } finally {
      await ctx.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
