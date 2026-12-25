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
          text: p.includes("AUTHOR")
            ? "Flag a missing deadline and ask for a date."
            : "Date needed. Please provide a deadline.",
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
      const a = hire("James"),
        b = hire("Mia");
      for (const id of [a, b])
        lab.db
          .prepare("INSERT INTO reporting VALUES(?,?,?,?)")
          .run("studio", id, "Creative", "studio-manager");
      reg.apply("studio", {
        kind: "install",
        spec: catalog[0],
        employee: "studio-researcher",
      });
      const page = await browser.newPage({ viewport: { width, height: 920 } });
      page.setDefaultTimeout(5000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(url);
      const pane = page.locator(".groupAssignment");
      await pane.locator("summary").press("Enter");
      const choice = pane.getByLabel("Choose a group");
      const review = pane.getByText("Review recipients");
      await choice.selectOption({ label: "Department · Creative" });
      await review.click();
      await pane.getByText("2 new assignments").waitFor();
      assert.equal(reg.list("studio").installed[0].shares.length, 0);
      await pane.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.screenshot({ path: ".data/group-" + width + ".png" });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      lab.db.prepare("UPDATE reporting SET department='Ops' WHERE id=?").run(a);
      await pane.getByText("Assign to 2 specialists").click();
      await pane.getByRole("alert").waitFor();
      assert.equal(reg.list("studio").installed[0].shares.length, 0);
      await pane.getByText("Reload groups").click();
      await choice.selectOption({ label: "Department · Creative" });
      await review.click();
      await pane.getByText("Assign to 1 specialist").click();
      await pane.getByText("Assigned to 1 specialist.").waitFor();
      await page.reload();
      await page
        .getByRole("button", { name: "Revoke checklist for Mia" })
        .waitFor();
      await pane.locator("summary").click();
      await choice.selectOption({ label: "Role · Designer" });
      await review.click();
      await pane.getByText("Already assigned").waitFor();
      await pane.getByText("Assign to 1 specialist").click();
      await pane.getByText("Assigned to 1 specialist.").waitFor();
      await choice.selectOption({ label: "Whole company" });
      await review.click();
      await pane.getByText("No new assignments").waitFor();
      await page
        .getByRole("button", { name: "Revoke checklist for Mia" })
        .click();
      await page.getByText("Checklist access revoked").waitFor();
      await pane.getByText("No new assignments").waitFor({ state: "hidden" });
      assert.equal(reg.list("studio").installed[0].shares[0].employee, a);
      assert.equal(prompts.length, 0);
      assert.deepEqual(errors, []);
      await page.close();
      console.log(
        width,
        "stale group, review, assignment, restart and revoke passed",
      );
    } finally {
      server.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
