import { Routines } from "../../../server/operations/routines.ts";
import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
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
    throw Error("offline");
  },
);
const runner = new Runner(lab);
for (let i = 3; i <= 50; i++)
  runner.team.apply("studio", {
    kind: "ownerHire",
    name: "Person " + i,
    specialty: "Design",
    role: "Researcher",
  });
server.listen(0, "127.0.0.1");
await once(server, "listening");
const browser = await chromium.launch({ channel: "chrome" });
try {
  const a = server.address();
  assert(a && typeof a === "object");
  for (const width of [1440, 375]) {
    const p = await browser.newPage({
      viewport: { width, height: 920 },
      reducedMotion: "reduce",
    });
    const errors: string[] = [];
    p.on("pageerror", (err) => errors.push(err.message));
    p.setDefaultTimeout(4500);
    await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    const button = (name: string) =>
      p.getByRole("button", { name, exact: true });
    const fit = async () =>
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        "overflow " + width,
      );
    await p.goto("http://127.0.0.1:" + a.port + "/#office");
    await p.locator(".mapFrame").waitFor();
    await p.getByLabel("Company", { exact: true }).selectOption("studio");
    await button("Floor 5").click();
    const map = p.locator(".panOffice");
    const readCenter = () =>
      map.evaluate((stage) => {
        return {
          x: (stage.scrollLeft + stage.clientWidth / 2) / stage.scrollWidth,
          y: (stage.scrollTop + stage.clientHeight / 2) / stage.scrollHeight,
        };
      });
    const waitForCenter = async (center: { x: number; y: number }) =>
      p.waitForFunction(({ x, y }) => {
        const stage = document.querySelector<HTMLElement>(".panOffice");
        return stage &&
          Math.abs((stage.scrollLeft + stage.clientWidth / 2) / stage.scrollWidth - x) < 0.01 &&
          Math.abs((stage.scrollTop + stage.clientHeight / 2) / stage.scrollHeight - y) < 0.01;
      }, center);
    const zoom = (percent: number) => button("Reset zoom · " + percent + "%");
    await button("All rooms").click();
    for (let i = 0; i < 4; i++) await button("Zoom in").click();
    await zoom(200).waitFor();
    await waitForCenter({ x: 0.5, y: 0.5 });
    await map.scrollIntoViewIfNeeded();
    const stage = await map.boundingBox();
    assert(stage);
    await p.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
    await p.mouse.down();
    await p.mouse.move(stage.x + stage.width / 4, stage.y + stage.height / 4, { steps: 5 });
    await p.mouse.up();
    const panned = await readCenter();
    assert(panned.x > 0.55, "map pans at viewport width " + width);
    await button("Focus").click();
    await map.waitFor({ state: "hidden" });
    await button("Living Office").click();
    await zoom(200).waitFor();
    await waitForCenter(panned);
    await button("Floors").click();
    await button("Zoom in").click();
    await button("Departments").click();
    await zoom(100).waitFor();
    assert.equal(await map.evaluate(node => node.scrollTop), 0);
    await button("All rooms").click();
    await zoom(200).waitFor();
    await waitForCenter(panned);
    await button("Floor 4").click();
    await zoom(100).waitFor();
    await button("Floor 5").click();
    await zoom(200).waitFor();
    await waitForCenter(panned);
    await p.reload();
    await zoom(200).waitFor();
    await waitForCenter(panned);
    await p.setViewportSize({ width: width === 375 ? 420 : 1320, height: 880 });
    await waitForCenter(panned);
    await p.setViewportSize({ width, height: 920 });
    await waitForCenter(panned);
    await button("Operations view").click();
    await map.waitFor({ state: "hidden" });
    await button("Living Office").click();
    await zoom(200).waitFor();
    await waitForCenter(panned);
    await map.screenshot({ path: ".data/map-return-" + width + ".png" });
    await zoom(200).click();
    await zoom(100).waitFor();
    await waitForCenter({ x: 0.5, y: 0.5 });
    await button("Floors").click();
    await fit();
    const finder = p.getByLabel("Find anyone");
    const match = p.locator("[data-office-match]");
    const original = p.url();
    await finder.fill("Not an employee");
    await finder.press("Enter");
    assert(await finder.evaluate(el => el === document.activeElement));
    await finder.fill("Person");
    await finder.press("ArrowDown");
    assert(await match.first().evaluate(el => el === document.activeElement));
    await p.keyboard.press("ArrowDown");
    assert(await match.nth(1).evaluate(el => el === document.activeElement));
    await p.keyboard.press("ArrowUp");
    assert(await match.nth(0).evaluate(el => el === document.activeElement));
    await p.keyboard.press("Escape");
    assert.equal(await finder.inputValue(),"");
    assert(await finder.evaluate(el => el === document.activeElement));
    assert.equal(p.url(), original);
    await finder.fill("Person 50");
    await p.locator('.officeSearchStatus').filter({hasText:"1 person found"}).waitFor({state:"attached"});
    await finder.press("Enter");
    assert(await match.first().evaluate(el => el === document.activeElement));
    assert.equal(p.url(), original);
    await p.keyboard.press("Enter");
    await p.locator(".focusLayout .hqPerson strong").filter({hasText:"Person 50"}).waitFor();
    const box = p.locator(".hqDesk textarea").first();
    await box.fill("Unsent draft");
    await finder.fill("Person 40");
    await finder.press("ArrowDown");
    await p.keyboard.press("Escape");
    assert.equal(await box.inputValue(), "Unsent draft");
    if (process.env.COMPANYOS_CAPTURE)
      await p.screenshot({ path: ".data/focus-" + width + ".png" });
    await fit();
    await button("Operations view").click();
    await p.locator(".viewRow").filter({ hasText: "Person 50" }).waitFor();
    assert.equal(await p.locator(".viewRow").count(), 4);
    assert.equal(await p.locator(".deptColumns").count(), 1);
    await button("Show conversation").press("Enter");
    await box.waitFor();
    assert.equal(await box.inputValue(), "Unsent draft");
    await button("Hide conversation").press("Enter");
    await p.locator(".hqDesk").waitFor({ state: "hidden" });
    await button("Show 46 more").press("Enter");
    await p.locator(".viewRow button:focus").waitFor();
    assert.equal(await p.locator(".viewRow").count(), 50);
    if (process.env.COMPANYOS_CAPTURE)
      await p.screenshot({ path: ".data/operations-" + width + ".png" });
    await fit();
    await button("Living Office").click();
    await button("Focus").click();
    assert.equal(await box.inputValue(), "Unsent draft");
    await button("Activity").click();
    const linked = p.url();
    assert.match(linked, /panel=activity&floor=5&view=focus/);
    assert(!linked.includes("Unsent"));
    await p.reload();
    await p
      .locator(".hqPerson strong")
      .filter({ hasText: "Person 50" })
      .waitFor();
    await p
      .locator(".hqTabs [aria-pressed=true]")
      .filter({ hasText: "Activity" })
      .waitFor();
    await p.goBack();
    await p
      .locator(".hqTabs [aria-pressed=true]")
      .filter({ hasText: "Chat" })
      .waitFor();
    await p.goForward();
    await p.waitForURL(linked);
    await button("Living Office").click();
    await p.reload();
    await p
      .locator(".floorPicker [aria-pressed=true]")
      .filter({ hasText: "Floor 5" })
      .waitFor();
    await button("Focus").click();
    await button("Chat").click();
    await button("Open full inbox").click();
    await p.waitForURL(/inbox\?person=/);
    await p.reload();
    await p
      .locator(".wsList [aria-pressed=true]")
      .filter({ hasText: "Person 50" })
      .waitFor();
    await p.goBack();
    await p
      .locator(".hqPerson strong")
      .filter({ hasText: "Person 50" })
      .waitFor();
    await button("Run controls").click();
    let conflict = true;
    await p.route("**/api/holds", async (route) => {
      if (conflict && route.request().method() === "POST") {
        conflict = false;
        await route.fulfill({ status: 409, body: "Refresh controls." });
      } else await route.continue();
    });
    await button("Pause this company").click();
    await p.getByText("Refresh controls.", { exact: true }).waitFor();
    await button("Pause this company").click();
    await button("Resume this company").waitFor();
    assert.equal(runner.holds.state("studio").held, true);
    p.once("dialog", (d) => d.accept());
    await button("Resume this company").click();
    await button("Pause this company").waitFor();
    await button("Close").click();
    assert.equal(runner.holds.state("studio").held, false);
    await p.reload();
    assert.equal(await p.getByLabel("Company", { exact: true }).inputValue(),"studio");
    await p.locator(".focusLayout .hqPerson strong").filter({hasText:"Person 50"}).waitFor();
    if (width === 375) {
      const schedules = new Routines(runner),
        person = "studio-researcher";
      schedules.act("studio", {
        kind: "routine",
        person,
        op: "draft",
        revision: 0,
        rule: { zone: "UTC", time: "09:00", days: [1] },
      });
      schedules.act("studio", {
        kind: "routine",
        person,
        op: "once",
        revision: 1,
      });
      runner.team.apply("studio", { kind: "retire", employee: person });
    }
    await button("Manage team").first().click();
    if (width === 375) {
      const queue = p.locator(".reportQueue");
      await queue.locator(":scope > summary").click();
      await button("Archive former employee schedule").click();
      await queue.getByText("Former employee · Archived").waitFor();
      await queue.locator("details summary").click();
      await button("Mark reviewed").click();
      await queue.getByText(/0 awaiting review/).waitFor();
      await fit();
    }
    await button("Add department").click();
    await p.getByLabel("Department name").fill("Studio " + width);
    await button("Create department").click();
    await p.getByText("Studio " + width + " · 0", { exact: true }).waitFor();
    await fit();
    await button("Extensions").click();
    await p.getByRole("button",{name:"Review permissions",exact:true}).click();
    const intake = p.locator("section.panel").filter({
      has: p.getByRole("heading", { name: "Intake review", exact: true }),
    });
    await intake.getByRole("button",{name:"Test offline"}).click();
    await intake.getByRole("button", { name: /Install for/ }).click();
    await p
      .getByLabel("Assign Intake review to")
      .selectOption({ label: "Person 49" });
    await button("Assign checklist").click();
    await button("Revoke checklist for Person 49").waitFor();
    await fit();
    let prompt = "";
    p.once("dialog", async (d) => {
      prompt = d.message();
      await d.dismiss();
    });
    await intake.getByRole("button", { name: "Remove grant" }).click();
    assert.match(prompt, /Person 49/);
    await button("Revoke checklist for Person 49").click();
    await button("Revoke checklist for Person 49").waitFor({ state: "hidden" });
    await intake.getByLabel("Keep a copy",{exact:false}).check();
    p.once("dialog",async d=>{prompt=d.message();await d.accept()});
    await intake.getByRole("button", { name: "Remove grant" }).click();
    assert.match(prompt,/Keep this version/);
    await intake.waitFor({state:"hidden"});
    const audit=p.locator("details").filter({has:p.locator("summary").filter({hasText:"Removal history"})}).last();
    await audit.locator("summary").press("Enter");
    await audit.getByRole("listitem").first().getByText("Copy kept for export").waitFor();
    p.once("dialog",d=>d.dismiss());
    await button("Delete saved copy").click();
    await button("Delete saved copy").waitFor();
    p.once("dialog",d=>d.accept());
    await button("Delete saved copy").click();
    await audit.getByRole("listitem").first().getByText("Saved copy deleted").waitFor();
    await audit.screenshot({path:".data/ext-removal-"+width+".png"});
    await fit();
    await p.getByRole("button",{name:"Review permissions",exact:true}).click();
    await intake.getByRole("button", { name: /Install for/ }).waitFor();
    await button("Portfolio").click();
    await p.getByText("Start from a company template", { exact: true }).click();
    await button("Preview team").click();
    await fit();
    if (width === 1440) {
      await button("Create paused company").click();
      await p.getByText(/Juniper Studio created with AI runs paused/).waitFor();
    }
    assert.deepEqual(errors, []);
    await p.close();
    console.log(width, "modes, holds, import OK");
  }
  assert.equal(calls, 0);
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
