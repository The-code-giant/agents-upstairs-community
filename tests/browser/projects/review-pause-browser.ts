import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { serve } from "../../../server/http";
import { Lab } from "../../../server/lab";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const mode of ['feedback','duplicate','manual'])
    for (const width of [1440, 375]) {
      const duplicate=mode==="duplicate";
      const revision = JSON.stringify({
        action: "deliver",
        returnedDraft: "# Shipping update\n\nShips on Thursday\n\n## Next steps\n\n1. Confirm the date.\n2. Check the address.",
      }, null, 2).replace("\\n2.", "\n2.");
      const lab = new Lab(":memory:"),
        prompts: string[] = [];
      const responses = [
        "Unclear date",
        JSON.stringify({ action: "revise", reason: "Name the delivery day." }),
        revision,
        JSON.stringify({
          action: "revise",
          reason: "Verify Thursday with the owner.",
        }),
        "Ships on Friday",
        JSON.stringify({ action: "finish", reason: "Date verified" }),
      ];
      if (mode==="feedback") responses.splice(2,2);
      if (duplicate) responses.splice(2, 2, "Unclear date");
      const server = serve(
        lab,
        "fixture",
        "dist",
        undefined,
        undefined,
        undefined,
        async (_, p) => {
          prompts.push(p);
          return { status: "ok", tokens: 5, usage:{input:4, output:1,cachedInput:2,cacheRead:0,cacheCreation:0}, text: responses.shift() };
        },
      );
      lab.db
        .prepare("INSERT OR REPLACE INTO limit_controls VALUES(?,0,1)")
        .run("studio");
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      try {
        const addr = server.address();
        assert(addr && typeof addr !== "string");
        const page = await browser.newPage({
          viewport: { width, height: 920 },
        });
        page.setDefaultTimeout(6500);
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.addInitScript(() =>
          sessionStorage.setItem("owner", "fixture"),
        );
        await page.goto(
          "http://127.0.0.1:" + addr.port + "/workspace/studio/work",
        );
        await page.getByLabel("Project goal").fill("Confirm delivery day");
        await page.getByLabel("Who starts?").selectOption("studio-researcher");
        await page.getByLabel("Maximum Codex runs").selectOption(mode==="feedback"?"2":"5");
        await page.getByRole("button", { name: "Start project" }).click();
        const stop = page.getByRole("group", { name: "Review feedback" });
        await stop.waitFor({ timeout: 14000 });
        const correction=stop.getByRole("button",{name:/Review correction/});
        if(mode==="feedback"){
          await page.reload();
          await correction.waitFor();
          const inboxUrl = "http://127.0.0.1:" + addr.port + "/workspace/studio/inbox";
          await page.goto(inboxUrl);
          await page.getByText("Tasks & team", { exact: true }).click();
          const managerCard = page.locator(".personProject").filter({
            hasText: "Review correction · +2 runs",
          });
          await managerCard
            .getByRole("button", { name: /Confirm delivery day/ })
            .press("Enter");
          await page.locator(".reviewStop:focus").waitFor();
          await stop.getByRole("button", { name: "Open manager chat" }).press("Enter");
          const chat = page.getByRole("region", { name: "Project chat" });
          await chat.locator("textarea:focus").waitFor();
          await chat.getByRole("button", { name: "Project status · No AI" }).press("Enter");
          await chat.getByText(/Waiting for your approval/).waitFor();
          assert.doesNotMatch(await chat.innerText(), /Unclear date|Name the delivery day/);
          await page.screenshot({ path: ".data/unified-" + width + ".png" });
          await chat.getByRole("button", { name: /Review correction/ }).press("Enter");
          await page.locator(".reviewStop:focus").waitFor();
          assert.equal(prompts.length, 2);
          const dialog=page.locator("dialog.impactReview");
          await correction.press("Enter");
          const submit=dialog.getByRole("button",{name:"Confirm revision"});
          await dialog.getByText("Name the delivery day.",{exact:true}).waitFor();
          assert(await submit.isDisabled());
          await dialog.getByRole("button",{name:"Go back"}).click();
          assert.equal(prompts.length,2);
          await correction.click();
          await dialog.getByRole("checkbox").check();
          if(width===1440){
            await page.route("**/api/studio/desk",async route=>{
              const response=await route.fetch();
              const data=await response.json();
              delete data.projects[0].managerCorrection;
              await route.fulfill({response,json:data});
            });
            await dialog.getByRole("alert").waitFor({timeout:26000});
            assert(await submit.isDisabled());
            assert.equal(prompts.length,2);
            await page.unroute("**/api/studio/desk");
            await page.reload();
            await correction.click();
            await dialog.getByRole("checkbox").check();
          }
          await page.screenshot({path:".data/feedback-confirm-"+width+".png"});
          assert(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
          await submit.click();
          await page.getByText("Date verified",{exact:true}).first().waitFor({timeout:14000});
          assert.equal(prompts.length,4);
          assert.match(prompts[2],/Name the delivery day/);
          assert.match(prompts[2],/Unclear date/);
          await page.goto(inboxUrl);
          await page.getByText("Tasks & team", { exact: true }).click();
          await page.locator(".personProject")
            .filter({ hasText: "Confirm delivery day" })
            .first()
            .waitFor();
          assert.equal(await managerCard.count(), 0);
          assert.equal(prompts.length, 4);
          assert.deepEqual(errors,[]);
          await page.close();
          console.log(width,"first review, decline, exact approval and correction passed");
          continue;
        }
        assert.equal(await correction.count(),0);
        if (duplicate) {
          await stop.getByText(/Draft unchanged/).waitFor();
          assert.equal(await stop.locator(".managerEscalation").count(), 0);
          await stop.getByText("Name the delivery day.").waitFor();
          await page.reload();
          await stop.waitFor();
          assert.equal(prompts.length, 3);
          assert(
            await stop.evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
          );
          await stop.screenshot({ path: ".data/unchanged-" + width + ".png" });
          const form = page.locator("form").filter({ has: stop });
          await form
            .getByLabel("Project feedback")
            .fill("Owner confirms Friday");
          await form
            .getByRole("button", { name: "Authorize revision" })
            .press("Enter");
          await page.locator("dialog.impactReview .btn").click();
          await page
            .getByText("Date verified", { exact: true })
            .first()
            .waitFor({ timeout: 14000 });
          assert.equal(prompts.length, 5);
          assert.deepEqual(errors, []);
          await page.close();
          console.log(
            width,
            "unchanged correction, reload and recovery passed",
          );
          continue;
        }
        assert.equal(prompts.length, 4);
        const openManager = stop.getByRole("button", {
          name: "Open manager chat",
        });
        await openManager.press("Enter");
        const chat = page.getByRole("region", { name: "Project chat" });
        await chat.locator("textarea:focus").waitFor();
        await chat.getByText(/Review escalated · 2 returns/).waitFor();
        await chat
          .getByRole("button", {
            name: "Project status · No AI",
            disabled: false,
          })
          .press("Enter");
        await chat.getByText(/Escalated to me after 2 returns/).waitFor();
        assert.doesNotMatch(
          await chat.innerText(),
          /Thursday|Name the delivery day/,
        );
        assert.equal(prompts.length, 4);
        await chat.getByRole("button",{name:"Token breakdown · No AI"}).press("Enter");
        await chat.getByText(/16 input .*8 cached.*4 output/).waitFor();
        assert.equal(prompts.length,4);
        await chat.screenshot({ path: ".data/escalation-" + width + ".png" });
        await chat
          .getByRole("button", { name: "Close project chat" })
          .press("Enter");
        assert(
          await openManager.evaluate((el) => document.activeElement === el),
        );
        await page.goto(
          "http://127.0.0.1:" + addr.port + "/workspace/studio/inbox",
        );
        await page.getByText("Tasks & team", { exact: true }).click();
        const escalation = page
          .locator(".personProject")
          .filter({ hasText: "Escalated · 2 returns" });
        await escalation
          .getByRole("button", { name: /Confirm delivery day/ })
          .press("Enter");
        await stop.waitFor();
        assert.equal(prompts.length, 4);
        await page
          .getByRole("button", { name: "Decisions", exact: true })
          .click();
        await stop.waitFor();
        await page.reload();
        await stop.waitFor();
        await stop.getByText("Name the delivery day.").waitFor();
        await stop.getByText("Verify Thursday with the owner.").waitFor();
        await stop.getByRole("link", { name: "Open task in Work" }).waitFor();
        const output = page.locator(".workOutput").first();
        await output.getByRole("heading", { name: "Shipping update" }).waitFor();
        assert.equal(await output.locator("ol li").count(), 2);
        assert.doesNotMatch(await output.innerText(), /returnedDraft|\\n|"deliver"/);
        await output.screenshot({ path: ".data/draft-body-" + width + ".png" });
        await output.getByText("Original response", { exact: true }).press("Enter");
        assert.equal(await output.locator(".draftOriginal pre").textContent(), revision);
        assert(await output.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        await output.getByText("Original response", { exact: true }).press("Enter");
        await page
          .getByText("Ships on Thursday", { exact: true })
          .first()
          .waitFor();
        assert.equal(
          await page.getByRole("button", { name: /^Resume/ }).count(),
          0,
        );
        const form = page.locator("form").filter({ has: stop });
        await form.getByLabel("Project feedback").fill("Owner confirms Friday");
        const allow = stop.getByRole("checkbox");
        const submit = form.getByRole("button", { name: "Authorize revision" });
        await submit.press("Enter");
        assert.equal(prompts.length, 4);
        assert(!(await allow.isChecked()));
        const increase = stop.getByLabel("Additional project runs");
        assert.equal(await increase.inputValue(), "1");
        await allow.press("Space");
        await increase.selectOption("3");
        assert(!(await allow.isChecked()));
        await increase.selectOption("1");
        await allow.press("Space");
        await form.screenshot({ path: ".data/review-pause-" + width + ".png" });
        assert(await form.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
        await submit.press("Enter");
        const impact=page.locator("dialog.impactReview");
        await impact.getByText(/→ .* runs/).waitFor();
        await impact.locator(".btn").click();
        await page.getByRole("button", { name: "Work", exact: true }).click();
        await page
          .getByText("Date verified", { exact: true })
          .first()
          .waitFor({ timeout: 14000 });
        assert.equal(await page.locator(".managerEscalation").count(), 0);
        const open = page.getByRole("button", {
          name: "Compare drafts",
          exact: true,
        });
        await open.press("Enter");
        const dialog = page.getByRole("dialog", { name: "Compare drafts" });
        await dialog.getByText("Reviewed draft").waitFor();
        const pane = (name: string) => dialog.getByRole("region", { name });
        await pane("Saved draft").getByText("Ships on Friday").waitFor();
        await pane("Reviewer findings").getByText("Date verified").waitFor();
        await pane("Source and criteria")
          .getByText(/Confirm delivery day/)
          .first()
          .waitFor();
        assert(
          await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
        );
        await dialog.screenshot({ path: ".data/compare-" + width + ".png" });
        await dialog.getByLabel("Draft version").selectOption({ index: 1 });
        await pane("Saved draft").getByText("Ships on Thursday", { exact: true }).waitFor();
        assert.equal(await pane("Saved draft").locator("ol li").count(), 2);
        assert.equal(await pane("Saved draft").locator(".draftOriginal pre").textContent(), revision);
        await pane("Reviewer findings")
          .getByText("Verify Thursday with the owner.")
          .waitFor();
        await dialog.getByText("Outdated review").waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        assert(await open.evaluate((e) => e === document.activeElement));
        assert.equal(prompts.length, 6);
        assert.equal(
          lab.db
            .prepare("SELECT json_extract(body,'$.limit') n FROM projects")
            .get()?.n,
          6,
        );
        assert.match(prompts[4], /Owner confirms Friday/);
        assert.deepEqual(errors, []);
        await page.close();
        console.log(
          width,
          "review pause, both reasons, Decisions, reload and explicit correction passed",
        );
      } finally {
        await server.drain();
        lab.db.close();
      }
    }
} finally {
  await browser.close();
}
