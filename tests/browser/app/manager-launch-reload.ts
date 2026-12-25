import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
import type { Invoke } from "../../../server/runtime/cli.ts";
import { LAUNCH_RECOVERY_KEY } from "../../../src/app/managerLaunchRecovery.ts";

const OWNER_KEY = "test-owner-key";
const OWNER_PASSWORD = "local-owner-password-1234";
const COMPANY = "Northwind Goods";
const MANAGER = "Maya Chen";
const GOAL = "Create an internal Q3 retail launch readiness checklist.";
const BRIEF =
  "Neighborhood home-goods store preparing a second retail location with tight inventory controls.";
const limitsOffLabel = /Turn off this office’s daily attempt cap/;
const managerContinuationLabel = /Allow up to 9 calls per assignment|Let the (?:manager|CEO) choose how many calls/;

// Use a synthetic catalog; never consult the installed office's model cache.
const originalCodexHome = process.env.CODEX_HOME;
const fixtureCodexHome = mkdtempSync(join(tmpdir(), "manager-launch-catalog-"));
writeFileSync(join(fixtureCodexHome, "models_cache.json"), JSON.stringify({
  models: ["gpt-6.1-terra", "gpt-6-luna"].map((slug) => ({
    slug, visibility: "list", supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }],
  })),
}));
process.env.CODEX_HOME = fixtureCodexHome;
process.on("exit", () => {
  if (originalCodexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = originalCodexHome;
  rmSync(fixtureCodexHome, { recursive: true, force: true });
});

async function waitForDb(predicate: () => boolean, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert(predicate(), "Timed out waiting for expected database state");
}

for (const width of [1360, 390]) {
  let suggestCalls = 0;
  let releasePending!: () => void;
  const pendingGate = new Promise<void>((resolve) => {
    releasePending = resolve;
  });

  const execute: Invoke = async (_engine, prompt) => {
    if (prompt.includes("Design a team.")) {
      suggestCalls++;
      if (suggestCalls === 1) {
        await pendingGate;
        // Return empty team to force recoverable partial-office failure at stage "created".
        return { status: "ok", tokens: 60, text: "[]" };
      }
      return {
        status: "ok",
        tokens: 110,
        text: JSON.stringify([
          {
            name: "Nadia Brooks",
            specialty: "Market operations",
            department: "Operations",
            lead: MANAGER,
          },
          {
            name: "Sam Patel",
            specialty: "Writing",
            department: "Operations",
            lead: MANAGER,
          },
        ]),
      };
    }
    if (prompt.includes("Use assign to select one exact employee name")) {
      return {
        status: "ok",
        tokens: 90,
        text: JSON.stringify({
          action: "assign",
          employee: "Nadia Brooks",
          task: "Draft the Q3 store launch readiness checklist.",
          criteria: "Include concrete launch steps, assumptions, and gaps.",
          reason: "Nadia Brooks owns operational planning.",
        }),
      };
    }
    if (prompt.includes("Do the current task.")) {
      return {
        status: "ok",
        tokens: 100,
        text: "Internal Q3 store launch readiness checklist draft.",
      };
    }
    return {
      status: "ok",
      tokens: 70,
      text: JSON.stringify({
        action: "finish",
        reason: "Checklist draft satisfies the brief.",
      }),
    };
  };

  const lab = new Lab(":memory:", false);
  const server = serve(
    lab,
    OWNER_KEY,
    "dist",
    undefined,
    undefined,
    undefined,
    execute,
  );
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const url = "http://127.0.0.1:" + addr.port;
  const browser = await chromium.launch({ channel: "chrome", headless: true });

  try {
    const page = await browser.newPage({
      viewport: { width, height: 850 },
    });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (!r.url().startsWith(url + "/")) errors.push(r.url());
    });
    page.setDefaultTimeout(5000);

    const click = (name: string) =>
      page.getByRole("button", { name, exact: true }).click();
    const fill = (name: string, value: string) =>
      page.getByLabel(name, { exact: true }).fill(value);

    // 1. Unlock and step through setup to Step 8.
    await page.goto(url);
    await page.getByRole("heading", { name: "Welcome to Agents Upstairs" }).waitFor();
    await fill("Owner key", OWNER_KEY);
    await click("Unlock");
    await click("Set up on this device");
    await click("Continue");
    await fill("Your name", "Jordan Lee");
    await fill("Local password", OWNER_PASSWORD);
    await fill("Confirm password", OWNER_PASSWORD);
    await click("Create local profile");
    await click("Continue locally");
    await click("Set up later");
    await click("Continue");
    await fill("Organization name", COMPANY);
    await click("Continue with a team");
    await click("Continue with CEO");

    // 2. Fill confirmed CEO-led setup fields (brief, goal, model/effort, limits off, consent).
    assert(
      await page
        .getByLabel(new RegExp("Let " + MANAGER + " build your company and start now"))
        .isChecked(),
    );
    await fill("Describe your business and services for " + MANAGER, BRIEF);
    await fill("What should " + MANAGER + " help you accomplish?", GOAL);
    await page.getByText(/Up to 13 seats/).waitFor();
    await page
      .locator(".setupAdvanced > summary")
      .filter({ hasText: "Customize departments, models & run rules" })
      .click();
    const departments = page.getByLabel(/Build departments with department managers and specialists/);
    assert.equal(await departments.isChecked(), true);
    await departments.focus();
    await page.keyboard.press("Space");
    assert.equal(await departments.isChecked(), false);
    await page.getByText(/Up to 4 seats/).waitFor();
    await page.keyboard.press("Space");
    assert(await departments.isChecked());
    await page.getByText(/Up to 13 seats/).waitFor();
    const managerField = page.getByRole("group", { name: "CEO model and effort" });
    const specialistField = page.getByRole("group", { name: "Specialist model and effort" });
    const settingsBox = managerField.locator(".hireSettings");
    const specialistBox = specialistField.locator(".hireSettings");
    await settingsBox.locator("summary").click();
    assert.equal(await settingsBox.getByLabel("Model", { exact: true }).inputValue(), "gpt-6.1-terra");
    assert.equal(await settingsBox.getByLabel("Reasoning effort").inputValue(), "low");
    await specialistBox.locator("summary").click();
    assert.equal(await specialistBox.getByLabel("Model", { exact: true }).inputValue(), "gpt-6-luna");
    assert.equal(await specialistBox.getByLabel("Reasoning effort").inputValue(), "low");
    await specialistBox.locator("summary").click();
    await settingsBox.getByLabel("Reasoning effort").selectOption("medium");
    await settingsBox.locator("summary").click();
    const expectedSettingsSummary = await settingsBox
      .locator("summary")
      .innerText();
    assert(
      expectedSettingsSummary.includes("medium"),
      "Expected medium effort in settings summary before launch: " +
        expectedSettingsSummary,
    );
    assert(await page.getByLabel(limitsOffLabel).isChecked(), "Fresh setup should default to limits off");
    assert(await page.getByLabel(managerContinuationLabel).isChecked(), "Fresh setup should default to manager continuation");
    await page.getByLabel(new RegExp("I approve creating " + COMPANY)).check();

    // 3. Submit launch while first suggest call is held in-flight.
    await click("Approve, hire team & start work");
    await waitForDb(
      () =>
        Number(
          lab.db.prepare("SELECT count(*) n FROM manager_launches").get()?.n ??
            0,
        ) === 1,
    );

    // Verify sessionStorage stores confirmed fields with NO secrets or consent.
    const storedRaw = await page.evaluate(
      (key) => sessionStorage.getItem(key),
      LAUNCH_RECOVERY_KEY,
    );
    assert(storedRaw, "Expected recovery record in sessionStorage");
    const stored = JSON.parse(storedRaw) as Record<string, unknown>;
    assert.equal(stored.company, COMPANY);
    assert.equal(stored.manager, MANAGER);
    assert.equal(stored.goal, GOAL);
    assert.equal(stored.brief, BRIEF);
    assert.equal(stored.disableLimits, true);
    assert.equal(stored.managerContinuation, true);
    assert.equal(
      (stored.managerSettings as Record<string, unknown>)?.effort,
      "medium",
    );
    assert.equal((stored.managerSettings as Record<string, unknown>)?.model, "gpt-6.1-terra");
    assert.equal((stored.specialistSettings as Record<string, unknown>)?.model, "gpt-6-luna");
    assert.equal((stored.specialistSettings as Record<string, unknown>)?.effort, "low");
    for (const forbidden of [
      "password",
      "confirm",
      "key",
      "owner",
      "ownerKey",
      "token",
      "authorization",
      "session",
      "consent",
      "launchConsent",
    ]) {
      assert.equal(
        Object.hasOwn(stored, forbidden),
        false,
        "Forbidden key persisted: " + forbidden,
      );
    }

    // 4. Reload mid-flight while pending: must restore Step 8 pending UI (not Portfolio).
    await page.reload();
    await page.getByText("Launch in progress on this host").waitFor();
    assert.equal(new URL(page.url()).pathname, "/");
    assert.equal(
      await page
        .getByLabel("What should " + MANAGER + " help you accomplish?")
        .inputValue(),
      GOAL,
    );
    assert.equal(
      await page
        .getByLabel("Describe your business and services for " + MANAGER)
        .inputValue(),
      BRIEF,
    );
    await page
      .locator(".setupAdvanced > summary")
      .filter({ hasText: "Customize departments, models & run rules" })
      .click();
    assert.equal(
      await page
        .getByLabel(limitsOffLabel)
        .isChecked(),
      true,
    );
    assert(await page.getByLabel(managerContinuationLabel).isChecked());
    assert.equal(
      await page
        .getByLabel(new RegExp("I approve creating " + COMPANY))
        .isChecked(),
      false,
    );
    assert.equal(suggestCalls, 1);

    // 5. Release in-flight suggest to fail -> bounded poll / Check status transitions to partial recovery.
    releasePending();
    await page
      .getByText("Manager-only office created — no specialists hired yet")
      .waitFor();
    await page.getByText(/Consent was reset after reload/).waitFor();
    assert.equal(
      await page
        .getByLabel(new RegExp("I approve creating " + COMPANY))
        .isChecked(),
      false,
    );

    // 6. Reload again on partial failure -> still restores Step 8 with reset consent and NO auto-retry.
    await page.reload();
    await page
      .getByText("Manager-only office created — no specialists hired yet")
      .waitFor();
    assert.equal(new URL(page.url()).pathname, "/");
    assert.equal(suggestCalls, 1);
    assert.equal(
      await page
        .getByLabel("Describe your business and services for " + MANAGER)
        .inputValue(),
      BRIEF,
    );
    await page
      .locator(".setupAdvanced > summary")
      .filter({ hasText: "Customize departments, models & run rules" })
      .click();
    assert(await page.getByLabel(managerContinuationLabel).isChecked());
    assert(await departments.isChecked());
    assert(await departments.isDisabled());
    const restoredSettingsSummary = await settingsBox
      .locator("summary")
      .innerText();
    assert.equal(restoredSettingsSummary, expectedSettingsSummary);
    assert((await specialistField.locator("summary").innerText()).includes("gpt-6-luna"));
    assert((await specialistField.locator("summary").innerText()).includes("low"));
    assert(
      restoredSettingsSummary.includes("medium"),
      "Expected medium effort in restored settings summary: " +
        restoredSettingsSummary,
    );
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "Horizontal overflow on width " + width,
    );

    // 7. Lock check: no exposure before unlock, then unlock restores authenticated recovery.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          sessionStorage.removeItem("owner");
          const req = indexedDB.deleteDatabase("agents-upstairs-browser");
          req.onsuccess = req.onerror = req.onblocked = () => resolve();
        }),
    );
    await page.reload();
    await page.getByRole("heading", { name: "Welcome back" }).waitFor();
    const lockedBody = await page.locator("body").innerText();
    assert.equal(lockedBody.includes(COMPANY), false);
    assert.equal(lockedBody.includes(BRIEF), false);
    assert.equal(lockedBody.includes("Manager-only office created"), false);
    await fill("Local password", OWNER_PASSWORD);
    await click("Unlock");
    await page
      .getByText("Manager-only office created — no specialists hired yet")
      .waitFor();

    // 8. Submitting without re-confirming consent fails closed with zero server retry.
    await click("Retry team design & start");
    await page
      .getByRole("alert")
      .filter({ hasText: "Confirm the one-time hiring and project launch consent" })
      .waitFor();
    assert.equal(suggestCalls, 1);

    // 9. Re-confirm consent and retry same office -> succeeds, navigates to Work, clears storage, 1 company total.
    await page.getByLabel(new RegExp("I approve creating " + COMPANY)).check();
    await click("Retry team design & start");
    await page.waitForURL(/\/workspace\/org[a-f0-9]{24}\/work$/);
    await page.getByText(COMPANY, { exact: true }).first().waitFor();
    assert.equal(suggestCalls, 2);
    assert.equal(lab.db.prepare("SELECT json_extract(body, '$.managerRuns') AS enabled FROM ongoing_goals").get()?.enabled,1);
    assert.equal(
      lab.db.prepare("SELECT json_extract(body, '$.runCap') AS cap FROM ongoing_goals").get()?.cap,
      9,
    );
    assert.equal(
      lab.db.prepare("SELECT count(*) n FROM companies").get()?.n,
      1,
    );
    assert.equal(
      await page.evaluate(
        (key) => sessionStorage.getItem(key),
        LAUNCH_RECOVERY_KEY,
      ),
      null,
    );

    assert.deepEqual(errors, []);
    console.log(width, "pending + partial reload recovery passed");
  } finally {
    await browser.close();
    await server.drain();
    lab.db.close();
  }
}

// Scenario B: Completed launch after refresh goes straight to Work; wrong-office isolation; dismiss & stale handling.
{
  let releaseFast!: () => void;
  const fastGate = new Promise<void>((resolve) => {
    releaseFast = resolve;
  });
  let mode: "succeed" | "fail" = "succeed";

  const execute: Invoke = async (_engine, prompt) => {
    if (prompt.includes("Design a team.")) {
      await fastGate;
      if (mode === "fail") return { status: "ok", tokens: 40, text: "[]" };
      return {
        status: "ok",
        tokens: 90,
        text: JSON.stringify([
          {
            name: "Nadia Brooks",
            specialty: "Operations",
            department: "Ops",
            lead: MANAGER,
          },
        ]),
      };
    }
    if (prompt.includes("Use assign to select one exact employee name")) {
      return {
        status: "ok",
        tokens: 80,
        text: JSON.stringify({
          action: "assign",
          employee: "Nadia Brooks",
          task: "Draft the internal launch plan.",
          criteria: "Include concrete steps and explicit gaps.",
          reason: "Nadia Brooks is listed in employees.",
        }),
      };
    }
    if (prompt.includes("Do the current task.")) {
      return { status: "ok", tokens: 90, text: "Internal launch plan draft." };
    }
    return {
      status: "ok",
      tokens: 60,
      text: JSON.stringify({ action: "finish", reason: "Draft ready." }),
    };
  };

  const lab = new Lab(":memory:", false);
  const server = serve(
    lab,
    OWNER_KEY,
    "dist",
    undefined,
    undefined,
    undefined,
    execute,
  );
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const url = "http://127.0.0.1:" + addr.port;
  const browser = await chromium.launch({ channel: "chrome", headless: true });

  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 850 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(5000);

    // Seed owner via API so we test completed-after-refresh directly.
    const apiPost = (path: string, body: unknown) =>
      fetch(url + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: url,
          authorization: "Bearer " + OWNER_KEY,
        },
        body: JSON.stringify(body),
      });

    assert.equal(
      (
        await apiPost("/api/setup", {
          kind: "owner",
          data: { name: "Jordan Lee", password: OWNER_PASSWORD },
        })
      ).status,
      200,
    );

    const requestId = randomUUID();
    const launchPromise = apiPost("/api/setup", {
      kind: "managerLaunch",
      data: {
        id: requestId,
        company: "Cedar Works",
        manager: MANAGER,
        brief: BRIEF,
        goal: GOAL,
        disableLimits: true,
        consent: true,
      },
    });
    releaseFast();
    const launched = (await (await launchPromise).json()) as {
      ok: true;
      id: string;
    };
    assert.equal(launched.ok, true);

    // Inject matching sessionStorage recovery record for the completed launch, then load "/".
    await page.addInitScript(
      ({ key, ownerKey, draft }) => {
        sessionStorage.setItem("owner", ownerKey);
        if (!sessionStorage.getItem("__seeded")) {
          sessionStorage.setItem("__seeded", "1");
          sessionStorage.setItem(key, JSON.stringify(draft));
        }
      },
      {
        key: LAUNCH_RECOVERY_KEY,
        ownerKey: OWNER_KEY,
        draft: {
          version: 1,
          origin: url,
          requestId,
          office: null,
          company: "Cedar Works",
          manager: MANAGER,
          goal: GOAL,
          brief: BRIEF,
          remember: false,
          managerSettings: { model: "default", effort: "low", priority: "normal" },
          limit: 3,
          disableLimits: true,
          savedAt: Date.now(),
        },
      },
    );

    await page.goto(url);
    await page.waitForURL(new RegExp("/workspace/" + launched.id + "/work$"));
    assert.equal(
      await page.evaluate(
        (key) => sessionStorage.getItem(key),
        LAUNCH_RECOVERY_KEY,
      ),
      null,
    );

    // Wrong-office isolation + Dismiss + Stale/invalid safety:
    // Create a second partial office in DB with distinct goal/brief and verify explicit navigation to Cedar Works does not expose it.
    const PARTIAL_COMPANY = "Birch Partial";
    const PARTIAL_GOAL = "Audit Q4 warehouse replenishment bottlenecks.";
    const PARTIAL_BRIEF =
      "Regional hardware distributor consolidating two fulfillment hubs.";
    mode = "fail";
    const partialReqId = randomUUID();
    const partialRes = (await (
      await apiPost("/api/setup", {
        kind: "managerLaunch",
        data: {
          id: partialReqId,
          company: PARTIAL_COMPANY,
          manager: MANAGER,
          brief: PARTIAL_BRIEF,
          goal: PARTIAL_GOAL,
          disableLimits: false,
          consent: true,
        },
      })
    ).json()) as { ok: false; id: string };
    assert.equal(partialRes.ok, false);

    await page.evaluate(
      ({ key, draft }) => sessionStorage.setItem(key, JSON.stringify(draft)),
      {
        key: LAUNCH_RECOVERY_KEY,
        draft: {
          version: 1,
          origin: url,
          requestId: partialReqId,
          office: partialRes.id,
          company: PARTIAL_COMPANY,
          manager: MANAGER,
          goal: PARTIAL_GOAL,
          brief: PARTIAL_BRIEF,
          remember: false,
          managerSettings: { model: "default", effort: "low", priority: "normal" },
          limit: 3,
          disableLimits: false,
          savedAt: Date.now(),
        },
      },
    );

    // Visiting Cedar Works explicitly must keep Cedar Works selected and NOT expose Birch Partial recovery.
    await page.goto(url + "/workspace/" + launched.id + "/office");
    await page.getByText("Cedar Works", { exact: true }).first().waitFor();
    await page.locator('select[aria-label="Company"]').waitFor();
    assert.equal(
      (
        await page
          .locator('select[aria-label="Company"] option:checked')
          .textContent()
      )?.trim(),
      "Cedar Works",
    );
    assert.equal(
      await page
        .getByText("Manager-only office created — no specialists hired yet")
        .count(),
      0,
    );
    assert.equal(
      await page.getByText("Launch in progress on this host").count(),
      0,
    );
    assert.equal(
      await page.getByText(/Consent was reset after reload/).count(),
      0,
    );
    assert.equal(
      await page
        .getByLabel("What should " + MANAGER + " help you accomplish?")
        .count(),
      0,
    );
    assert.equal(
      await page
        .getByLabel("Describe your business and services for " + MANAGER)
        .count(),
      0,
    );
    assert.equal(
      await page.getByLabel(/I approve creating /).count(),
      0,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "Retry team design & start", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await page
        .getByRole("button", {
          name: "Approve, hire team & start work",
          exact: true,
        })
        .count(),
      0,
    );
    const otherOfficeText = await page.locator("body").innerText();
    assert.equal(otherOfficeText.includes(PARTIAL_BRIEF), false);
    assert.equal(otherOfficeText.includes(PARTIAL_GOAL), false);
    const otherOfficeInputValues = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
          "input, textarea",
        ),
        (el) => el.value,
      ),
    );
    assert.equal(
      otherOfficeInputValues.some(
        (v) => v.includes(PARTIAL_BRIEF) || v.includes(PARTIAL_GOAL),
      ),
      false,
    );

    // Visiting root "/" restores Birch Partial Step 8; clicking Dismiss clears recovery permanently.
    await page.goto(url + "/");
    await page
      .getByText("Manager-only office created — no specialists hired yet")
      .waitFor();
    await page
      .locator(".setupAdvanced > summary")
      .filter({ hasText: "Customize departments, models & run rules" })
      .click();
    // This older draft explicitly disabled the cap override and omitted continuation.
    assert.equal(await page.getByLabel(limitsOffLabel).isChecked(), false);
    assert.equal(await page.getByLabel(managerContinuationLabel).count(), 0);
    await page.getByLabel(/Continue automatically for up to 3/).check();
    assert.equal(await page.getByLabel(managerContinuationLabel).isChecked(), false);
    assert.equal(
      await page
        .getByLabel("What should " + MANAGER + " help you accomplish?")
        .inputValue(),
      PARTIAL_GOAL,
    );
    assert.equal(
      await page
        .getByLabel("Describe your business and services for " + MANAGER)
        .inputValue(),
      PARTIAL_BRIEF,
    );
    await page.getByRole("button", { name: "Dismiss", exact: true }).click();
    await page.waitForURL(/\/workspace\/org[a-f0-9]{24}\/portfolio$/);
    assert.equal(
      await page.evaluate(
        (key) => sessionStorage.getItem(key),
        LAUNCH_RECOVERY_KEY,
      ),
      null,
    );

    // Stale/unknown and corrupt/wrong-origin storage entries are safely ignored and cleared.
    await page.evaluate(
      ({ key, unknownId }) => {
        sessionStorage.setItem(
          key,
          JSON.stringify({
            version: 1,
            origin: location.origin,
            requestId: unknownId,
            office: null,
            company: "Ghost Co",
            manager: "Maya Chen",
            goal: "Create an internal Q3 launch readiness plan.",
            brief: "Unknown launch record that does not exist on the server.",
            remember: false,
            limit: 3,
            disableLimits: false,
            savedAt: Date.now(),
          }),
        );
      },
      { key: LAUNCH_RECOVERY_KEY, unknownId: randomUUID() },
    );
    await page.goto(url + "/");
    await page.waitForURL(/\/workspace\/org[a-f0-9]{24}\/portfolio$/);
    assert.equal(
      await page.evaluate(
        (key) => sessionStorage.getItem(key),
        LAUNCH_RECOVERY_KEY,
      ),
      null,
    );

    assert.deepEqual(errors, []);
    console.log("completed-after-refresh, wrong-office isolation, dismiss, and stale handling passed");
  } finally {
    await browser.close();
    await server.drain();
    lab.db.close();
  }
}
