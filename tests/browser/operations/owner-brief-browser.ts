import { sampleWorkflow } from "../../fixtures/workflowFixture.ts";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { localDay } from "../../../server/operations/companyGoals.ts";
import { prospects } from "../../../plugins/prospects/prospects.ts";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const host = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        calls++;
        return { status: "error" };
      },
    );
    const desk = new OfficeService(new Conversations(new Runner(lab)));
    const { h } = await sampleWorkflow(lab);
    const held = h.manager.plan("studio", "manager", "Check orders for review");
    h.manager.enqueue(held);
    lab.db
      .prepare(
        "UPDATE missions SET body=json_set(body,'$.state','Needs reassignment') WHERE id=?",
      )
      .run(held.id);

    const routine = { kind: "routine", person: "studio-manager" };
    desk.routines.act("studio", {
      ...routine,
      op: "draft",
      revision: 0,
      rule: { zone: "UTC", days: [5], time: "16:00" },
    });
    desk.routines.act("studio", { ...routine, op: "once", revision: 1 });
    const add = lab.db.prepare(
      "INSERT INTO report_receipts(office,person,revision,slot,created,report,reviewed) VALUES(?,?,1,NULL,1,?,0)",
    );
    for (let i = 1; i <= 5; i++)
      add.run("studio", "retired", "Private receipt " + i);
    add.run("cloud", "retired", "Outside company");

    const id = randomUUID();
    desk.companyGoals.act("studio", {
      op: "create",
      id,
      title: "Private goal",
      unit: "Leads",
      baseline: 1,
      target: 2,
      review: localDay(),
      owner: "studio-manager",
    });
    lab.db
      .prepare("INSERT INTO employee_checks VALUES(?,?,1,0,0,?,?)")
      .run(
        "studio",
        "studio-researcher",
        Date.now(),
        "Review before restarting",
      );
    prospects(lab.db, "studio", { kind: "enable" });
    for (const history of ["clear", "replied"]) {
      const domain = history + ".invalid";
      prospects(lab.db, "studio", {
        kind: "assess",
        candidate: {
          domain,
          history,
          profile: "Private prospect",
          signal: "New product",
          role: "Owner",
          observed: new Date().toISOString().slice(0, 10),
          source: "https://" + domain,
          verified: true,
          matches: true,
        },
      });
    }
    await new Promise<void>((r) => host.listen(0, "127.0.0.1", r));
    const a = host.address();
    assert(a && typeof a !== "string");
    const base = "http://127.0.0.1:" + a.port;
    const p = await browser.newPage({ viewport: { width, height: 920 } });
    const errors: string[] = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (!r.url().startsWith(base + "/")) errors.push(r.url());
    });
    p.setDefaultTimeout(5500);
    try {
      await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
      await p.goto(base + "/workspace/studio/manager");
      const input = p.getByLabel("Message", { exact: true });
      await input.fill("What’s scheduled?");
      await p.getByText(/Team reports and heartbeats/).waitFor();
      await input.press("Enter");
      const duties = p.getByRole("region", { name: "Employee schedule links" });
      const check = duties.getByRole("button", {
        name: /Heartbeat.*Review missed checks/,
      });
      await check.waitFor();
      assert.doesNotMatch(
        await duties.innerText(),
        /private|invalid|studio-researcher/i,
      );
      assert(await duties.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await check.focus();
      await p.screenshot({ path: ".data/chat-duties-" + width + ".png" });
      await check.press("Enter");
      await p.waitForURL(
        (url) =>
          url.pathname.endsWith("/automations") &&
          url.searchParams.get("review") === "heartbeat" &&
          url.searchParams.get("person") === "studio-researcher",
      );
      await p.locator(".heartbeatReview").waitFor();
      await p.goBack();
      await input.fill("What should I do next?");
      await input.press("Enter");
      const card = p.getByRole("region", { name: "Other company reviews" });
      const action = (name: RegExp) => card.getByRole("button", { name });
      await action(/Sales replies.*1/).waitFor();
      assert.doesNotMatch(await card.innerText(), /private|invalid/i);
      assert(
        !JSON.stringify(desk.c.history("studio", "studio-manager")).includes(
          "Sales replies",
        ),
      );
      assert(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await card.screenshot({ path: ".data/manager-brief-" + width + ".png" });
      await action(/Assignments needing help.*1/).press("Enter");
      const staffing = p.getByRole("region", {
        name: "Staffing recovery queue",
      });
      await staffing.getByLabel("Replacement").selectOption({ index: 1 });
      await staffing.getByRole("button", { name: "Resume…" }).press("Enter");
      await staffing.getByText(/may use AI/).waitFor();
      await staffing.screenshot({
        path: ".data/staffing-review-" + width + ".png",
      });
      assert(
        await staffing.evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
      );
      lab.db
        .prepare(
          "UPDATE missions SET body=json_set(body,'$.objective','New brief') WHERE id=?",
        )
        .run(held.id);
      await staffing.getByText("Confirm resume").press("Enter");
      await staffing.getByRole("alert").waitFor();
      await staffing.getByRole("button", { name: "Refresh" }).press("Enter");
      await staffing.getByText("New brief").waitFor();
      await staffing.getByRole("button", { name: "Stop…" }).press("Enter");
      await staffing.getByText("Confirm stop").press("Enter");
      await staffing.getByText(/No blocked workflows/).waitFor();
      await p.goBack();
      await action(/Reports to read.*6/).press("Enter");
      const reports = p.getByRole("region", { name: "Reports to read" });
      const summaries = reports.locator("summary");
      await summaries.first().waitFor();
      assert.equal(await summaries.count(), 5);
      assert.match(await summaries.first().innerText(), /Private receipt 1/);
      const filter = reports.getByLabel("Filter reports by employee");
      await filter.selectOption("studio-manager");
      assert.equal(await summaries.count(), 1);
      await reports.getByText("Show all (6)").press("Enter");
      await reports.getByText("Show more reports").press("Enter");
      await summaries.last().press("Enter");
      await reports.getByText(/Saved rule/).waitFor();
      await summaries.first().press("Enter");
      assert.doesNotMatch(await reports.innerText(), /Outside company/);
      await reports.screenshot({
        path: ".data/report-inbox-" + width + ".png",
      });
      assert(await reports.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await filter.selectOption("studio-manager");
      await reports
        .getByRole("button", { name: "Mark reviewed" })
        .press("Enter");
      await reports.getByText("No open reports for this employee.").waitFor();
      assert.equal(await summaries.count(), 0);
      assert.equal(await filter.inputValue(), "studio-manager");
      assert.match(
        await filter.locator("option:checked").innerText(),
        /\(0\)$/,
      );
      assert(
        await reports
          .locator(".reportHeading")
          .evaluate((e) => e === document.activeElement),
      );
      await reports.getByText("Show all (5)").press("Enter");
      for (let i = 1; i < 6; i++) {
        const first = summaries.first();
        if (
          !(await first.evaluate((e) => e.parentElement?.hasAttribute("open")))
        )
          await first.press("Enter");
        await reports
          .getByRole("button", { name: "Mark reviewed" })
          .first()
          .press("Enter");
        await reports
          .getByRole("button", { name: "Reports to read · " + (5 - i) + " −" })
          .waitFor();
      }
      await reports.getByText(/No reports waiting/).waitFor();
      assert.equal(desk.routines.pendingCount("cloud"), 1);
      await p.goBack();
      await action(/Workflow reviews.*1/).press("Enter");
      assert.equal(desk.routines.pendingCount("studio"), 0);

      const queue = p.getByRole("region", { name: "Workflow reviews" });
      await queue.locator("summary").first().press("Enter");
      await queue.getByText("Check stock", { exact: true }).first().waitFor();
      assert(await queue.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await queue.screenshot({
        path: ".data/workflow-review-" + width + ".png",
      });
      const accept = queue.getByRole("button", { name: "Accept only" });
      lab.db.exec("UPDATE missions SET body=json_set(body,'$.version',100)");
      await accept.first().press("Enter");
      await queue.getByRole("alert").waitFor();
      await queue.getByRole("button", { name: "Refresh" }).press("Enter");
      await queue.locator("summary").first().press("Enter");
      await accept.first().press("Enter");
      await queue.getByText("Decision saved.").waitFor();
      await queue.locator("summary").first().press("Enter");
      await queue
        .getByRole("button", {
          name: width === 375 ? "Reject" : "Accept and save lesson",
        })
        .press("Enter");
      await queue.getByText("No workflow results need review.").waitFor();
      const n = lab.db
        .prepare(
          "SELECT count(*) n FROM work WHERE office='studio' AND json_extract(body,'$.lessonApproved')=1",
        )
        .get()?.n;
      assert.equal(n, width === 375 ? 0 : 1);
      await p.goBack();
      await action(/Sales replies/).waitFor();
      for (const [label, filter] of [
        [/Sales replies/, "Replies"],
        [/Sales fit checks/, "Decisions"],
      ] as const) {
        await action(label).press("Enter");
        assert.equal(await p.getByLabel("Sales view").inputValue(), filter);
        await p.goBack();
      }
      await action(/Goals to review.*1/).press("Enter");
      assert.equal(
        await p.getByLabel("Company goal", { exact: true }).inputValue(),
        id,
      );
      await p.goBack();
      await action(/Goals to review.*1/).waitFor();
      lab.db.exec("DELETE FROM company_goals WHERE office='studio'");
      await action(/Goals to review/).press("Enter");
      await p.getByText("No company goals need review now.").waitFor();
      await p.goBack();
      await action(/Missed checks.*1/).press("Enter");
      await p
        .locator(".scheduleReviews button")
        .filter({ hasText: /Review heartbeat/ })
        .press("Enter");
      await p.waitForURL(
        (url) =>
          url.pathname.endsWith("/automations") &&
          url.searchParams.get("person") === "studio-researcher" &&
          url.searchParams.get("review") === "heartbeat",
      );
      await p.locator(".needsReview").waitFor();
      await p.goBack();
      await p.goBack();
      await action(/Missed checks.*1/).waitFor();
      lab.db.exec("DELETE FROM employee_checks WHERE office='studio'");
      await action(/Missed checks/).press("Enter");
      await p.getByText("No missed checks need review now.").waitFor();
      await p.goBack();
      await action(/Sales replies/).waitFor();
      await p.route("**/owner-brief", (r) => r.fulfill({ status: 503 }), {
        times: 1,
      });
      await action(/Refresh/).press("Enter");
      await card.getByRole("alert").waitFor();
      assert.equal(await action(/Sales replies/).count(), 0);
      prospects(lab.db, "studio", { kind: "disable" });
      await action(/Refresh/).press("Enter");
      await card.getByText("Sales research is off.").waitFor();
      assert.equal(await action(/Sales replies/).count(), 0);
      assert.equal(calls, 0);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "local manager summary, sales filters, goals, cleared check, outage and revocation passed",
      );
    } finally {
      await p.close();
      await host.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
