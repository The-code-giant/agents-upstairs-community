import {saveProfile} from "../../../server/workspace/identity.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { Projects } from "../../../server/projects/projects.ts";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const width of [1440, 1060, 375]) {
    const db = new Lab(":memory:");
    let calls = 0;
    const routing: string[] = [];
    const server = serve(
      db,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async (_e, _p, _s, settings) => {
        routing.push(settings?.effort + " " + settings?.priority);
        calls++;
        return {
          status: "ok",
          tokens: 50,
          usage: { input: 41, output: 9, cachedInput: 23, cacheRead: 0, cacheCreation: 0 },
          text: [
            "We should try cake.",
            "Which cake flavor do you like?",
            JSON.stringify({
              action: "finish",
              reason: "Ready for the bakery.",
            }),
          ][calls - 1],
        };
      },
    );
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const a = server.address();
      if (!a || typeof a === "string") throw Error();
      const page = await browser.newPage({ viewport: { width, height: 940 } });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(5500);
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto("http://127.0.0.1:" + a.port + "/#inbox");
      const button = (name: string) =>
        name.startsWith("Inspect ")
          ? page.getByRole("button", {
              name: new RegExp("^Inspect .* " + name.slice(8) + " "),
            })
          : page.getByRole("button", {
              name,
              exact: !/^(Collapse|Expand) /.test(name),
            });
      const check = async () =>
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          "overflow at " + width,
        );
      db.db.prepare("INSERT INTO prior_usage VALUES(?,46288)").run(Date.now());
      await button("Team").click();
      await button("Design team").click();
      const brief = page.getByLabel("Describe your team");
      await brief.fill("Build a software agency");
      await page
        .getByText(/1,712 left/)
        .first()
        .waitFor();
      await button("Check availability & review limits").click();
      await page
        .getByText(/Codex capacity/)
        .first()
        .waitFor();
      const disable = button("Disable daily limits");
      await disable.waitFor();
      page.once("dialog", (d) => d.dismiss());
      await disable.press("Enter");
      await disable.waitFor();
      page.once("dialog", (d) => d.accept());
      await disable.press("Enter");
      await button("Enable daily limits").waitFor();
      await check();
      await button("Team").click();
      await brief.waitFor();
      assert.equal(
        await page.getByRole("button", { name: /for a draft/ }).isEnabled(),
        true,
      );
      await button("Runner").click();
      await button("Enable daily limits").press("Enter");
      await disable.waitFor();
      await page
        .getByText(/1,712 left/)
        .first()
        .waitFor();
      await check();
      assert.equal(calls, 0);
      db.db.exec("DELETE FROM prior_usage");
      await button("Team").click();
      await brief.waitFor();
      assert.equal(await brief.inputValue(), "Build a software agency");
      assert.equal(
        await page.getByRole("button", { name: /for a draft/ }).isEnabled(),
        true,
      );
      assert.equal(calls, 0);
      await button("+ New person").click();
      await page.getByLabel("Employee", { exact: true }).last().fill("Lynn");
      await page
        .getByLabel("Department", { exact: true })
        .last()
        .fill("Bakery");
      await check();
      const hire = page.locator(".seat .hireSettings").last();
      await hire.locator("summary").click();
      await hire.getByLabel("Reasoning effort").selectOption("high");
      await button("Review team changes").click();
      await button("Approve team changes").click();
      await page.getByText("Lynn", { exact: true }).first().waitFor();
      await button("Bakery · 1").click();
      await page
        .getByLabel("Department lead", { exact: true })
        .selectOption({ label: "Lynn" });
      await button("Save lead").click();
      await button("Lynn · Lead").waitFor();
      await page
        .locator(".departmentEditor")
        .screenshot({ path: ".data/lead-" + width + ".png" });
      await check();
      await button("Design team").click();
      await button("+ New person").click();
      const seat = page.locator(".seat").last();
      await seat.getByLabel("Department", { exact: true }).fill("Bakery");
      const supervisor = seat.getByLabel("Reports to", { exact: true });
      assert.equal(await supervisor.inputValue(), "Lynn");
      const lynnsDepartment = page
        .locator(".seat")
        .filter({ has: page.locator('input[value="Lynn"]') })
        .getByLabel("Department", { exact: true });
      await lynnsDepartment.fill("Delivery");
      assert.equal(await supervisor.inputValue(), "Office manager");
      await seat.locator("input").first().fill("Lynn");
      assert.equal(await supervisor.inputValue(), "Office manager");
      await seat.locator("input").first().fill("Sam");
      await lynnsDepartment.fill("Bakery");
      assert.equal(await supervisor.inputValue(), "Lynn");
      await supervisor.selectOption("Office manager");
      await seat.getByLabel("Department", { exact: true }).fill("  bakery ");
      await seat.getByText(/Department lead · Lynn/).waitFor();
      assert.equal(await supervisor.inputValue(), "Office manager");
      await button("Discard").click();
      const specialist = button("Inspect Maya Chen");
      await specialist.waitFor();
      await button("Collapse Office manager").click();
      assert.equal(await specialist.count(), 0);
      await button("Expand Office manager").click();
      if (width > 800) {
        await specialist.dragTo(button("Inspect Lynn"));
        await button("Discard changes").click();
      }
      await specialist.focus();
      await page.keyboard.press("Enter");
      await page.getByLabel("Reports to", { exact: true }).selectOption("Lynn");
      await button("Preview changes").click();
      await button("Approve reporting changes").click();
      await button("Collapse Lynn").waitFor();
      await button("Inspect Lynn").click();
      const departure = page.locator(".orgInspector .departure");
      const older = async (route: import("playwright-core").Route) => {
        if (route.request().method() !== "POST" || route.request().postDataJSON()?.kind !== "departure") return route.continue();
        const response = await route.fetch();
        const review = await response.json();
        delete review.duties;
        await route.fulfill({ response, json: review });
      };
      await page.route("**/api/*/desk", older);
      await departure.getByText("Retire", { exact: true }).click();
      await departure.getByText(/incomplete review/).waitFor();
      assert.equal(await departure.getByText("Confirm retirement").count(), 0);
      await page.unroute("**/api/*/desk", older);
      await departure.getByText("Retire", { exact: true }).click();
      await departure.getByText(/Maya Chen/).waitFor();
      await departure.screenshot({ path: ".data/departure-" + width + ".png" });
      await departure.getByText("Keep employee").click();
      const report = page.locator(".reportSchedule");
      await report.locator(":scope > summary").click();
      await report.getByLabel("Time zone").selectOption("UTC");
      await report.getByLabel("Local time").fill("09:30");
      const policy = report.getByLabel("If the host misses a report");
      await policy.selectOption("replay");
      await report.getByText("Test time offline").press("Enter");
      await report
        .getByLabel("Hours after the first due time")
        .selectOption("72");
      await report.getByText(/Stop for your review/).waitFor();
      await report
        .getByLabel("Hours after the first due time")
        .selectOption("1");
      await report.getByText(/Show activity for 1 period/).waitFor();
      assert.equal(
        db.db.prepare("SELECT count(*) n FROM report_schedules").get()?.n,
        0,
      );
      assert.equal(
        db.db.prepare("SELECT count(*) n FROM report_receipts").get()?.n,
        0,
      );
      await report.screenshot({ path: ".data/rehearse-" + width + ".png" });
      await check();
      await report.scrollIntoViewIfNeeded();
      assert(
        await report.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      if (process.env.COMPANYOS_CAPTURE)
        await report.screenshot({ path: ".data/report-" + width + ".png" });
      await button("Save report draft").click();
      await button("Enable reports").click();
      await button("Skip next").click();
      await report.getByText("Skipped by owner.", { exact: true }).waitFor();
      await button("Pause reports").click();
      await report.getByText(/Reports paused. No scheduled/).waitFor();
      await button("Run once").click();
      await report
        .getByText(/Saved rule · 09:30 · UTC · Replay/)
        .first()
        .waitFor();
      await departure.getByText("Retire",{exact:true}).click();
      await departure.getByText(/Report schedule ends/).waitFor();
      await departure.getByText(/pending report/).waitFor();
      await departure.screenshot({path:".data/departure-duties-"+width+".png"});
      await departure.getByText("Keep employee").click();
      await button("Mark reviewed").click();
      await report.getByText("Reviewed", { exact: true }).waitFor();
      await button("Archive schedule").click();
      await button("New report").waitFor();
      await report.locator(":scope > summary").click();
      await page.getByText("Heartbeat · Off", { exact: true }).click();
      await page.getByText(/On demand. Direct assignments/).waitFor();
      await page.getByLabel("Check assignments").selectOption("60");
      await button("Save heartbeat").click();
      await page
        .getByText("Heartbeat · Every 60 minutes", { exact: true })
        .waitFor();
      await page.getByText("Choose additional skills", { exact: true }).click();
      await page.getByLabel("Engineering", { exact: true }).check();
      await button("Save skills").click();
      await page
        .locator(".orgInspector")
        .getByText(/Trace defects/)
        .first()
        .waitFor();
      assert.equal(
        await page
          .getByLabel("Reports to", { exact: true })
          .locator("option")
          .count(),
        1,
      );
      await page
        .locator(".orgInspector")
        .getByText(/^Agent settings ·/)
        .click();
      assert.equal(
        await page
          .locator(".orgInspector")
          .getByLabel("Reasoning effort")
          .inputValue(),
        "high",
      );
      await page
        .locator(".orgInspector")
        .getByLabel("Reasoning effort")
        .selectOption("medium");
      await page
        .locator(".orgInspector")
        .getByLabel("Queue priority")
        .selectOption("urgent");
      const beforeSave = calls;
      await button("Save defaults for Lynn").click();
      await page.getByText("Saved for future runs.").waitFor();
      await page
        .locator(".orgInspector")
        .getByText(/No confirmed CLI delivery/)
        .waitFor();
      assert.equal(calls, beforeSave);
      await check();
      await page
        .getByText("Responsibilities & personality", { exact: true })
        .press("Enter");
      const voice = page.getByLabel("How Lynn communicates");
      await voice.fill("Keep it brief. Include one practical example.");
      await check();
      await button("Save profile").click();
      await page.getByText("Profile saved for Lynn.").waitFor();
      await button("Message").click();
      await page.getByRole("log", { name: "Conversation with Lynn" }).waitFor();
      assert.equal(await page.locator("[name=model]").count(), 0);
      assert.equal(calls, 0);
      await page.getByLabel("Message", { exact: true }).fill("hi");
      await button("Send").click();
      await page.getByText(/Hi! I’m Lynn\./).waitFor();
      assert.equal(calls, 0);
      await page.getByLabel("Message", { exact: true }).fill("Any ideas?");
      await button("Send").click();
      await page.getByText("We should try cake.").waitFor();
      await check();
      await page
        .getByLabel("Message", { exact: true })
        .fill("Draft a customer question.");
      await page.getByText("Tasks & team", { exact: true }).click();
      await button("Assign work").click();
      await page.getByText("Return updates to your chat with Lynn").waitFor();
      await page.getByText(/^Model, effort and priority/).click();
      await page.getByLabel("Model", { exact: true }).selectOption("default");
      await page
        .getByLabel("Reasoning effort", { exact: true })
        .selectOption("high");
      await page
        .getByLabel("Queue priority", { exact: true })
        .selectOption("low");
      await page
        .getByText("Choose separately for planning, drafting and review")
        .click();
      await page
        .getByLabel("Review model", { exact: true })
        .selectOption("default");
      await page
        .getByLabel("Review effort", { exact: true })
        .selectOption("medium");
      await page
        .getByLabel("Review priority", { exact: true })
        .selectOption("urgent");
      await check();
      for (const field of [
        page.getByLabel("Project goal"),
        page.getByLabel("Review model", { exact: true }),
        page.getByLabel("Review effort", { exact: true }),
        page.getByLabel("Review priority", { exact: true }),
      ]) {
        const rect = await field.boundingBox();
        assert.ok(
          rect && rect.width >= 142,
          "Unusable project field at " + width + "px",
        );
      }
      await button("Start project").click();
      await page
        .getByText("Ready for the bakery.", { exact: true })
        .first()
        .waitFor({ timeout: 11000 });
      await check();
      await page.getByText(/Run history · 100 reported tokens/).click();
      await page.getByText("Draft · Lynn", { exact: true }).waitFor();
      const mix = page.getByLabel("Token breakdown", {exact:true});
      await mix.getByText(/82 input .*46 cached.*18 output/).waitFor();
      await mix.screenshot({path:".data/token-mix-"+width+".png"});
      const attempt=page.locator(".trail .modelAttempts").first();
      await attempt.locator("summary").press("Enter");
      await attempt.getByText("Codex · Simulation").waitFor();
      await attempt.getByText("50 tokens",{exact:true}).waitFor();
      await check();
      await attempt.screenshot({path:".data/attempt-"+width+".png"});
      await attempt.locator("summary").press("Enter");
      const activity = page.locator(".projectHistory");
      await activity.locator(":scope > summary").press("Enter");
      await button("Draft versions (1)").click();
      await activity.locator(".historyStep > summary").press("Enter");
      await activity.getByText("Read-only snapshot").waitFor();
      await activity.getByText("Technical details").press("Enter");
      await activity.getByText(/Draft SHA-256/).waitFor();
      await check();
      await activity.getByText("Technical details").press("Enter");
      await activity.getByText("Which cake flavor do you like?").waitFor();
      await check();
      if (process.env.COS_CAPTURE)
        await page
          .locator(".projectActivity")
          .screenshot({ path: process.env.COS_CAPTURE + "-" + width + ".png" });
      await button("Decisions").click();
      await page.getByText("Review and accept").click();
      await button("Accept internal result").click();
      await button("Accept internal result").waitFor({ state: "detached" });
      await button("Work").click();
      await page.locator(".workMain .reviewOwner .projectState").filter({hasText:/^Complete/}).waitFor();
      await page.locator(".workMain .reviewOwner").getByText("Office manager",{exact:true}).waitFor();
      await page.getByText("Acceptance record").waitFor();
      await page.reload();
      assert.equal(new URL(page.url()).pathname, "/workspace/studio/work");
      await page.getByText("Acceptance record").waitFor();
      await page.getByText(/Back to chat with Lynn/).click();
      await page.getByText("Any ideas?").waitFor();
      const returned = page.locator(".threadWork");
      await returned.getByText(/Accepted for internal use/).waitFor();
      await returned.getByText("View accepted work").click();
      await returned.getByText("Which cake flavor do you like?").waitFor();
      await check();
      assert.equal(calls, 3);
      await returned.screenshot({ path: ".data/return-" + width + ".png" });
      await page.reload();
      await returned.getByText(/Accepted for internal use/).waitFor();
      assert.equal(await returned.locator("article").count(), 1);
      await returned.getByText(/Open in Work/).click();
      await page.getByText("Acceptance record").waitFor();
      await button("Inbox").click();
      await page.getByText("Any ideas?").waitFor();
      await button("Headquarters").click();
      await page
        .locator(".hqTabs")
        .getByRole("button", { name: "Activity" })
        .click();
      await page
        .locator(".hqHistory > strong")
        .filter({ hasText: "Draft a customer question." })
        .waitFor();
      assert.equal(await page.locator(".hqHistory > strong").count(), 1);
      await page.getByText(/Complete · 2 of/).waitFor();
      const timeline=page.locator(".hqTimeline > summary");
      assert.equal(await timeline.count(),1);
      assert.equal(await page.locator(".hqEvent:visible").count(),0);
      const updates=await page.locator(".hqEvent").count();
      assert(updates>2);
      assert((await timeline.innerText()).includes(updates+" updates"));
      await timeline.press("Space");
      assert.equal(await page.locator(".hqEvent:visible").count(),updates);
      await timeline.press("Enter");
      assert.equal(await page.locator(".hqEvent:visible").count(),0);
      await timeline.press("Enter");
      assert.equal(calls,3);
      await page
        .locator(".hqEvent summary")
        .filter({ hasText: "Draft · Lynn" })
        .press("Enter");
      await page
        .locator(".hqEvent[open]")
        .getByText("Which cake flavor do you like?")
        .waitFor();
      await page.locator(".hqEvent[open]").getByText(/Run receipt.*50 tokens/).waitFor();
      await check();
      if (process.env.COS_CAPTURE)
        await page
          .locator(".hqScroll")
          .first()
          .screenshot({
            path: process.env.COS_CAPTURE + "-feed-" + width + ".png",
          });
      await page
        .locator(".hqTabs")
        .getByRole("button", { name: "Chat" })
        .click();
      await page
        .locator(".hqDesk textarea")
        .first()
        .fill("Find best person to research a website");
      await page.getByText(/Team lookup · No AI runs/).waitFor();
      await page
        .locator(".hqDesk")
        .getByRole("button", { name: "Send", exact: true })
        .click();
      await page.getByText(/No work has started/).waitFor();
      await page.locator(".hqDesk").getByText("Turn into work").last().click();
      await page.getByText(/Describe the result instead/).waitFor();
      await check();
      await page.locator(".chatProposal").getByText("Cancel").click();
      assert.equal(calls, 3);
      assert.deepEqual(routing, ["medium urgent", "high low", "medium urgent"]);
      await page.getByRole("button", { name: /Talk to Lynn/ }).click();
      await page
        .getByLabel("Message Lynn", { exact: true })
        .fill("Unsent and private");
      const fixture = new Runner(db);
      const lynn = fixture.team
        .get("studio")
        .employees.find((e) => e.name === "Lynn")!;
      const board = new Projects(new Conversations(fixture));
      db.db
        .prepare("INSERT OR REPLACE INTO holds VALUES('codex',?)")
        .run(Date.now() + 3600000);
      saveProfile(fixture,"studio",{
        person:"studio-researcher",version:0,remit:width===1060?"Never research seasonal menus":"Research seasonal menus",voice:"Brief and specific"
      });
      board.start("studio", {
        employee: lynn.id,
        goal: "Research seasonal menus",
        id: randomUUID(),
        limit: 5,
        due: "",
        recall: false,
      });
      await button("Team").click();
      await button("Inspect Lynn").click();
      const insert = db.db.prepare(
        "INSERT INTO dialogue VALUES(?,?,?,?,?,?,?)",
      );
      for (let i = 0; i < 32; i++)
        insert.run(
          "studio",
          randomUUID(),
          lynn.id,
          "Private draft " + i,
          "Answer " + i,
          "Answered",
          Date.now(),
        );
      await departure.getByText("Retire", { exact: true }).click();
      await departure.getByText("Research seasonal menus").waitFor();
      await departure.getByText(/Automatic check-ins stop/).waitFor();
      await departure.getByText("Confirm retirement").click();
      await page
        .getByText(/Retired/)
        .first()
        .waitFor();
      await button("Inspect Maya Chen").waitFor();
      assert.equal(await button("Inspect Lynn").count(), 0);
      await page
        .locator(".job")
        .filter({ hasText: "Lynn" })
        .getByText("View chat & unfinished work")
        .click();
      const archive = page.locator(".formerChat");
      await archive.getByText("Answer 31", { exact: true }).waitFor();
      await archive.getByText("Unsent draft · copy only").click();
      await archive.getByText("Unsent and private").waitFor();
      assert.equal(await archive.locator("article").count(), 30);
      assert.equal(await archive.locator("textarea,form").count(), 0);
      await archive.getByText("Earlier messages").click();
      await archive.getByText("Answer 0", { exact: true }).waitFor();
      assert.equal(await archive.locator("article").count(), 34);
      await archive.getByText("Any ideas?", { exact: true }).waitFor();
      await archive.getByText(/Hi! I’m Lynn/).waitFor();
      await check();
      await page.reload();
      await archive
        .getByText("Research seasonal menus", { exact: false })
        .first()
        .waitFor();
      await page.screenshot({ path: ".data/former-" + width + ".png" });
      assert.equal(await archive.getByText("Unsent and private").count(), 0);
      await archive.getByRole("button", { name: /Research seasonal menus/ }).click();
      const worker = page.getByLabel("Choose next specialist");
      assert.equal(await worker.inputValue(), "");
      await button("Compare specialists").click();
      const pick=page.locator(".replacementChoices li button").first();
      if(width===1060) await page.getByText(/No clear match for this task/).waitFor();
      else await pick.waitFor();
      assert.equal(await worker.inputValue(), "");
      await page.locator(".replacementChoices").scrollIntoViewIfNeeded();
      await page.screenshot({path:".data/replacement-"+width+".png"});
      if(width===1060) await worker.selectOption("studio-researcher");
      else await pick.click();
      assert.equal(await worker.inputValue(),"studio-researcher");
      assert.ok(board.list("studio")[0].handoffRequired);
      await page.getByLabel("Project feedback").fill("Use seasonal produce");
      await check();
      await button("Hand off work").click();
      const handoverBrief=page.getByRole("region",{name:"Handover summary"});
      await handoverBrief.locator("summary").press("Enter");
      assert(await handoverBrief.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await page.locator("dialog.impactReview").screenshot({path:".data/handover-"+width+".png"});
      await page.locator("dialog.impactReview .btn").click();
      await button("Hand off work").waitFor({ state: "detached" });
      assert.equal(board.list("studio")[0].actor, "studio-researcher");
      await page.goBack();
      await archive.getByText("Answer 31", { exact: true }).waitFor();
      assert.equal(await archive.locator(".formerHandoffs").count(), 0);
      await button("Active inbox").click();
      await page.locator(".chatHeader").waitFor();
      assert(
        !(await page.locator(".workspace").innerText()).includes(
          "Private draft 31",
        ),
      );
      await page
        .locator(".wsList summary")
        .filter({ hasText: /Retired/ })
        .first()
        .click();
      await page
        .locator(".wsList details button")
        .filter({ hasText: "Lynn" })
        .click();
      await archive.getByText("Answer 31", { exact: true }).waitFor();
      assert.equal(calls, 3);
      assert.deepEqual(errors, []);
      console.log(
        "Team, chat, project, decision, persistence passed at",
        width,
      );
      await page.close();
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }
} finally {
  await browser.close();
}
