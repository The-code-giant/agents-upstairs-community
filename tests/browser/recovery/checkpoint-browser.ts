import { chromium } from "playwright-core";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { Runner } from "../../../server/runtime/runner";
import { buildPlan } from "../../../server/operations/objectives";
import { objectivePreview } from "../../../server/operations/objectiveRoutes";
import { auditWork } from "../shared/workAccess";
const browser = await chromium.launch({ channel: "chrome" });
const errors: string[] = [];
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:", true);
    let calls = 0;
    const invoke = async () =>
      ++calls === 1
        ? { status: "quota" as const, tokens: 5 }
        : {
            status: "ok" as const,
            tokens: 12,
            text: JSON.stringify({
              deliverable: "Start with a walkthrough of intake.",
              nextStep: "Map each exception.",
              uncertainty: "Volume unknown.",
              lesson: "Look for repeated approvals.",
            }),
          };
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      invoke,
    );
    const r = new Runner(lab, invoke);
    const employee = "studio-researcher",
      goal = "Prepare an outline for the next product review.";
    const plan = buildPlan(r, "studio", {
      goal,
      employee,
      recall: false,
      skills: false,
      approved: true,
    });
    const original = await r.run(
      "studio",
      { employee, event: plan.event, chain: ["codex"] },
      false,
      plan,
      false,
      undefined,
      undefined,
      objectivePreview(r, "studio", plan).digest,
    );
    assert.equal(original.state, "Waiting for quota");
    lab.db.exec("DELETE FROM holds");
    r.settings.set("studio", employee, { priority: "high" });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr === "object");
    const base = "http://127.0.0.1:" + addr.port + "/workspace/studio/";
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      page.setDefaultTimeout(5200);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript({
        content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
      });
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(base + "usage");
      const btn = (name: string) =>
        page.getByRole("button", { name, exact: true });
      for (const [name, selector] of [
        ["Providers", ".providerPanel"],
        ["Workers", ".workerActivity"],
        ["Limits and history", "#dailyLimits"],
      ]) {
        await btn(name).press("Enter");
        await page.locator(selector + ":focus").waitFor();
        await page.reload();
        await page.locator(selector + ":focus").waitFor();
        await page.goBack();
      }
      await page.locator(".usageTask summary").first().press("Enter");
      await page.getByText(/Profile changed since assignment/).waitFor();
      await page.getByText("Matches original profile").waitFor();
      await page.getByText(/Host · Practice only/).waitFor();
      await auditWork(page, width, "profile changes", errors);
      await page.getByRole("button", { name: /Review receipt/ }).press("Enter");
      await btn("Restore paused brief").click();
      assert.equal(
        await page.getByLabel("Objective", { exact: true }).inputValue(),
        goal,
      );
      await btn("Review brief").click();
      await page.getByText(/Original request .* normal priority/).waitFor();
      await page.getByText(/Profile now .* high priority/).waitFor();
      await page
        .locator(".resumeNote")
        .screenshot({ path: ".data/resume-note-" + width + ".png" });
      page.once("dialog", (d) => d.dismiss());
      await btn("Approve and resume").click();
      assert.equal(calls, 1);
      page.once("dialog", (d) => d.accept());
      await btn("Approve and resume").click();
      await page
        .getByText("Awaiting review · " + original.event, { exact: true })
        .waitFor();
      assert.equal(calls, 2);
      const jobs = r.list("studio").jobs;
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0].id, original.id);
      assert.equal(jobs[0].attempts.length, 2);
      assert.equal(jobs[0].settings?.priority, "normal");
      assert.equal(jobs[0].assignedDefaults?.priority, "normal");
      console.log(width, errors.length);
    } finally {
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
