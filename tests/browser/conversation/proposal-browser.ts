import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
const brief = "Draft a content plan for our first week. Compare two channels and give the team one concrete next step. Include the original constraints and keep the recommendation internal.";
const draft = [
  "## Outreach draft",
  "**Subject:** A first look at next week",
  "Hi [Name],\nWould a short planning session help?",
  "Compare the article and podcast.",
  "- Start with the *article*.\n- Summarize it in the podcast.",
  "### Next step",
  "1. Check the draft.\n2. Ask for approval.",
  "> Internal draft only.",
  "| Format | Owner |\n| --- | --- |\n| Article | Editor |",
  "Use `draft.md`.",
  "```md\n## Literal heading\n```",
  "[Sample link](https://example.invalid/brief) ![Example](https://example.invalid/image.png)",
  '<img src="https://example.invalid/hidden.png">',
  "x".repeat(120),
].join("\n\n");
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const saved = width === 375
      ? JSON.stringify({ action: "deliver", returnedDraft: draft })
      : draft;
    const lab = new Lab(":memory:");
    const prompts: string[] = [],
      errors: string[] = [];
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
          tokens: 6,
          text:
            prompts.length === 1
              ? saved
              : JSON.stringify({
                  action: "finish",
                  reason: "Both channels included",
                }),
        };
      },
    );
    lab.db
      .prepare("INSERT OR REPLACE INTO limit_controls VALUES(?,0,1)")
      .run("studio");
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(8000);
    const attempted: string[] = [];
    await page.route("https://example.invalid/**", route => {
      attempted.push(route.request().url());
      return route.abort();
    });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const goal = page.getByLabel("What should the team deliver?");
    const done = page.getByLabel("What counts as done?");
    const card = page.locator(".chatProposal");
    let workflowChecks=0;
    page.on("request",req=>{ if(req.url().endsWith("/workflows"))workflowChecks++ });
    try {
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/manager",
      );
      const composer = page.getByLabel("Message", { exact: true });
      await composer.fill("Keep my thought");
      assert.equal(workflowChecks,0);
      const views=page.getByRole("group",{name:"Manager views"});
      const tab=(name:string)=>views.getByRole("button",{name,exact:true});
      await tab("Tasks & team").press("Enter");
      await button("Assign work").waitFor();
      assert.equal(workflowChecks,0);
      await page.goBack();
      assert.equal(await composer.inputValue(),"Keep my thought");
      await tab("Workflows").press("Enter");
      await page.getByLabel("Manager goal").waitFor();
      assert(workflowChecks>0);
      await page.reload();
      await page.getByLabel("Manager goal").waitFor();
      assert.equal(await tab("Workflows").getAttribute("aria-pressed"),"true");
      await tab("Chat").press("Enter");
      await composer.waitFor();
      assert(await views.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await composer.fill("");
      await button("Plan a task").click();
      assert.equal(await goal.inputValue(), "");
      assert(await button("Approve and start").isDisabled());
      await button("Cancel").click();
      await composer.fill("Who can research a website?");
      await button("Send").click();
      await button("Turn into work").waitFor();
      await composer.fill("Who is on my team?");
      await button("Send").click();
      await button("Turn into work").nth(1).waitFor();
      await button("Turn into work").nth(1).click();
      assert.equal(await goal.inputValue(), "Who is on my team?");
      assert.equal(await button("Turn into work").count(), 0);
      await done.fill("Do not carry this into another assignment");
      // Exercise a forced message change even though the normal UI hides other actions.
      await page
        .locator(".thread .messageAction")
        .filter({ hasText: "Turn into work" })
        .first()
        .evaluate((el) => (el as HTMLButtonElement).click());
      assert.equal(await goal.inputValue(), "Who can research a website?");
      assert.doesNotMatch(await done.inputValue(), /Do not carry/);
      await button("Cancel").click();
      await composer.fill("Keep this unsent");
      await button("Turn into work").first().press("Enter");
      assert(await button("Approve and start").isDisabled());
      assert(await goal.evaluate((el) => el === document.activeElement));
      await goal.press("Escape");
      assert.equal(await composer.inputValue(), "Keep this unsent");
      await button("Turn into work").first().click();
      const estimate=page.getByRole("group",{name:"Run estimate"});
      await estimate.getByRole("button",{name:"Set limit to 7 runs"}).press("Enter");
      assert.equal(await page.getByLabel("Max Codex runs").inputValue(),"7");
      assert.equal(prompts.length,0);
      await estimate.screenshot({path:".data/estimate-chat-"+width+".png"});
      await goal.fill("Who should audit Q4 PDF?");
      await page
        .getByLabel("First assignment")
        .selectOption("studio-researcher");
      assert(await button("Approve and start").isDisabled());
      await goal.fill(brief);
      await done.fill("Compare two channels");
      await page.getByLabel("Target date").fill("2030-06-17");
      await page.getByLabel("Max Codex runs").selectOption("3");
      assert.equal(prompts.length, 0);
      assert.equal(
        lab.db.prepare("SELECT COUNT(*) n FROM projects").get()?.n,
        0,
      );
      assert(
        await card.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 &&
            document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      const route = card.locator(".briefRoute");
      await route.getByText(/drafts → .* reviews/).waitFor();
      await route.getByText(/Office limits off/).waitFor();
      await route.getByText(/Up to 3 runs/).waitFor();
      await route.screenshot({path:".data/route-"+width+".png"});
      const fileChoice=card.locator(".privateDoc > summary");
      await fileChoice.press("Enter");
      await card.getByLabel("Private document").setInputFiles({
        name:"note.md", mimeType:"text/markdown",buffer:Buffer.from("OMIT_THIS_NOTE")
      });
      const consent=card.getByLabel(/Allow Maya Chen to use line/);
      await consent.waitFor();
      assert.equal(await estimate.count(),0);
      assert(await button("Approve and start").isDisabled());
      await consent.press("Space");
      await route.getByText(/drafts → You review privately/).waitFor();
      assert(await button("Approve and start").isEnabled());
      await button("Remove document").click();
      await route.getByText(/drafts → .* reviews/).waitFor();
      await fileChoice.press("Enter");
      assert.equal(prompts.length,0);
      await card.evaluate((el) => (el.scrollTop = 0));
      await card.screenshot({ path: ".data/brief-" + width + ".png" });
      await page.route("**/api/studio/desk", (route) =>
        route.request().method() === "POST" ? route.abort() : route.continue(),
      );
      await button("Approve and start").press("Enter");
      await page.getByText(/Couldn’t confirm this assignment/).waitFor();
      assert.equal(prompts.length, 0);
      assert.equal(await done.inputValue(), "Compare two channels");
      await page.unroute("**/api/studio/desk");
      await button("Approve and start").press("Enter");
      await page.getByText(/Ready for your review/).waitFor();
      assert.equal(await composer.inputValue(), "Keep this unsent");
      assert.equal(prompts.length, 2);
      for (const p of prompts) {
        assert.match(p, /Compare two channels/);
        assert.doesNotMatch(p, /Keep this unsent|Who can research|OMIT_THIS_NOTE/);
      }
      const beforeReview = page.url();
      const reviewDialog = page.getByRole("dialog",{name:"Project review"});
      await button("Review here").press("Enter");
      await reviewDialog.getByText("Compare the article and podcast.").waitFor();
      await reviewDialog.getByText("Both channels included").waitFor();
      const full = reviewDialog.getByText("Full brief", {exact: true});
      await full.press("Enter");
      assert.equal(await reviewDialog.locator(".resultTools details p").textContent(), brief);
      await full.press("Enter");
      const result = reviewDialog.locator(".resultDraft");
      await result.getByRole("heading", { name: "Outreach draft" }).waitFor();
      assert.equal(await result.locator("strong").first().innerText(), "Subject:");
      assert.equal(await result.locator("ul li").count(), 2);
      assert.equal(await result.locator("ol li").count(), 2);
      assert.equal(await result.locator("table td").count(), 2);
      assert.equal(await result.locator("pre code").innerText(), "## Literal heading");
      assert.equal(await result.locator("a, img, script, iframe").count(), 0);
      assert((await result.innerText()).includes("https://example.invalid/brief"));
      assert.deepEqual(attempted, []);
      assert(await reviewDialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await reviewDialog.evaluate(el => { el.scrollTop = 0; });
      await reviewDialog.screenshot({path:".data/readable-review-" + width + ".png"});
      const mode = reviewDialog.getByRole("button", { name: "Original text" });
      await mode.press("Enter");
      assert.equal(await result.locator(".resultOriginal").textContent(), saved);
      await mode.press("Space");
      await result.getByRole("heading", { name: "Outreach draft" }).waitFor();
      assert(!await button("Accept internal result").count());
      await page.keyboard.press("Escape");
      await page.locator(".readResult:focus").waitFor();
      assert.equal(await composer.inputValue(),"Keep this unsent");
      await button("Review here").press("Enter");
      await button("Review and accept").press("Enter");
      await reviewDialog.locator('[tabindex="-1"]:focus').waitFor();
      await page.keyboard.press("Escape");
      await reviewDialog.locator(".reviewStart:focus").waitFor();
      await button("Review and accept").press("Enter");
      assert(await reviewDialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await page.screenshot({path:".data/chat-review-"+width+".png"});
      let saves=0;
      await page.route("**/api/studio/desk",route=>{
        const req=route.request();
        if(req.method()==="POST" && req.postDataJSON().op==="accept"){
          saves++;
          return route.abort();
        }
        return route.continue();
      });
      await button("Accept internal result").click();
      await reviewDialog.getByRole("alert").waitFor();
      assert.equal(await button("Accept internal result").count(),0);
      await button("Check status").click();
      await button("Review and accept").waitFor();
      assert.equal(saves,1);
      await page.unroute("**/api/studio/desk");
      await button("Review and accept").click();
      if(width===375) {
        // Server commits, but the network drops before the owner gets the receipt.
        await page.route("**/api/studio/desk",async route=>{
          const req=route.request();
          if(req.method()==="POST" && req.postDataJSON().op==="accept"){
            saves++;
            const response=await route.fetch();
            assert.equal(response.status(),200);
            return route.abort();
          }
          return route.continue();
        });
      }
      await button("Accept internal result").click();
      if(width===375) {
        await reviewDialog.getByRole("alert").waitFor();
        await button("Check status").click();
        assert.equal(saves,2);
        await page.unroute("**/api/studio/desk");
      }
      await reviewDialog.getByText(/Accepted for internal use/).waitFor();
      await button("Close project review").click();
      assert.equal(page.url(),beforeReview);
      assert.equal(await composer.inputValue(),"Keep this unsent");
      assert.equal(prompts.length,2);
      assert.equal(await page.locator(".exchange").filter({hasText:"Compare the article and podcast."}).count(),0);
      await page.reload();
      await page.getByText(/Done when · Compare two channels/).waitFor();
      await page.getByText(/Accepted for internal use/).waitFor();
      await button("Open in Work ↗").click();
      await page.getByText(/Done when · Compare two channels/).waitFor();
      await page.getByText(/Target 2030-06-17/).waitFor();
      assert.equal(
        lab.db.prepare("SELECT COUNT(*) n FROM projects").get()?.n,
        1,
      );
      lab.db.prepare("UPDATE limit_controls SET enabled=1 WHERE office=?").run("studio");
      lab.db.prepare("INSERT OR REPLACE INTO office_caps(office,attempts) VALUES(?,3)").run("studio");
      await page.goto("http://127.0.0.1:"+addr.port+"/workspace/studio/manager");
      await composer.fill("Draft a site audit plan");
      await button("Plan a task").click();
      await route.getByText(/1 run fits now.*handoff/).waitFor();
      await page.getByLabel("Review the plan first").check();
      await route.getByText(/plans → You approve/).waitFor();
      assert.doesNotMatch(await route.innerText(),/handoff/);
      await button("Cancel").click();
      assert.equal(prompts.length,2);
      lab.db.prepare("UPDATE office_caps SET attempts=2 WHERE office=?").run("studio");
      await page.reload();
      await composer.fill("Draft a site audit plan");
      await button("Plan a task").click();
      await route.getByText(/Next capacity check/).waitFor();
      await button("Cancel").click();
      assert.equal(prompts.length,2);
      lab.db
        .prepare(
          "INSERT OR REPLACE INTO office_caps(office,attempts) VALUES(?,0)",
        )
        .run("studio");
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/manager",
      );
      await composer.fill("Draft a site audit plan");
      await button("Plan a task").click();
      assert.equal(await goal.inputValue(), "Draft a site audit plan");
      await page.getByText(/Queued work may start/).waitFor();
      await route.getByText(/No restart time confirmed/).waitFor();
      await button("Approve and queue").click();
      await page.getByText(/Work from this chat · 2/).waitFor();
      assert.equal(prompts.length, 2);
      assert.equal(
        lab.db.prepare("SELECT COUNT(*) n FROM projects").get()?.n,
        2,
      );
      assert.deepEqual(errors, []);
      console.log(
        width,
        "zero-cost lookup, cancel, confirmation, two calls, criteria, date and return passed",
      );
    } catch (e) {
      console.log(
        prompts.length,
        (await page.locator("body").innerText()).slice(-650),
      );
      throw e;
    } finally {
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
