import { auditWork } from "../shared/workAccess";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
import { parseBundle } from "../../../src/team/teamBundle.ts";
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
        throw Error("Unexpected inference");
      },
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw Error();
      const page = await browser.newPage({ viewport: { width, height: 920 } });
      page.setDefaultTimeout(5000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      const base = "http://127.0.0.1:" + address.port;
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const click = (name: string) => button(name).click();
      const panel = page.locator(".teamFiles");
      const upload = (buffer: Buffer) =>
        page.getByLabel("Choose team file").setInputFiles({
          name: "roles.json",
          mimeType: "application/json",
          buffer,
        });
      async function check(label: string) {
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await panel.screenshot({
          path: ".data/team-" + label + "-" + width + ".png",
        });
      }
      await page.addInitScript({
        content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
      });
      await page.goto(base + "/workspace/studio/team");
      await click("Team files");
      await click("Export roles");
      await click("Select everyone");
      const template = panel.getByRole("combobox");
      if (await template.count()) await template.selectOption("Writing");
      await check("export");
      const [file] = await Promise.all([
        page.waitForEvent("download"),
        click("Download team file · 1"),
      ]);
      const bytes = readFileSync(await file.path());
      const parsed = parseBundle(bytes.toString());
      assert.doesNotMatch(bytes.toString(), /Maya|Alder|studio|manager/i);
      await page.goto(base + "/workspace/cloud/team");
      await click("Team files");
      await upload(
        Buffer.from(JSON.stringify({ ...parsed, authority: "admin" })),
      );
      await panel.getByRole("alert").waitFor();
      assert.equal(await button("Edit hiring proposal").count(), 0);
      await upload(bytes);
      await click("Edit hiring proposal");
      await page.getByText("Optional tools and checklists").click();
      await page.getByLabel("Request Intake review").check();
      page.once("dialog", (d) => void d.accept());
      await page.getByLabel("Role template").selectOption("Review");
      await page
        .locator(".hireAccess")
        .getByText(/0 access requests/)
        .waitFor();
      assert.equal(await page.getByLabel("Request Intake review").count(), 0);
      const review = page.locator(".hireReview");
      await review.getByText("Review outcome").waitFor();
      await review.getByText("None", { exact: true }).waitFor();
      await button("Discard").press("Enter");
      await button("Team files").waitFor();
      await page.reload();
      await button("Team files").waitFor();
      assert.equal(await review.count(), 0);
      const roster = () =>
        String(
          lab.db
            .prepare("SELECT body FROM staff_rosters WHERE office='cloud'")
            .get()!.body,
        );
      assert.equal(JSON.parse(roster()).employees.length, 2);
      await click("Team files");
      const member = {
        specialty: "Writing",
        lead: null,
        department: 1,
        packs: ["Design"],
      };
      await upload(
        Buffer.from(
          JSON.stringify({ ...parsed, members: Array(49).fill(member) }),
        ),
      );
      await panel.getByText(/Only 48 seats/).waitFor();
      assert(await button("Edit hiring proposal").isDisabled());
      await upload(
        Buffer.from(
          JSON.stringify({
            ...parsed,
            members: [member, { ...member, specialty: "Review", lead: 0 }],
          }),
        ),
      );
      await panel.getByText(/2 proposed/).waitFor();
      await check("import");
      await click("Edit hiring proposal");
      await page
        .getByLabel("Employee", { exact: true })
        .first()
        .fill("New writer");
      assert.equal(
        await page
          .getByLabel("Reports to", { exact: true })
          .last()
          .inputValue(),
        "New writer",
      );
      const proposal = page.locator(".proposedSeat").first();
      const access = proposal.locator(".hireAccess");
      await access.getByText("Optional tools and checklists").click();
      await access.getByLabel("Request Intake review").check();
      await access.getByLabel("Request CRM pipeline summary").check();
      await access.getByText("6 starting skills · 2 access requests").waitFor();
      await access.getByLabel("Request CRM pipeline summary").uncheck();
      await proposal.getByText(/Additional skill sets/).click();
      await proposal.getByLabel("Design", { exact: true }).uncheck();
      await access.getByText("3 starting skills · 1 access request").waitFor();
      await proposal.getByLabel("Design", { exact: true }).check();
      const firstLead = proposal.getByLabel("Reports to");
      const root = await firstLead.inputValue();
      const secondName = await page
        .getByLabel("Employee", { exact: true })
        .last()
        .inputValue();
      const secondInput = page.getByLabel("Employee", { exact: true }).last();
      await secondInput.fill("new writer");
      await page.getByText("Give each person a unique name.").waitFor();
      assert.equal(
        await review.getByText("Check the reporting line").count(),
        2,
      );
      assert(await button("Review hires").isDisabled());
      await secondInput.fill(secondName);
      await firstLead.selectOption(secondName);
      await page.getByText(/without a loop/).waitFor();
      assert.equal(await firstLead.getAttribute("aria-invalid"), "true");
      assert(await button("Review hires").isDisabled());
      await firstLead.selectOption(root);
      await proposal
        .getByLabel("Expected deliverable")
        .fill("Three headlines for review");
      await review.getByText("Three headlines for review").waitFor();
      await review.getByText("New writer → " + root, { exact: true }).waitFor();
      await review.getByText(/Intake review · separate approval/).waitFor();
      assert.equal(await review.getByText(/Codex default/).count(), 2);
      await review.screenshot({ path: ".data/hire-review-" + width + ".png" });
      await access.screenshot({ path: ".data/hire-access-" + width + ".png" });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await page.reload();
      await review.getByText("Three headlines for review").waitFor();
      await button("Review hires").press("Enter");
      if(width<1100) await button("Compare teams").press("Enter");
      const pending=page.locator(".pendingHire");
      assert.equal(await pending.count(),2);
      await pending.filter({hasText:secondName}).press("Enter");
      await page.locator(".hireBio").getByRole("heading",{name:secondName,exact:true}).waitFor();
      assert.equal(JSON.parse(roster()).employees.length,2);
      await button("Approve hires").press("Enter");
      await button("Team files").waitFor();
      assert.equal(JSON.parse(roster()).employees.length, 4);
      assert.match(roster(), /New writer/);
      await button("List").click();
      await page
        .locator(".rosterRows [role=listitem]")
        .filter({ has: button("Open profile for New writer") })
        .getByText(/Map user flows/)
        .waitFor();
      await button("Canvas").click();
      await page
        .getByRole("button", { name: /^Inspect .*New writer / })
        .click();
      await page
        .locator(".personalAccess")
        .getByText("Intake review · Needs installation")
        .waitFor();
      await click("Manage in Extensions");
      await page
        .getByRole("button", { name: "Review permissions", exact: true })
        .click();
      const card = page.locator("section.panel").filter({
        has: page.getByRole("heading", {
          name: "Intake review",
          exact: true,
        }),
      });
      await card
        .getByText("Requested for New writer · Needs installation")
        .waitFor();
      await card
        .getByRole("button", { name: "Install for New writer" })
        .waitFor();
      await page
        .getByLabel("Grant access to")
        .selectOption({ label: "Noah Reed" });
      await card.getByRole("button", { name: "Test offline" }).click();
      await card.getByRole("button", { name: "Install for Noah Reed" }).click();
      const checks = page.locator(".installedReadiness");

      const choosePerson = checks.getByLabel("Employee readiness");
      await checks.getByText("Tested offline", { exact: true }).waitFor();
      await choosePerson.selectOption({ label: "New writer" });
      await checks.getByText("Needs access", { exact: true }).waitFor();
      assert.equal(await checks.getByRole("button").count(), 0);
      await card.getByText("Requested for New writer · Needs access").waitFor();
      await card
        .getByLabel("Assign Intake review to")
        .selectOption({ label: "New writer" });
      await card.getByRole("button", { name: "Assign checklist" }).click();
      await card
        .locator(".whoHasAccess")
        .getByText(/Noah Reed, New writer/)
        .waitFor();
      await checks.getByText("Needs test", { exact: true }).waitFor();
      await checks
        .getByRole("button", { name: "Run offline check" })
        .press("Enter");
      await checks.getByText("Tested offline", { exact: true }).waitFor();
      await checks.getByText("Installed · Access granted").waitFor();
      await checks.getByText("No use recorded for this grant").waitFor();
      const problems: string[] = [];
      await auditWork(page, width, "installed", problems);
      assert.deepEqual(problems, []);
      await checks.screenshot({
        path: ".data/installed-readiness-" + width + ".png",
      });
      await page.reload();
      await choosePerson.selectOption({ label: "New writer" });
      await checks.getByText("Tested offline", { exact: true }).waitFor();

      await card
        .getByRole("button", { name: "Revoke checklist for New writer" })
        .click();
      await checks.getByText("Needs access", { exact: true }).waitFor();
      await card.getByText("Requested for New writer · Needs access").waitFor();
      await card
        .locator(".whoHasAccess")
        .getByText("Noah Reed", { exact: true })
        .waitFor();
      await click("Team");
      await page
        .getByRole("button", { name: /^Inspect .*New writer / })
        .click();
      await page
        .locator(".personalAccess")
        .getByText("Intake review · Needs access")
        .waitFor();
      await click("Dismiss request");
      await button("Dismiss request").waitFor({ state: "detached" });
      assert.equal(lab.db.prepare("SELECT * FROM work").all().length, 0);
      assert.equal(calls, 0);
      assert.deepEqual(errors, []);
      await page.close();
      console.log(
        width,
        "export, discard, capacity, reload and approval passed",
      );
    } finally {
      server.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
