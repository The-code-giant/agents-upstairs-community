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
      await box.getByText("Customize this team").click();
      await box.getByRole("button", { name: /Maya Chen/ }).click();
      await box.getByLabel("Reports to").selectOption("researcher");
      await box.getByRole("alert").waitFor();
      assert(await button("Create paused company").isDisabled());
      await box.getByLabel("Reports to").selectOption("ceo");
      await box.getByLabel("Employee name").fill("Cleo");
      await box.getByLabel("Role specialty").selectOption("Sales");
      await box.getByLabel("New skill request").fill("Lead research");
      await box.getByLabel("New skill request").press("Enter");
      await box.getByText(/Review changes · 3/).waitFor();
      assert.equal(
        await box
          .locator(".draftDelta")
          .getByText(/Reports to/)
          .count(),
        0,
      );
      await box.getByLabel("Reports to").selectOption("designer");
      await box
        .locator(".draftDelta")
        .getByText(/Reports to/)
        .waitFor();
      await box
        .locator(".draftStudio")
        .screenshot({ path: ".data/team-draft-" + width + ".png" });
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await button("Create paused company").press("Enter");
      await box.getByText(/created with AI runs paused/).waitFor();
      await button("Review draft").click();
      await button("Create paused company").click();
      await box.getByText(/already exists/).waitFor();
      assert.equal(await button("Review run controls").count(), 0);
      assert.equal(await box.getByText(/created with AI runs paused/).count(), 0);
      const draftCount = () =>
        lab.db.prepare("SELECT office FROM company_drafts").all().length;
      let mode:
        | "pass"
        | "reject409"
        | "error500"
        | "abortBefore"
        | "abortAfter"
        | "badSuccess"
        | "holdPass" = "pass";
      const sentBodies: string[] = [];
      let abortAfterStatus = 0;
      let releaseHold: (() => void) | undefined;
      let holdPromise: Promise<void> | undefined;
      await p.route("**/api/company-draft", async (route) => {
        if (route.request().method() !== "POST") {
          await route.continue();
          return;
        }
        sentBodies.push(route.request().postData() ?? "");
        const current = mode;
        if (current === "reject409") {
          mode = "pass";
          await route.fulfill({
            status: 409,
            contentType: "text/plain",
            body: "Choose a different company name.",
          });
          return;
        }
        if (current === "error500") {
          mode = "pass";
          await route.fulfill({
            status: 500,
            contentType: "text/plain",
            body: "Temporary server failure",
          });
          return;
        }
        if (current === "abortBefore") {
          mode = "pass";
          await route.abort("failed");
          return;
        }
        if (current === "abortAfter") {
          mode = "pass";
          const res = await route.fetch();
          abortAfterStatus = res.status();
          await route.abort("failed");
          return;
        }
        if (current === "badSuccess") {
          mode = "pass";
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              id: "bad",
              name: "Harbor Labs",
              created: false,
            }),
          });
          return;
        }
        if (current === "holdPass") {
          mode = "pass";
          if (holdPromise) await holdPromise;
          await route.continue();
          return;
        }
        await route.continue();
      });
      await button("Create another").click();
      await box.getByLabel("New company name").fill("Signal Desk");
      sentBodies.length = 0;
      mode = "reject409";
      await button("Create paused company").click();
      await box
        .getByRole("alert")
        .filter({ hasText: "Choose a different company name." })
        .waitFor();
      assert.equal(await button("Retry same draft").count(), 0);
      assert(await box.getByLabel("New company name").isVisible());
      assert.equal(draftCount(), 1);
      mode = "error500";
      await button("Create paused company").click();
      await box
        .getByText(/Could not confirm whether Signal Desk was created/)
        .waitFor();
      await box.locator("h2:focus").waitFor();
      assert.equal(await box.getByLabel("New company name").count(), 0);
      await button("Back to editing").click();
      await box.getByText(/Check Portfolio before editing/).waitFor();
      await button("Return to editing").click();
      await box.locator("input:focus").waitFor();
      assert.equal(
        await box.locator("input:focus").inputValue(),
        "Signal Desk",
      );
      assert.equal(await button("Retry same draft").count(), 0);
      const beforeStorage = await p.evaluate(() => ({
        local: { ...localStorage },
        session: { ...sessionStorage },
      }));
      sentBodies.length = 0;
      mode = "abortBefore";
      await button("Create paused company").click();
      await box
        .getByText(/Could not confirm whether Signal Desk was created/)
        .waitFor();
      await box.locator("h2:focus").waitFor();
      assert.equal(await box.getByLabel("New company name").count(), 0);
      assert.equal(draftCount(), 1);
      assert.equal(sentBodies.length, 1);
      assert.deepEqual(
        await p.evaluate(() => ({
          local: { ...localStorage },
          session: { ...sessionStorage },
        })),
        beforeStorage,
      );
      await button("Retry same draft").click();
      await box.getByText(/Signal Desk created with AI runs paused/).waitFor();
      assert.equal(sentBodies.length, 2);
      assert.equal(sentBodies[1], sentBodies[0]);
      assert.equal(draftCount(), 2);
      await button("Create another").click();
      await box.getByLabel("New company name").fill("Harbor Labs");
      sentBodies.length = 0;
      mode = "abortAfter";
      await button("Create paused company").click();
      await box
        .getByText(/Could not confirm whether Harbor Labs was created/)
        .waitFor();
      await box.locator("h2:focus").waitFor();
      assert.equal(abortAfterStatus, 201);
      assert.equal(await box.getByLabel("New company name").count(), 0);
      assert.equal(draftCount(), 3);
      assert.equal(sentBodies.length, 1);
      const parsedHarbor = JSON.parse(sentBodies[0]);
      assert.equal(parsedHarbor.draft.name, "Harbor Labs");
      assert.equal(typeof parsedHarbor.digest, "string");
      assert(parsedHarbor.digest.length > 0);
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await box.screenshot({ path: ".data/template-retry-" + width + ".png" });
      await button("Back to editing").click();
      await box.getByText(/Check Portfolio before editing/).waitFor();
      await box.locator('[role="region"]:focus').waitFor();
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await p.keyboard.press("Escape");
      assert.equal(
        await box.getByText(/Check Portfolio before editing/).count(),
        0,
      );
      assert(await box.isVisible());
      await box
        .getByText(/Could not confirm whether Harbor Labs was created/)
        .waitFor();
      await box
        .locator("button:focus")
        .filter({ hasText: "Back to editing" })
        .waitFor();
      await button("Back to editing").click();
      await box.getByText(/Check Portfolio before editing/).waitFor();
      await button("Stay on retry").click();
      assert.equal(
        await box.getByText(/Check Portfolio before editing/).count(),
        0,
      );
      await box
        .locator("button:focus")
        .filter({ hasText: "Back to editing" })
        .waitFor();
      assert.equal(sentBodies.length, 1);
      mode = "badSuccess";
      await button("Retry same draft").click();
      await box.getByText(/Attempt 2:/).waitFor();
      await box.locator("h2:focus").waitFor();
      assert.equal(await box.getByLabel("New company name").count(), 0);
      assert.equal(sentBodies.length, 2);
      assert.equal(sentBodies[1], sentBodies[0]);
      mode = "reject409";
      await button("Retry same draft").click();
      await box
        .getByRole("alert")
        .filter({ hasText: /Attempt 3:.*HTTP 409/ })
        .waitFor();
      await box.locator("h2:focus").waitFor();
      assert.equal(await box.getByLabel("New company name").count(), 0);
      assert.equal(sentBodies.length, 3);
      assert.equal(sentBodies[2], sentBodies[0]);
      holdPromise = new Promise<void>((resolve) => {
        releaseHold = resolve;
      });
      mode = "holdPass";
      try {
        await button("Retry same draft").press("Enter");
        await box
          .getByRole("status")
          .filter({ hasText: /Retrying exact reviewed draft/ })
          .waitFor();
        assert(await button("Checking…").isDisabled());
        assert(await button("Back to editing").isDisabled());
      } finally {
        releaseHold?.();
      }
      await box.getByText(/Harbor Labs already exists/).waitFor();
      await box.locator("h2:focus").waitFor();
      await box
        .getByText(
          "This retry made no changes. Check the current settings in Team.",
        )
        .waitFor();
      assert.equal(await button("Review run controls").count(), 0);
      assert.equal(await box.getByText(/paused/i).count(), 0);
      assert.equal(sentBodies.length, 4);
      assert.equal(sentBodies[3], sentBodies[0]);
      assert.equal(draftCount(), 3);
      await p.unroute("**/api/company-draft");
      await button("Create another").click();
      assert(await button("Create paused company").isDisabled());
      await box.getByLabel("New company name").fill("Other team");
      await button("Create paused company").click();
      await box.getByText(/Other team created/).waitFor();
      await box.locator("h2:focus").waitFor();
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await box.screenshot({path:".data/template-ready-" + width + ".png"});
      const target = lab.db.prepare("SELECT office FROM profiles WHERE name='Other team'").get()!.office;
      if (width === 1440) {
        await button("Review run controls").press("Enter");
        const modal = p.getByRole("dialog", {name:"Run controls"});
        await modal.getByText("Other team",{exact:true}).waitFor();
        await modal.getByText(/Paused · no running jobs/).waitFor();
        await p.keyboard.press("Escape");
        await p.reload();
      } else {
        await button("Open team").press("Enter");
      }
      await p.getByRole("button",{name:"Team files"}).waitFor();
      assert.equal(new URL(p.url()).pathname,"/workspace/"+target+"/team");
      assert.equal(await p.getByRole("dialog",{name:"Run controls"}).count(),0);
      const rows = lab.db
        .prepare("SELECT office,body FROM company_drafts")
        .all();
      assert.equal(rows.length, 4);
      for (const row of rows) {
        const role = JSON.parse(String(row.body)).roles[1];
        assert.equal(role.name, "Cleo");
        assert.equal(role.template, "Sales");
        assert(role.skills.includes("lead-research"));
        assert.equal(
          lab.db
            .prepare("SELECT held FROM execution_holds WHERE scope=?")
            .get(row.office)?.held,
          1,
        );
      }
      // F029: remove a role before installing a starter team (both desktop and phone widths).
      await p.goto(
        "http://127.0.0.1:" + a.port + "/workspace/studio/portfolio",
      );
      await p
        .getByRole("button", { name: "Start from a company template" })
        .click();
      await button("Preview team").click();
      await box.getByText("Customize this team").click();
      const beforeRemoveCount = draftCount();
      assert.equal(beforeRemoveCount, 4);
      // Sole manager stays protected.
      await box
        .locator(".draftRoster")
        .getByRole("button", { name: /Ashil/ })
        .click();
      await box.getByText(/cannot be removed from this draft/).waitFor();
      assert.equal(await button("Remove role").count(), 0);
      // Dependents preview, descendant exclusion, explicit replacement, separate confirmation, screenshot, and cancel.
      await box
        .locator(".draftRoster")
        .getByRole("button", { name: /Maya Chen/ })
        .click();
      await button("Remove role").click();
      const removePanel = box.locator(".draftRemove");
      await removePanel
        .getByText(/Direct reports \(1\): Sam \(researcher\)/)
        .waitFor();
      await removePanel.getByText(/Workflow steps \(1\): compare/).waitFor();
      await removePanel
        .getByText(/Inactive duties \(1, stay off\): report-arrived/)
        .waitFor();
      await removePanel
        .getByText(
          /Skills, department lead privileges, and permissions do not transfer/,
        )
        .waitFor();
      const replaceSelect = removePanel.getByLabel(
        "Replacement for dependent items",
      );
      assert.equal(await replaceSelect.inputValue(), "");
      const optionValues = await replaceSelect
        .locator("option")
        .evaluateAll((opts) =>
          opts.map((o) => ({
            value: (o as HTMLOptionElement).value,
            disabled: (o as HTMLOptionElement).disabled,
          })),
        );
      assert.deepEqual(
        optionValues.map((o) => o.value),
        ["", "ceo", "designer"],
      );
      assert(
        !optionValues.some(
          (o) => o.value === "researcher" || o.value === "analyst",
        ),
      );
      assert(await button("Confirm removal").isDisabled());
      const confirmBox = removePanel.getByRole("checkbox");
      assert(await confirmBox.isDisabled());
      await replaceSelect.selectOption("ceo");
      assert(!(await confirmBox.isDisabled()));
      assert(await button("Confirm removal").isDisabled());
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await box
        .locator(".draftStudio")
        .screenshot({ path: ".data/team-draft-remove-" + width + ".png" });
      await button("Cancel").click();
      assert.equal(await removePanel.count(), 0);
      assert.equal(await box.locator(".draftDelta").count(), 0);
      assert.equal(
        await box
          .locator(".draftRoster")
          .getByRole("button", { name: /Maya Chen/ })
          .count(),
        1,
      );
      assert.equal(draftCount(), beforeRemoveCount);
      // Removing the sole member of a department preserves it as an empty department.
      await box
        .locator(".draftRoster")
        .getByRole("button", { name: /Leo Park/ })
        .click();
      await button("Remove role").click();
      await removePanel
        .getByText(/Creative will stay in the draft as an empty department/)
        .waitFor();
      await removePanel
        .getByLabel("Replacement for dependent items")
        .selectOption("ceo");
      await removePanel.getByRole("checkbox").check();
      await button("Confirm removal").click();
      await box
        .locator(".blueprintDetails")
        .getByText("Creative · Empty")
        .waitFor();
      await box
        .locator(".draftDelta")
        .getByText("Leo Park (designer) · Removed")
        .waitFor();
      await box
        .locator(".draftDelta")
        .getByText("Step design · Owner · Leo Park → Ashil")
        .waitFor();
      assert.equal(draftCount(), beforeRemoveCount);
      await button("Reset changes").click();
      assert.equal(await box.locator(".draftDelta").count(), 0);
      assert.equal(await box.locator(".draftRoster button").count(), 4);
      // Reassign Maya Chen's dependents to Leo Park, check changes by stable ID, no skill transfer, and server validation.
      await box
        .locator(".draftRoster")
        .getByRole("button", { name: /Maya Chen/ })
        .click();
      await button("Remove role").click();
      await removePanel
        .getByLabel("Replacement for dependent items")
        .selectOption("designer");
      await removePanel.getByRole("checkbox").check();
      await button("Confirm removal").click();
      assert.equal(await box.locator(".draftRoster button").count(), 3);
      assert.equal(draftCount(), beforeRemoveCount);
      await box.getByText(/Review changes · 4/).waitFor();
      await box
        .locator(".draftDelta")
        .getByText("Maya Chen (analyst) · Removed")
        .waitFor();
      await box
        .locator(".draftDelta")
        .getByText("Sam · Reports to · Maya Chen → Leo Park")
        .waitFor();
      await box
        .locator(".draftDelta")
        .getByText("Step compare · Owner · Maya Chen → Leo Park")
        .waitFor();
      await box
        .locator(".draftDelta")
        .getByText(
          "Inactive duty report-arrived · Owner · Maya Chen → Leo Park (stays off)",
        )
        .waitFor();
      assert.equal(
        await box.locator(".draftSkills").getByText(/design-review/).count(),
        1,
      );
      assert.equal(
        await box.locator(".draftSkills").getByText(/traffic-analysis/).count(),
        0,
      );
      await box
        .locator(".draftRoster")
        .getByRole("button", { name: /Sam/ })
        .click();
      await box.getByLabel("Employee name").fill("Samira");
      await box.getByText(/Review changes · 5/).waitFor();
      await box
        .locator(".draftDelta")
        .getByText("Sam · Name · Sam → Samira")
        .waitFor();
      await box.getByLabel("New company name").fill("Trimmed Studio");
      assert.equal(draftCount(), beforeRemoveCount);
      await button("Create paused company").click();
      await box
        .getByText(/Trimmed Studio created with AI runs paused/)
        .waitFor();
      assert.equal(draftCount(), beforeRemoveCount + 1);
      const trimmedOffice = lab.db
        .prepare("SELECT office FROM profiles WHERE name='Trimmed Studio'")
        .get()!.office;
      const trimmedBody = JSON.parse(
        String(
          lab.db
            .prepare("SELECT body FROM company_drafts WHERE office=?")
            .get(trimmedOffice)!.body,
        ),
      );
      assert.equal(trimmedBody.roles.length, 3);
      assert(!trimmedBody.roles.some((r: { id: string }) => r.id === "analyst"));
      assert.equal(
        trimmedBody.roles.find((r: { id: string }) => r.id === "researcher")
          .reportsTo,
        "designer",
      );
      assert.equal(
        trimmedBody.roles.find((r: { id: string }) => r.id === "researcher")
          .name,
        "Samira",
      );
      assert.deepEqual(
        trimmedBody.roles.find((r: { id: string }) => r.id === "designer")
          .skills,
        ["design-review"],
      );
      assert.equal(
        trimmedBody.steps.find((s: { id: string }) => s.id === "compare").owner,
        "designer",
      );
      assert.equal(trimmedBody.duties[0].owner, "designer");
      assert.equal(trimmedBody.duties[0].enabled, false);
      assert.deepEqual(trimmedBody.grants, []);
      assert.deepEqual(trimmedBody.connections, []);
      assert.equal(
        lab.db
          .prepare("SELECT held FROM execution_holds WHERE scope=?")
          .get(trimmedOffice)?.held,
        1,
      );
      // Blocked duty reassignment, disabled conflicting option, no lead/skill transfer, and no install on edit.
      const conflictDraft = {
        format: "companyos.company-draft/1",
        id: "duty-conflict",
        version: "1.0.0",
        name: "Conflict Check",
        departments: ["Leadership", "Ops"],
        roles: [
          {
            id: "ceo",
            name: "Ashil",
            department: "Leadership",
            reportsTo: null,
            skills: [],
          },
          {
            id: "lead",
            name: "Nadia",
            department: "Ops",
            reportsTo: "ceo",
            departmentLead: true,
            skills: ["ops-check"],
          },
          {
            id: "aide",
            name: "Toby",
            department: "Ops",
            reportsTo: "lead",
            skills: [],
          },
        ],
        objective: "Check blocked duty reassignment without installing.",
        steps: [{ id: "audit", owner: "lead", after: [] }],
        duties: [
          { owner: "ceo", trigger: "heartbeat", enabled: false, minutes: 60 },
          { owner: "lead", trigger: "heartbeat", enabled: false, minutes: 60 },
        ],
        grants: [],
        connections: [],
        mode: "draft",
      };
      await button("Choose a template").click();
      await box.getByText("Edit draft").click();
      await box
        .getByLabel("Company draft JSON")
        .fill(JSON.stringify(conflictDraft, null, 2));
      await button("Preview team").click();
      await box.getByText("Customize this team").click();
      await box
        .locator(".draftRoster")
        .getByRole("button", { name: /Nadia/ })
        .click();
      await button("Remove role").click();
      await removePanel
        .getByRole("alert")
        .filter({ hasText: /conflicting inactive duty \(heartbeat\)/ })
        .waitFor();
      await removePanel
        .getByText(
          /Department lead status for Ops will end and will not transfer/,
        )
        .waitFor();
      assert(await button("Confirm removal").isDisabled());
      await button("Cancel").click();
      await box
        .locator(".draftRoster")
        .getByRole("button", { name: /Toby/ })
        .click();
      await box.getByLabel("Reports to").selectOption("ceo");
      await box
        .locator(".draftRoster")
        .getByRole("button", { name: /Nadia/ })
        .click();
      await button("Remove role").click();
      const conflictOpts = await removePanel
        .getByLabel("Replacement for dependent items")
        .locator("option")
        .evaluateAll((opts) =>
          opts.map((o) => ({
            value: (o as HTMLOptionElement).value,
            disabled: (o as HTMLOptionElement).disabled,
          })),
        );
      assert.deepEqual(conflictOpts, [
        { value: "", disabled: false },
        { value: "ceo", disabled: true },
        { value: "aide", disabled: false },
      ]);
      await removePanel
        .getByLabel("Replacement for dependent items")
        .selectOption("aide");
      await removePanel.getByRole("checkbox").check();
      await button("Confirm removal").click();
      assert.equal(
        await box
          .locator(".blueprintDetails")
          .getByText(/Department lead/)
          .count(),
        0,
      );
      assert.equal(
        await box.locator(".draftSkills").getByText(/ops-check/).count(),
        0,
      );
      assert.equal(draftCount(), beforeRemoveCount + 1);
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      assert.equal(calls, 0);
      await p.close();
      console.log(width, "edit, loop rejection, retry, 409, copy, role removal passed");
    } finally {
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
