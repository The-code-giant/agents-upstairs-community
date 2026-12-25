import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { serve } from "../../../server/http";
import { Lab } from "../../../server/lab";
import { OfficeService } from "../../../server/operations/officeService";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { workPath } from "../../../src/projects/workLinks";
const b = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const invoke = async () => {
      calls++;
      return { status: "ok" as const, text: "Unexpected", tokens: 1 };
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
    const runner = new Runner(lab, invoke);
    const desk = new OfficeService(new Conversations(runner));
    const office = "studio",
      employee = "studio-researcher";
    for (let i = 0; i < 2; i++)
      desk.start(office, {
        id: randomUUID(),
        goal: "Launch review",
        due: "",
        employee,
        limit: 6,
        recall: false,
      });
    const [other, project] = desk.list(office);
    const first = project.tickets[0];
    first.accepted = true;
    first.output = "Checked first scope";
    desk.log(project, employee, "First thread only", "draft");
    // Represent the manager's review step before the follow-up assignment.
    project.actor = project.manager;
    project.state = "Review";
    desk.assign(
      office,
      project,
      { task: "Compare site wording", criteria: "Cite two examples", employee },
      project.manager,
    );
    const second = project.tickets[1];
    desk.log(project, "Owner", "Keep it concise", "comment");
    desk.save(office, project);
    runner.holds.change(office, true, 0);
    const initial = desk.list(office);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const base = "http://127.0.0.1:" + addr.port;
    const href = workPath(office, project.id, second.id);
    const errors: string[] = [];
    const p = await b.newPage({
      viewport: { width, height: 920 },
    });
    await p.addInitScript(`(()=>{
      let value="";
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async (s)=>{value=s},readText:async()=>value}});
    })()`);
    p.setDefaultTimeout(6000);
    p.on("pageerror", (e) => errors.push(e.message));
    const btn = (name: string) => p.getByRole("button", { name, exact: true });
    const card = p.locator("#ticket-" + second.id);
    async function verify(count = 2) {
      await p.waitForURL(base + href);
      await p.locator("#ticket-" + second.id + ":focus").waitFor();
      await card.locator("details.taskThread[open]").waitFor();
      assert.equal(await card.locator(".historyStep").count(), count);
      const summary = card.locator(".taskHandoff dd");
      assert.equal(await summary.nth(0).innerText(), "Maya Chen");
      assert.equal(await summary.nth(1).innerText(), "No date set");
      assert.equal(await summary.nth(2).innerText(), "No draft yet");
      assert.equal(
        await summary.nth(3).innerText(),
        count === 3 ? "Canceled" : "AI runs paused by owner.",
      );
      assert(!(await card.textContent())?.includes("First thread only"));
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
    }
    try {
      await p.goto(base + href);
      await btn("Unlock").waitFor();
      assert.equal(await p.locator("#goalProject,.workUnavailable").count(), 0);
      const use = p.getByText("First time? Use owner key", { exact: true });
      if (await use.isVisible()) await use.click();
      await p.getByLabel("Owner key", { exact: true }).fill("fixture");
      await btn("Unlock").click();
      await verify();
      const index=p.locator("#workIndex");
      const active=index.getByRole("button",{name:/Inspect task 2/});
      assert.equal(await active.getAttribute("aria-pressed"),"true");
      await btn("Back to tasks").press("Enter");
      assert(await active.evaluate(node=>node===document.activeElement));
      await p.screenshot({path:".data/work-split-"+width+".png"});
      const left=await index.boundingBox(),right=await card.boundingBox();
      assert(left&&right);
      if(width>=1440)assert(right.x>=left.x+left.width);
      if(width===375)assert(right.y>left.y+left.height);
      const divider=p.getByRole("separator",{name:"Task list width"});
      if(width===1440){
        await divider.press("End");
        assert.equal(await divider.getAttribute("aria-valuenow"),"60");
        await divider.press("ArrowLeft");
        assert.equal(await divider.getAttribute("aria-valuenow"),"59");
        const box=await divider.boundingBox();
        assert(box);
        await p.mouse.move(box.x+box.width/2,300);
        await p.mouse.down();
        await p.mouse.move(box.x-90,300,{steps:6});
        await p.mouse.up();
        const saved=Number(await divider.getAttribute("aria-valuenow"));
        assert(saved>=45&&saved<59);
        await p.reload();
        await verify();
        assert.equal(Number(await divider.getAttribute("aria-valuenow")),saved);
        await divider.press("Enter");
        assert.equal(await divider.getAttribute("aria-valuenow"),"55");
      }else assert.equal(await divider.count(),0);
      await p.getByLabel("Find a project").fill("absent-value");
      await btn("Clear search").press("Enter");
      await p.getByRole("button",{name:"Filter & sort"}).press("Enter");
      await p.getByLabel("Filter tasks").fill("absent-value");
      await btn("Clear filter").press("Enter");
      await index.getByLabel("Sort tasks").selectOption("Owner");
      await btn("Board").press("Enter");
      await index.locator(".workLanes").waitFor();
      await btn("Timeline").press("Enter");
      await index.locator(".eventRail li").first().waitFor();
      await btn("List").press("Enter");
      await active.press("Enter");
      await verify();
      const feedback=p.getByLabel("Project feedback");
      await feedback.fill("Review the source");
      await p.locator(".projectPicker button[aria-pressed=false]").first().press("Enter");
      await p.waitForURL(base+workPath(office,other.id));
      assert.equal(await feedback.inputValue(),"");
      await feedback.fill("Other project only");
      await p.goBack();
      await verify();
      assert.equal(await feedback.inputValue(),"Review the source");
      assert.deepEqual(desk.list(office), initial);
      desk.save(office,project);
      const before = desk.list(office);
      const reuse=btn("Use note on this revision");
      await reuse.waitFor({timeout:14000});
      assert(await btn("Add note").isDisabled());
      assert.equal(await feedback.inputValue(),"Review the source");
      await reuse.press("Enter");
      assert(await btn("Add note").isEnabled());
      assert.equal(await feedback.inputValue(),"Review the source");
      assert.deepEqual(desk.list(office), before);
      await p.reload();
      await verify();
      const trail=p.locator(".trail > summary");
      await trail.press("Enter");
      await p.getByText("No model attempts recorded yet.").waitFor();
      await trail.press("Enter");
      await card.locator(".historyStep summary").last().press("Enter");
      await card.getByText("Keep it concise").waitFor();
      await card.screenshot({ path: ".data/task-link-" + width + ".png" });
      await card.getByRole("button", { name: "Copy task link" }).click();
      await card.getByText("Link copied").waitFor();
      assert.equal(
        await p.evaluate(() => navigator.clipboard.readText()),
        base + href,
      );
      await card.locator(".taskThread > summary").click();
      await card.locator(".historyStep").first().waitFor({ state: "detached" });
      await card.getByText("Previous task").click();
      await p.locator("#ticket-" + first.id + ":focus").waitFor();
      await p.goBack();
      await verify();
      await p.goForward();
      await p.locator("#ticket-" + first.id + ":focus").waitFor();
      await p.goBack();
      await verify();
      await p.reload();
      await verify();
      for (const page of ["inbox", "office"]) {
        await p.goto(base + "/workspace/studio/" + page);
        if (page === "inbox")
          await p.getByText("Tasks & team", { exact: true }).click();
        else await btn("Tasks").click();
        const list = p
          .locator(".relatedTasks")
          .filter({ hasText: "Compare site wording" });
        await list.locator("summary").press("Enter");
        await list.screenshot({
          path: ".data/related-" + page + "-" + width + ".png",
        });
        const link = list.getByRole("link", { name: /Compare site wording/ });
        assert.equal(await link.getAttribute("href"), href);
        await link.press("Enter");
        await verify();
      }
      for (const path of [
        workPath("cloud", project.id, second.id),
        workPath(office, other.id, second.id),
        workPath(office, randomUUID()),
        workPath(office) + "?ticket=" + first.id,
        href + "&ticket=" + first.id,
        href + "&project=" + other.id,
        workPath(office) + "?project=bad",
      ]) {
        await p.goto(base + path);
        await p.locator(".workUnavailable").waitFor();
        assert.equal(
          await p.locator("#goalProject,.wsList,.taskThread").count(),
          0,
        );
      }
      await btn("Browse Work").click();
      await p.locator("#goalProject").waitFor();
      assert.deepEqual(desk.list(office), before);
      project.queuedRevisions = project.tickets.splice(1);
      project.actor = first.employee;
      desk.save(office, project);
      await p.goto(base + href);
      await p.getByText("Waiting for an earlier revision").waitFor();
      assert.equal(await p.locator("#goalProject").count(), 0);
      project.tickets.push(project.queuedRevisions.shift()!);
      desk.save(office, project);
      await p.reload();
      await verify();
      await p.evaluate(() =>
        Object.defineProperty(navigator, "clipboard", {
          value: undefined,
          configurable: true,
        }),
      );
      await card.getByRole("button", { name: "Copy task link" }).click();
      assert.equal(
        await card.getByLabel("Local address").inputValue(),
        base + href,
      );
      desk.change(office, {
        id: project.id,
        revision: project.revision,
        op: "cancel",
      });
      await p.goto(base + href);
      await verify(3);
      await card
        .locator("summary")
        .filter({ hasText: /Canceled/ })
        .waitFor();
      await p.goto(base + "/workspace/studio/inbox");
      await p.getByText("Tasks & team", { exact: true }).click();
      await p.getByText(/Past projects · 1/).click();
      await p
        .locator(".relatedTasks")
        .filter({ hasText: "Compare site wording" })
        .locator("summary")
        .click();
      await p.getByRole("link", { name: /Compare site wording/ }).click();
      await verify(3);
      const pane = p.getByRole("region", { name: "Project chat" });
      await p.locator(".projectToggle button").first().press("Enter");
      await pane.getByText(/Paused. Resume/).waitFor();
      runner.holds.change(office, false, runner.holds.current(office).revision);
      await btn("Refresh chat").click();
      await btn("Project status · No AI").click();
      await pane.getByText("Project status", { exact: true }).waitFor();
      const input = pane.getByRole("textbox");
      await input.fill("hi");
      await pane.getByRole("button", { name: "Send", exact: true }).click();
      await pane.getByText(/Hi! I/).waitFor();
      const grip = p.getByRole("separator", { name: "Project chat width" });
      if (width > 1000) {
        await grip.press("ArrowLeft");
        assert.equal(await grip.getAttribute("aria-valuenow"), "370");
        assert(await grip.evaluate((el) => document.activeElement === el));
        const rect = (await grip.boundingBox())!;
        await p.mouse.move(rect.x + 8, rect.y + 15);
        await p.mouse.down();
        await p.mouse.move(rect.x - 12, rect.y + 15);
        await p.mouse.up();
        assert.equal(await grip.getAttribute("aria-valuenow"), "390");
        await btn("Move chat left").click();
      } else assert(!(await grip.isVisible()));
      await input.fill("never carry across");
      await p.locator(".wsList button[aria-pressed=false]").first().click();
      async function openCompact() {
        if (width > 1000) return;
        await p.locator(".projectToggle button[aria-expanded=false]").waitFor();
        assert.equal(await pane.count(), 0);
        await p.locator(".projectToggle button").first().click();
      }
      await p.waitForURL(base + workPath(office, other.id));
      await openCompact();
      await pane.getByText(new RegExp(other.id.slice(0, 8))).waitFor();
      await pane.getByText(/Advice here/).waitFor();
      assert.equal(await input.inputValue(), "");
      assert.equal(await pane.getByText(/Hi! I/).count(), 0);
      await p.goBack();
      await p.waitForURL(base + href);
      await openCompact();
      await pane.getByText(/Hi! I/).waitFor();
      await p.reload();
      await openCompact();
      await pane.getByText(/Hi! I/).waitFor();
      if (width > 1000) {
        assert.equal(await grip.getAttribute("aria-valuenow"), "390");
        await btn("Move chat right").waitFor();
      }
      await p
        .locator(".projectToggle")
        .evaluate((el) => el.scrollIntoView({ block: "start" }));
      await p.screenshot({ path: ".data/pane-" + width + ".png" });
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      assert(await pane.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await btn("Close project chat").click();
      await p.reload();
      await p.locator(".projectToggle").waitFor();
      assert.equal(await pane.count(), 0);
      assert.equal(calls, 0);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "unlock, exact trace, task thread, copy, back/forward, refresh, Inbox, Office, unavailable, canceled and no inference passed",
      );
    } finally {
      await p.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await b.close();
}
