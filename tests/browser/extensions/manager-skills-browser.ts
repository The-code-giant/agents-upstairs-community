import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { Registry, catalog } from "../../../server/extensions/extensions";
import { Staff } from "../../../server/team/staff";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    const prompts: string[] = [];
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async (_, p) => {
        prompts.push(p);
        return {
          status: "ok",
          tokens: 12,
          text:
            prompts.length === 1
              ? JSON.stringify({
                  action: "assign",
                  task: "Assess intake",
                  employee: "Bea",
                  criteria: "Include sources",
                  reason: "Familiar with intake",
                })
              : prompts.length === 2
                ? "Intake report ready"
                : JSON.stringify({
                    action: "finish",
                    reason: "Ready for internal review",
                  }),
        };
      },
    );
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const addr = server.address();
      assert(addr && typeof addr !== "string");
      const url =
        "http://127.0.0.1:" + addr.port + "/workspace/studio/extensions";
      const reg = new Registry(lab.db, new Staff(lab.db));
      const errors: string[] = [];
      const staff = new Staff(lab.db);
      const hire = (name: string) =>
        staff
          .apply("studio", {
            kind: "ownerHire",
            name,
            role: "Researcher",
            specialty: "Designer",
          })
          .employees.at(-1)!.id;
      const employee = hire("Bea");
      const page = await browser.newPage({ viewport: { width, height: 920 } });
      page.setDefaultTimeout(5000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(url);
      await page.getByRole("button",{name:"Review permissions",exact:true}).click();
      const pane = page.locator(".managerPermission");
      await pane.locator("summary").press("Enter");
      const approve = async () => {
        await pane
          .getByLabel("Specialist for future access")
          .selectOption(employee);
        await pane.getByText("Approve once for Bea").click();
        await pane.getByText("Withdraw approval").waitFor();
      };
      await approve();
      await pane.getByText("Withdraw approval").click();
      await pane.getByText("Approval withdrawn.").waitFor();
      await approve();
      await pane.screenshot({ path: ".data/policy-" + width + ".png" });
      assert.equal(prompts.length, 0);
      assert.equal(reg.checklists("studio").length, 0);
      await page.goto(url.replace("extensions", "work"));
      const goal = page.getByLabel("Project goal");
      await goal.fill("Plan a picnic");
      await page.locator(".briefOptions > summary").click();
      const pick = page.getByLabel("Manager installation");
      await pick.selectOption({ index: 1 });
      const start = page.getByRole("button", {
        name: "Start project",
        exact: true,
      });
      assert(await start.isDisabled());
      await goal.fill("Check the intake");
      await page.getByText(/Matched intake in your goal/).waitFor();
      await pick
        .locator("../..")
        .screenshot({ path: ".data/policy-work-" + width + ".png" });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await start.click();
      await page
        .getByText(/Ready for internal review/)
        .first()
        .waitFor({ timeout: 15000 });
      await page.reload();
      await page
        .getByText(/Access remains until revoked/)
        .first()
        .waitFor();
      assert.equal(prompts.length, 3);
      assert(!prompts[0].includes(catalog[0].skill));
      assert(prompts[1].includes(catalog[0].skill));
      assert(!prompts[2].includes(catalog[0].skill));
      assert.equal(reg.checklists("studio")[0].employee, employee);
      assert.deepEqual(errors, []);
      await page.close();
      console.log(
        width,
        "approve, withdraw, mismatch, manager assignment, delivery and reload passed",
      );
    } finally {
      server.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
