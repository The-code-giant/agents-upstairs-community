import { sampleDraft } from "../../../server/team/companyDraft";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        calls++;
        throw Error();
      },
    );
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const a = server.address();
      if (!a || typeof a === "string") throw Error();
      const p = await browser.newPage({ viewport: { width, height: 900 } });
      p.setDefaultTimeout(5000);
      await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
      await p.goto(
        "http://127.0.0.1:" + a.port + "/workspace/studio/portfolio",
      );
      const box = p.locator(".draftImport");
      const button = (name: string) =>
        box.getByRole("button", { name, exact: true });
      await p.getByRole("button",{name:"Start from a company template"}).click();
      await button("Preview team").click();

      await button("Create paused company").click();
      const manage = (v: string) =>
        p.getByRole("button", { name: "Manage template · " + v });
      await manage("1.0.0").click();
      lab.db
        .prepare("UPDATE profiles SET objective=? WHERE name=?")
        .run("Protect our own goal", sampleDraft.name);
      const dialog = p.getByRole("dialog", { name: "Manage template" });
      const next = structuredClone(sampleDraft);
      next.objective = "New imported objective";
      next.roles[1].name = "Cleo";
      next.roles[3].reportsTo = "designer";
      next.roles[3].department = "Creative";
      next.version = "1.2.0";
      await dialog.locator("input").setInputFiles({
        name: "update.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(next)),
      });
      const apply = dialog.getByRole("button", {
        name: "Apply reviewed changes",
      });
      await apply.waitFor();
      assert(await apply.isDisabled());
      await dialog.getByLabel("Company goal").selectOption("keep");
      const lead = dialog.getByLabel("Sam · Reports to");
      assert(await apply.isDisabled());
      assert.equal(await lead.inputValue(), "");
      await lead.selectOption("use");
      const department = dialog.getByLabel("Sam · Department");
      assert(await apply.isDisabled());
      assert.equal(await department.inputValue(), "");
      await department.focus();
      await department.press("u");
      assert.equal(await department.inputValue(), "use");
      await department.scrollIntoViewIfNeeded();
      await department
        .locator("xpath=../..")
        .screenshot({ path: ".data/template-dept-" + width + ".png" });
      assert(await apply.isEnabled());
      await lead.scrollIntoViewIfNeeded();
      await p.screenshot({ path: ".data/template-lead-" + width + ".png" });
      assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await dialog.screenshot({
        path: ".data/template-review-" + width + ".png",
      });
      await apply.press("Enter");
      const currentLead = () =>
        lab.db
          .prepare("SELECT lead FROM reporting WHERE id LIKE '%-researcher2'")
          .get()?.lead;
      await manage("1.2.0").click();
      const membership = () =>
        lab.db
          .prepare(
            "SELECT department FROM reporting WHERE id LIKE '%-researcher2'",
          )
          .get()?.department;
      assert.equal(membership(), "Creative");
      assert.match(String(currentLead()), /-researcher1$/);
      await dialog.getByText("Review rollback").click();
      await dialog.getByLabel("Company goal").selectOption("keep");
      assert(await apply.isDisabled());
      await lead.selectOption("use");
      assert(await apply.isDisabled());
      await department.selectOption("use");
      await apply.click();
      await manage("1.0.0").click();
      assert.equal(membership(), "Insights");
      assert.match(String(currentLead()), /-researcher$/);
      await dialog.getByText("Review detachment").click();
      await dialog.getByText("Detach and keep history").click();
      await dialog.waitFor({ state: "hidden" });
      await manage("1.0.0").waitFor({ state: "hidden" });
      assert.equal(
        lab.db
          .prepare("SELECT objective FROM profiles WHERE name=?")
          .get(sampleDraft.name)?.objective,
        "Protect our own goal",
      );
      assert.equal(calls, 0);
      await p.close();
      console.log(
        width,
        "template update, conflict, rollback and detach passed",
      );
    } finally {
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
