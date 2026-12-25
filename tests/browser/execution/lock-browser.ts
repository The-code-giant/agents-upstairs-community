import { chromium } from "playwright-core";
import { once } from "node:events";
import { Runner } from "../../../server/runtime/runner.ts";
import { buildPlan } from "../../../server/operations/objectives.ts";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const previous = process.env.CODEX_HOME;
const home = mkdtempSync(join(tmpdir(), "cos-lock-"));
process.env.CODEX_HOME = home;
const file = join(home, "models_cache.json");
writeFileSync(
  file,
  JSON.stringify({
    models: [
      {
        slug: "fixture-model",
        visibility: "list",
        supported_reasoning_levels: [{ effort: "high" }, { effort: "low" }],
      },
    ],
  }),
);
function cleanup() {
  if (previous === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = previous;
  unlinkSync(file);
  rmdirSync(home);
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    const attempts: string[] = [];
    let allowWork = false;
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async (_e, _p, _s, settings) => {
        if (!allowWork) throw Error("unexpected inference");
        attempts.push(settings!.effort!);
        return {
          status: "ok",
          tokens: 10,
          text:
            attempts.length === 1
              ? "When would you like to start?"
              : JSON.stringify({ action: "finish", reason: "Reviewed" }),
        };
      },
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const a = server.address();
      assert(a && typeof a === "object");
      const page = await browser.newPage({ viewport: { width, height: 940 } });
      page.setDefaultTimeout(6000);
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto("http://127.0.0.1:" + a.port + "/workspace/studio/team");
      const box = page.locator(".orgInspector");
      const open = async () => {
        await page
          .getByRole("button", { name: /^Inspect .*Maya Chen/ })
          .first()
          .click();
        await box.getByText(/^Agent settings ·/).press("Enter");
      };
      await open();
      await box.getByText("Connection label · Practice connection").waitFor();
      const lock = box.getByLabel("Lock model and effort");
      const save = box.getByRole("button", {
        name: "Save defaults for Maya Chen",
      });
      const saved = box.getByText("Saved for future runs.");
      assert.ok(await lock.isDisabled());
      await box
        .getByLabel("Model", { exact: true })
        .selectOption("fixture-model");
      await box.getByLabel("Reasoning effort").selectOption("high");
      await lock.check();
      assert.ok(
        await box
          .locator("select[name=model] option[value=default]")
          .isDisabled(),
      );
      await save.click();
      await saved.waitFor();
      await page.reload();
      await open();
      assert.ok(await lock.isChecked());
      await box
        .locator(".runPick[open]")
        .screenshot({ path: ".data/lock-" + width + ".png" });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await lock.uncheck();
      page.once("dialog", (d) => d.dismiss());
      await save.click();
      assert.ok(!(await saved.isVisible()));
      page.once("dialog", (d) => d.accept());
      await save.click();
      await saved.waitFor();
      assert.ok(!(await lock.isChecked()));
      console.log(width, "saved lock, restored and confirmed unlock");
      const alt = box.getByLabel("Alternative for short objectives");
      await alt.selectOption("fixture-model|low");
      const long = box.getByLabel("Alternative for longer objectives");
      const referenced = box.getByLabel(
        "Alternative for objectives with references",
      );
      await long.selectOption("fixture-model|low");
      assert.equal(await referenced.inputValue(), "");
      assert.ok(await lock.isDisabled());
      await save.click();
      await saved.waitFor();
      await box.getByText(/Short objectives · Last 30 days/).waitFor();
      await page.reload();
      await open();
      assert.equal(await alt.inputValue(), "fixture-model|low");
      assert.equal(await long.inputValue(), "fixture-model|low");
      assert.equal(await referenced.inputValue(), "");
      const choices = box.locator("fieldset.routeChoice");
      await choices.screenshot({ path: ".data/routes-" + width + ".png" });
      assert(await choices.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await page.goto(
        "http://127.0.0.1:" + a.port + "/workspace/studio/runner",
      );
      await page
        .getByLabel("Objective", { exact: true })
        .fill("Draft two discovery questions.");
      await page.getByRole("button", { name: "Review brief" }).click();
      await page.getByText(/Keep the primary until/).waitFor();
      await page
        .getByText("Connection label · Practice connection")
        .first()
        .waitFor();
      await page
        .getByRole("button", { name: "Try alternative for this brief" })
        .click();
      await page
        .getByText(/Approved alternative · fixture-model · low effort/)
        .waitFor();
      await page
        .getByRole("button", { name: "Use primary for this brief" })
        .click();
      await page.getByText(/You kept the primary/).waitFor();
      await page.getByText(/Codex · fixture-model · high effort/).waitFor();
      await page
        .locator("article:has(.prompt) .routeStats")
        .first()
        .screenshot({ path: ".data/choice-" + width + ".png" });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      console.log(
        width,
        "alternate saved and preview explained limited evidence",
      );
      await page
        .getByLabel("Objective", { exact: true })
        .fill("Draft an outline. ".repeat(25));
      await page.getByRole("button", { name: "Review brief" }).click();
      await page.getByText(/Longer objectives · Last 30 days/).waitFor();
      await page
        .getByRole("button", { name: "Try alternative for this brief" })
        .press("Enter");
      await page
        .getByText(/Approved alternative · fixture-model · low effort/)
        .waitFor();
      const paused = new Runner(lab, async () => {
        throw Error("unexpected");
      });
      const plan = buildPlan(paused, "studio", {
        employee: "studio-researcher",
        goal: "Evaluate the previous sales proposal.",
        recall: false,
        skills: false,
        approved: true,
      });
      paused.db
        .prepare("INSERT INTO holds VALUES('codex',?)")
        .run(Date.now() + 90000);
      const blocked = await paused.run(
        "studio",
        { employee: plan.employee, event: plan.event, chain: ["codex"] },
        false,
        plan,
      );
      assert.equal(blocked.attempts.length, 0);
      paused.db
        .prepare(
          "UPDATE work SET body=json_remove(body,'$.connectionScope') WHERE id=?",
        )
        .run(blocked.id);
      paused.db.exec("DELETE FROM holds");
      await page.reload();
      const revise = page.getByRole("button", { name: "Revise paused brief" });
      await revise.waitFor();
      await revise.press("Enter");
      await page.getByRole("button", { name: "Review brief" }).click();
      await page.getByText(/different or unverified connection/).waitFor();
      assert(
        await page
          .getByRole("button", { name: "Approve and resume" })
          .isDisabled(),
      );
      await page
        .locator("article:has(.prompt) .routeStats")
        .first()
        .screenshot({ path: ".data/stale-" + width + ".png" });
      await page
        .getByRole("button", { name: "Prepare new brief" })
        .press("Enter");
      await page.getByText(/close the paused job/).waitFor();
      assert(
        await page.getByRole("button", { name: "Run with Codex" }).isEnabled(),
      );
      assert.equal(
        await page.getByLabel("Objective", { exact: true }).inputValue(),
        plan.goal,
      );
      assert.equal(paused.list("studio").jobs[0].state, "Waiting for quota");
      await page
        .getByLabel("Objective", { exact: true })
        .fill("Reconsider the sales proposal for a new quarter.");
      await page.getByRole("button", { name: "Review brief" }).click();
      await page.getByText(/creates a separate assignment/).waitFor();
      assert(
        await page.getByRole("button", { name: "Run with Codex" }).isEnabled(),
      );
      assert.equal(paused.usage().used, 0);
      for (const effort of ["high", "low"])
        for (let i = 0; i < 5; i++) {
          const event = crypto.randomUUID();
          paused.db
            .prepare(
              "INSERT INTO objective_trials(office,event,person,model,effort,stamp,tokens,seal,accepted,category) VALUES(?,?,?,?,?,?,?,?,1,'short')",
            )
            .run(
              "studio",
              event,
              plan.employee,
              "fixture-model",
              effort,
              Date.now(),
              effort === "high" ? 200 : 100,
              event,
            );
          paused.db
            .prepare("INSERT INTO trial_scope VALUES(?,?,?,?)")
            .run("studio", event, event, paused.scope());
        }
      await page.goto("http://127.0.0.1:" + a.port + "/workspace/studio/work");
      const goal = page.getByLabel("Project goal");
      await goal.fill("Draft a question for the customer.");
      await page.getByLabel("Who starts?").selectOption(plan.employee);
      const card = page.locator(".writerSuggestion");
      const pick = card.getByRole("checkbox");
      await pick.waitFor();
      assert(!(await pick.isChecked()));
      await pick.press("Space");
      await goal.fill("a".repeat(401));
      await card.waitFor({ state: "detached" });
      await goal.fill("Draft a question for the customer.");
      assert(!(await pick.isChecked()));
      await pick.focus();
      await card.screenshot({ path: ".data/writer-" + width + ".png" });
      assert(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await pick.press("Space");
      const start = page.getByRole("button", {
        name: "Start project",
        exact: true,
      });
      page.once("dialog", (d) => d.dismiss());
      await start.click();
      assert.equal(attempts.length, 0);
      allowWork = true;
      page.once("dialog", (d) => d.accept());
      await start.click();
      await page.waitForFunction(() =>
        document.body.innerText.includes("When would you like to start?"),
      );
      await page.reload();
      await page
        .getByText(/When would you like to start/)
        .first()
        .waitFor();
      assert.equal(attempts[0], "low");
      assert.equal(attempts.length, 2);
      console.log(
        width,
        "suggestion approval, cancel, first draft and review",
        attempts,
      );
      await page.close();
    } finally {
      server.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
  cleanup();
}
