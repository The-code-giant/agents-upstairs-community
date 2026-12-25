import { Runner } from "../../../server/runtime/runner";
import { buildPlan } from "../../../server/operations/objectives";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";
import { Registry } from "../../../server/extensions/extensions";
import { serve } from "../../../server/http";
import { Lab } from "../../../server/lab";
import { Staff } from "../../../server/team/staff";

const office = "studio";
const checklist = "intake-review";
const maya = "studio-researcher";
await mkdir(".data", { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    const staff = new Staff(lab.db);
    const registry = new Registry(lab.db, staff);
    const jordan = staff
      .apply(office, {
        kind: "ownerHire",
        name: "Jordan",
        role: "Researcher",
        specialty: "Designer",
      })
      .employees.at(-1)!.id;
    let aiCalls = 0;
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        aiCalls++;
        throw new Error("Checklist access should not call AI");
      },
    );
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const address = server.address();
      assert(address && typeof address !== "string");
      const workspace =
        "http://127.0.0.1:" + address.port + "/workspace/" + office;
      const page = await browser.newPage({ viewport: { width, height: 920 } });
      try {
        const errors: string[] = [];
        page.setDefaultTimeout(5000);
        page.on("pageerror", (error) => errors.push(error.message));
        await page.addInitScript(() =>
          sessionStorage.setItem("owner", "fixture"),
        );
        await page.goto(workspace + "/extensions");
        const shelf = page.locator(".shelfDetail");
        await page.getByRole("searchbox").fill(checklist);
        await shelf
          .getByRole("button", { name: "Review permissions", exact: true })
          .click();
        await shelf
          .getByLabel("Grant access to")
          .selectOption({ label: "Maya Chen" });
        const install = shelf.getByRole("button", {
          name: "Install for Maya Chen",
          exact: true,
        });
        assert(await install.isDisabled());
        await shelf
          .getByRole("button", { name: "Test offline", exact: true })
          .click();
        await install.click();
        await page.getByText("Extension installed", { exact: true }).waitFor();
        const mayaAccess = registry.check(office, checklist, maya);
        const runner = new Runner(lab);
        const plan = (employee: string, nonce: string) =>
          buildPlan(runner, office, {
            employee,
            checklist: nonce,
            goal: "Check an inquiry",
            skills: true,
            approved: false,
            recall: false,
          });
        assert(plan(maya, mayaAccess.nonce).prompt.includes(mayaAccess.skill));
        assert.throws(() => registry.check(office, checklist, jordan));

        await page.goto(workspace + "/team");
        const pane = page.getByRole("region", {
          name: "Checklist access",
          exact: true,
        });
        const openAccess = async () => {
          await page
            .getByRole("button", { name: /^Inspect .* Jordan\b/ })
            .click();
          await page
            .locator(".orgInspector")
            .getByRole("button", {
              name: "Manage checklist access",
              exact: true,
            })
            .click();
          await pane.waitFor();
        };
        const button = (name: string) =>
          pane.getByRole("button", { name, exact: true });
        const checkWidth = async () =>
          assert(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          );
        await openAccess();
        await button("Review assignment").click();
        assert.throws(() => registry.check(office, checklist, jordan));
        await button("Assign to Jordan").click();
        await pane.getByText("Needs test", { exact: true }).waitFor();
        await page.route(
          "**/api/studio/extensions",
          async (route) => {
            const change = route.request().postDataJSON();
            assert.equal(change.kind, "retestInstalled");
            change.target.revision = "stale";
            await route.continue({ postData: JSON.stringify(change) });
          },
          { times: 1 },
        );
        const failed = page.waitForResponse(
          (res) =>
            res.url().endsWith("/studio/extensions") &&
            res.request().method() === "POST" && res.request().postDataJSON().kind === "retestInstalled",
        );
        await button("Test offline").click();
        assert.equal((await failed).ok(), false);
        await pane.getByRole("alert").waitFor();
        assert.doesNotMatch(await pane.innerText(), /Sample check passed/);
        await button("Reload checklist access").click();
        await pane.getByText("Needs test", { exact: true }).waitFor();
        await button("Test offline").click();
        await pane.getByText("Tested offline", { exact: true }).waitFor();
        assert.ok(registry.check(office, checklist, jordan));
        assert.deepEqual(registry.check(office, checklist, maya), mayaAccess);
        await checkWidth();
        await pane.screenshot({ path: ".data/access-" + width + ".png" });

        const issued = registry.check(office, checklist, jordan);
        assert(plan(jordan, issued.nonce).prompt.includes(mayaAccess.skill));
        assert.throws(() => plan(jordan, mayaAccess.nonce));
        await page.reload();
        await openAccess();
        await pane.getByText("Tested offline", { exact: true }).waitFor();
        await button("Revoke access").click();
        await button("Keep access").click();
        assert.ok(registry.check(office, checklist, jordan));
        await button("Revoke access").click();
        // Another session replaces the grant after the owner opens the confirmation.
        const target = {
          id: checklist,
          employee: jordan,
          hash: mayaAccess.nonce,
          confirm: true,
        };
        registry.apply(office, {
          ...target,
          kind: "unshare",
          nonce: issued.nonce,
        });
        registry.apply(office, { ...target, kind: "share" });
        await button("Revoke for Jordan").click();
        await pane.getByRole("alert").waitFor();
        const replacement = registry.check(office, checklist, jordan);
        assert.notEqual(replacement.nonce, issued.nonce);
        assert.throws(() => plan(jordan, issued.nonce));
        await button("Reload checklist access").click();
        await pane.getByText("Needs test", { exact: true }).waitFor();
        await button("Revoke access").click();
        await button("Revoke for Jordan").click();
        await button("Review assignment").waitFor();
        assert.throws(() => plan(jordan, replacement.nonce));
        assert(plan(maya, mayaAccess.nonce).prompt.includes(mayaAccess.skill));
        assert.throws(() => registry.check(office, checklist, jordan));
        assert.deepEqual(registry.check(office, checklist, maya), mayaAccess);
        await checkWidth();
        assert.equal(aiCalls, 0);
        assert.deepEqual(errors, []);
        console.log(
          width,
          "checklist assignment, offline test, reload and revocation passed",
        );
      } finally {
        await page.close();
      }
    } finally {
      server.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
