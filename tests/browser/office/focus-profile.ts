import { auditWork } from "../shared/workAccess";
import { readFileSync } from "node:fs";
import { OfficeService } from "../../../server/operations/officeService";
import { Conversations } from "../../../server/conversation/conversations";
import { Registry, readSkill } from "../../../server/extensions/extensions";
import { randomUUID } from "node:crypto";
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

const id = "studio-researcher";
const reg = new Registry(lab.db, runner.team);
const spec = readSkill(
  "---\nname: evidence-check\ndescription: Verify evidence\n---\nInspect the evidence.",
);
reg.apply("studio", { kind: "install", spec, employee: id });
const desk = new OfficeService(new Conversations(runner));
lab.db.prepare("INSERT INTO prior_usage VALUES(?,46288)").run(Date.now());
const fullBrief = [
  "Review website traffic.",
  "Use the March report to describe changes in visits since February. Put the biggest change first, explain what to check next, and flag any gaps in the report.",
  "Use only the figures supplied by the owner. Keep the findings internal and do not publish or contact anyone.",
].join(" ");
desk.start("studio", {
  employee: id,
  id: randomUUID(),
  goal: fullBrief,
  due: "",
  limit: 4,
  recall: false,
  success: "Explain the source and highlight changes",
});
const current = desk.list("studio")[0];
desk.askOwner(
  "studio",
  current,
  "Could you share the March report?",
  "2026-03",
);
desk.save("studio", current);
server.listen(0, "127.0.0.1");
await once(server, "listening");
const browser = await chromium.launch({ channel: "chrome" });
try {
  const addr = server.address();
  assert(addr && typeof addr === "object");
  for (const width of [1440, 1060, 375]) {
    const p = await browser.newPage({
      viewport: { width, height: 880 },
      reducedMotion: "reduce",
    });
    p.setDefaultTimeout(6000);
    const errors: string[] = [];
    p.on("pageerror", (err) => errors.push(err.message));
    const button = (name: string) =>
      p.getByRole("button", { name, exact: true });
    await p.addInitScript({
      content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
    });
    await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));

    await p.goto(
      "http://127.0.0.1:" +
        addr.port +
        "/workspace/studio/office?view=focus&person=" +
        id,
    );
    const box = p.getByLabel("Message Maya Chen", { exact: true });
    await box.fill("Keep this message");
    const facts = p.locator(".focusFacts");
    async function profile() {
      if (width === 1440 && !(await facts.isVisible())) {
        await button("View profile").press("Enter");
      }
      await facts.waitFor();
    }
    if(width===1440){
      await p.locator(".focusScene").waitFor();
      const scene=await p.locator(".focusScene").boundingBox();
      const work=await p.locator(".focusTasks").boundingBox();
      const composer=await box.boundingBox();
      assert(scene && work && composer && work.x>=scene.x+scene.width && composer.y>scene.y+scene.height && composer.x<work.x);
      await p.screenshot({path:".data/focus-conversation-1440.png"});
    }
    await profile();
    await p.screenshot({ path: ".data/focus-desk-" + width + ".png" });
    const toggle = async (text: string) =>
      facts.locator("summary").filter({ hasText: text }).press("Enter");
    const writes: string[] = [];
    const watch = (r: import("playwright-core").Request) => {
      if (r.method() !== "GET") writes.push(r.url());
    };
    p.on("request", watch);
    for (const [area, link, part, selector] of [
      [
        "Skills & tests",
        "Manage skills",
        "skills",
        "[data-profile=skills] summary",
      ],
      ["Access", "Review extension access", "access", ".personalAccess h3"],
      [
        "Schedule",
        "Manage heartbeat",
        "heartbeat",
        "[data-profile=heartbeat] summary",
      ],
      ["Schedule", "Manage reports", "reports", ".reportSchedule summary"],
      ["", "Settings", "settings", ".runPick:not(.characterProfile) summary"],
    ]) {
      await profile();
      if (area) await toggle(area);
      await facts
        .getByRole("button", { name: link, exact: true })
        .press("Enter");
      const focus = p.locator(".orgInspector[open] " + selector + ":focus");
      await focus.waitFor();
      assert.equal(new URL(p.url()).searchParams.get("person"), id);
      assert.equal(new URL(p.url()).searchParams.get("section"), part);
      await p.locator(".linkedEmployee").getByText("Maya Chen").waitFor();
      if (part === "settings") {
        await button("Return to unsent message").waitFor();
        await p.locator(".orgInspector").getByLabel("Queue priority").waitFor();
        await p.screenshot({ path: ".data/linked-settings-" + width + ".png" });
        await auditWork(p, width, "Settings panel", errors);
      }
      assert(
        await focus.evaluate(
          (el) =>
            el.getBoundingClientRect().top >= 48 &&
            el.getBoundingClientRect().bottom <= innerHeight,
        ),
      );
      await p.goBack();
      await box.waitFor();
      assert.equal(await box.inputValue(), "Keep this message");
    }
    await profile();
    await facts
      .getByRole("button", { name: "Settings", exact: true })
      .press("Enter");
    await button("Return to unsent message").press("Enter");
    await p.locator(".inboxPerson h2").getByText("Maya Chen").waitFor();
    assert.equal(
      await p.getByLabel("Message", { exact: true }).inputValue(),
      "Keep this message",
    );
    await p.goBack();
    await p
      .locator(".orgInspector .runPick:not(.characterProfile) summary:focus")
      .waitFor();
    await p.goBack();
    await box.waitFor();
    p.off("request", watch);
    assert.deepEqual(writes, []);
    await profile();
    await toggle("Skills & tests");
    await facts.getByText(/No verified checklist/).waitFor();
    await toggle("Access");
    await facts.getByText(/No expiry recorded/).waitFor();
    await toggle("Performance");
    await facts.getByText(/No verified accepted work/).waitFor();
    await toggle("Schedule");
    await facts.getByText(/Heartbeat off/).waitFor();
    await toggle("Memory");
    await facts.getByText(/No personal notes/).waitFor();
    await button("Processing details").press("Enter");
    await p
      .getByRole("region", { name: "Chat processing" })
      .getByText(/No confirmed CLI/)
      .waitFor();
    await p.keyboard.press("Escape");
    if (width === 1440) {
      await button("Hide profile").press("Enter");
      await p.locator(".focusScene").waitFor();
      const rail = p.locator(".focusTasks");
      await rail.getByRole("heading", { name: "Review website traffic.", exact: true }).waitFor();
      const resizer = p.getByRole("separator", {
        name: "Resize office and chat",
      });
      const initial = await resizer.getAttribute("aria-valuenow");
      await resizer.press("ArrowRight");
      assert.notEqual(initial, await resizer.getAttribute("aria-valuenow"));
      await rail.getByText("Choose report").click();
      await p.locator(".ownerAnswer").waitFor();
      const panel = p.locator(".requestPanel");
      const sideBySide = async () => {
        const chat = await box.boundingBox();
        const review = await panel.boundingBox();
        assert(chat && review && review.x >= chat.x + chat.width && review.width >= 320, JSON.stringify({chat,review}));
        assert(await p.getByRole("log").isVisible());
        assert.equal(await box.inputValue(), "Keep this message");
        assert.equal(await rail.isVisible(), false);
      };
      await sideBySide();
      p.on("request", watch);
      await p.getByLabel("Private document").setInputFiles({
        name: "traffic.txt", mimeType:"text/plain",
        buffer: Buffer.from("Month: 2026-03\nMonth,Visits\n2026-02,1000\n2026-03,1240"),
      });
      const pending = p.getByText("Selected by you · Not shared");
      await pending.waitFor();
      await button("View profile").press("Enter");
      await pending.waitFor();
      await sideBySide();
      await button("Hide profile").press("Enter");
      await pending.waitFor();
      await sideBySide();
      assert(await button("View profile").evaluate(el=>document.activeElement===el));
      await p.getByRole("figure",{name:"Local monthly comparison"}).waitFor();
      const chart=p.locator(".localPreview figure");
      assert(await chart.evaluate(el=>el.getBoundingClientRect().bottom<=el.closest(".requestPanel")!.getBoundingClientRect().bottom));
      assert(await button("Review sharing").evaluate(el=>el.getBoundingClientRect().bottom<=el.closest(".requestPanel")!.getBoundingClientRect().bottom));
      await p.screenshot({path: ".data/focus-review-1440.png"});
      await p.getByLabel("Through line").fill("3");
      assert.equal(await chart.count(),0);
      await p.getByLabel("Through line").fill("4");
      await chart.waitFor();
      await p.setViewportSize({width:1060,height:920});
      await rail.waitFor({state:"detached"});
      assert(!await box.isVisible());
      await pending.waitFor();
      await p.setViewportSize({width:1440,height:920});
      await rail.waitFor({state:"attached"});
      await sideBySide();
      await pending.waitFor();
      await button("Decide later").click();
      p.off("request", watch);
      assert.deepEqual(writes, []);
      await rail.waitFor();
    } else assert.equal(await p.locator(".focusTasks").count(), 0);
    assert.equal(await box.inputValue(), "Keep this message");
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    await p.locator(".hqStrip button").first().click();
    await p.getByLabel("Message Office manager", { exact: true }).waitFor();
    await profile();
    await toggle("Access");
    await facts.getByText(/No active extension grants/).waitFor();
    assert.doesNotMatch(await facts.innerText(), /No expiry recorded/);
    await p.goto(
      "http://127.0.0.1:" + addr.port + "/workspace/studio/inbox?person=" + id,
    );
    const composer = p.getByLabel("Message", { exact: true });
    await composer.fill("Maya only");
    const person = p.locator(".wsList button[aria-pressed=true]");
    await person.press("ArrowLeft");
    await p.keyboard.press("Enter");
    await p.locator(".inboxPerson h2").getByText("Office manager").waitFor();
    assert.equal(await composer.inputValue(), "");
    await person.press("ArrowRight");
    await p.keyboard.press("Enter");
    await p.locator(".inboxPerson h2").getByText("Maya Chen").waitFor();
    assert.equal(await composer.inputValue(), "Maya only");
    await button("Processing details").press("Enter");
    await p.getByRole("region", { name: "Chat processing" }).waitFor();
    await p.keyboard.press("Escape");
    if (width === 375) {
      await button("Profile panel").press("Enter");
      await profile();
    await toggle("Skills & tests");
      await facts.getByText(/No verified checklist/).waitFor();
      await button("Tasks panel").press("Enter");
    }
    await p
      .locator(".inboxDesk .focusTasks h3")
      .getByText("Review website traffic")
      .waitFor();
    const assignment = p.locator(".inboxDesk .focusTasks");
    const briefToggle = assignment.locator("summary", { hasText: "Full brief" });
    const title = assignment.locator("h3");
    assert.equal(await title.textContent(), "Review website traffic.");
    assert(await title.evaluate(el => el.clientHeight <= 3 * parseFloat(getComputedStyle(el).lineHeight) + 1));
    const original = assignment.locator("details p");
    assert(!await original.isVisible());
    await briefToggle.press("Enter");
    assert(await original.isVisible());
    assert.equal(await original.textContent(), fullBrief);
    assert(await assignment.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await briefToggle.press("Space");
    assert(!await original.isVisible());
    await p.screenshot({ path: ".data/inbox-assignment-" + width + ".png" });
    await p.locator(".focusTasks").getByText("Choose report").press("Enter");
    await p.locator(".ownerAnswer").waitFor();
    await button("Decide later").press("Enter");
    assert(await p.locator(".requestBar").evaluate(el => el === document.activeElement));
    assert.equal(await composer.inputValue(), "Maya only");
    assert(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    if (width === 375) await button("Tasks panel").press("Enter");
    await person.press("ArrowLeft");
    await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    assert.match(await p.locator(".wsList button:focus").innerText(), /Office manager/);
    await p.keyboard.press("Enter");
    await p.locator(".inboxPerson h2").getByText("Office manager").waitFor();
    if (width !== 375) {
      await p
        .locator(".inboxViews button")
        .getByText("Living Office")
        .press("Enter");
      await p.waitForURL(/office.*view=living/);
      assert.equal(
        new URL(p.url()).searchParams.get("person"),
        "studio-manager",
      );
    }
    const team =
      "http://127.0.0.1:" + addr.port + "/workspace/studio/team?person=" + id;
    await p.goto(team + "&section=settings");
    await p.reload();
    await p.locator(".runPick:not(.characterProfile) summary:focus").waitFor();
    assert.equal(await button("Return to unsent message").count(), 0);
    for (const address of [
      team + "&section=unknown",
      team + "&section=skills&section=settings",
      team.replace(id, "missing") + "&section=skills",
    ]) {
      await p.goto(address);
      await p.getByText(/This teammate is unavailable/).waitFor();
      assert.equal(await p.locator(".orgInspector[open]").count(), 0);
    }
    assert.deepEqual(errors, []);
    await p.close();
    console.log(
      width,
      "profile, unknown outcomes, processing, handoff and access isolation passed",
    );
  }
  assert.equal(calls, 0);
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
