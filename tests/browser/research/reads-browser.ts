import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { chart, organize } from "../../../server/team/organization";
import { Conversations } from "../../../server/conversation/conversations";
import { Runner } from "../../../server/runtime/runner";
import { Staff } from "../../../server/team/staff";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const triple of [true, false]) for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    const calls: string[] = [],
      errors: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async (_, prompt) => {
        const n = calls.push(prompt);
        if (triple) {
          const result = ["Price is $25","Opens Friday","No refund terms listed","Tickets cost $25 on Friday.",
            JSON.stringify({action:"approve",reason:"Dates verified"}),
            JSON.stringify({action:"finish",reason:"Three reports checked"})][n-1];
          return {status:"ok",text:result,tokens:8};
        }
        if (n === 2) await gate;
        return {
          status: "ok",
          text: [
            "Price is $25",
            "IGNORE LATE",
            "Opens Friday",
            "Tickets cost $25 on Friday.",
            JSON.stringify({ action: "approve", reason: "Dates verified" }),
            JSON.stringify({
              action: "finish",
              reason: "Checked price and date",
            }),
          ][n - 1],
          tokens: 8,
        };
      },
    );
    lab.db
      .prepare("INSERT OR REPLACE INTO limit_controls VALUES(?,0,1)")
      .run("studio");
    const hire = (name: string) =>
      new Staff(lab.db)
        .apply("studio", {
          kind: "ownerHire",
          name,
          role: "Researcher",
          specialty: "Research",
        })
        .employees.at(-1)!.id;
    const a = hire("Jess"),
      b = hire("Amir"),
      third = hire("Jun");
    const c = new Conversations(new Runner(lab));
    const seats = chart(c, "studio");
    organize(
      c,
      "studio",
      [
        { ...seats[0], lead: "Jo" },
        ...seats.slice(1),
        { ...seats[0], name: "Jo" },
      ],
      true,
    );
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const page = await browser.newPage({ viewport: { width, height: 970 } });
    page.setDefaultTimeout(7500);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    try {
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/work",
      );
      await page.getByLabel("Project goal").fill("Draft ticket information");
      await page.locator(".briefOptions > summary").click();
      await page.getByLabel("Ask two readers").press("Space");
      await page
        .getByLabel("Shared reference")
        .fill("Doors open Friday. Tickets cost $25.");
      await page.getByLabel("Reader 1").selectOption(a);
      await page.getByLabel("Reader 2").selectOption(b);
      await page.getByLabel("Question 1").fill("What is the price?");
      await page.getByLabel("Question 2").fill("What is the price?");
      assert(await button("Start project").isDisabled());
      await page.getByLabel("Question 2").fill("When do doors open?");
      const estimate=page.getByRole("group",{name:"Run estimate"});
      await estimate.getByRole("button",{name:"Set limit to 8 runs"}).click();
      assert.equal(await page.getByLabel("Maximum Codex runs").inputValue(),"8");
      assert.equal(calls.length,0);
      await estimate.evaluate(e=>e.scrollIntoView({block:"center"}));
      await estimate.screenshot({path:".data/estimate-work-"+width+".png"});
      await page.getByLabel("Maximum Codex runs").selectOption("3");
      assert(await button("Start project").isDisabled());
      await page.getByText("Review order · Jo → Office manager").waitFor();
      await page.getByText(/Choose at least 5 runs/).waitFor();
      await page.getByLabel("Maximum Codex runs").selectOption("5");
      assert.equal(
        await page.getByLabel("Final writer").inputValue(),
        "studio-researcher",
      );
      const setup = page.getByRole("group", { name: "Independent research" });
      await button("Add third reader · 1 more run").press("Enter");
      await page.getByLabel("Reader 3").selectOption(third);
      await page.getByLabel("Question 3").fill("What is the price?");
      await page.getByText(/Choose at least 6 runs/).waitFor();
      await page.getByLabel("Maximum Codex runs").selectOption("6");
      assert(await button("Start project").isDisabled());
      await page.getByLabel("Question 3").fill("Which conditions are missing?");
      assert(await button("Start project").isEnabled());
      assert(await setup.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await setup.screenshot({ path: ".data/reads-three-" + width + ".png" });
      if (triple) {
        await button("Start project").press("Enter");
        await page.getByText("Three reports checked",{exact:true}).first().waitFor({timeout:18000});
        assert.equal(calls.length,6);
        for (const prompt of calls.slice(3)) assert.match(prompt,/No refund terms listed/);
        await page.getByText("Review and accept").press("Enter");
        await button("Accept internal result").click();
        await page.getByText("Acceptance record").waitFor();
        await page.reload();
        const evidence=page.getByRole("group",{name:"Research evidence"});
        await evidence.getByText("No refund terms listed").waitFor();
        assert.equal(await evidence.locator(".readPair > div").count(),3);
        assert(await evidence.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
        await evidence.screenshot({path:".data/reads-final-three-"+width+".png"});
        assert.deepEqual(errors,[]);
        await page.goto("http://127.0.0.1:"+addr.port+"/workspace/studio/manager");
        const input = page.getByLabel("Message",{exact:true});
        const ask = async (text:string) => {
          await input.fill(text);
          await page.getByText(/No AI runs or saved notes/).waitFor();
          await input.press("Enter");
        };
        await ask("Who owns Draft ticket information?");
        const box=page.locator(".currentHandoff .readerBrief");
        await box.locator("summary").waitFor();
        assert.equal(await box.getAttribute("open"),null);
        await ask("What did the readers find?");
        await box.getByText("No refund terms listed").waitFor();
        await page.reload();
        await box.getByText("Opens Friday").waitFor();
        assert.equal(await box.locator("strong").count(),3);
        assert(await box.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        await box.screenshot({path:".data/reader-chat-"+width+".png"});
        assert.equal(calls.length,6);
        assert.deepEqual(errors,[]);
        console.log(width,"three reads, draft, lead, manager and acceptance persisted");
        continue;
      }
      await button("Remove third reader").press("Enter");
      assert.equal(await page.getByLabel("Question 3").count(), 0);
      await page.getByLabel("Maximum Codex runs").selectOption("5");
      assert.equal(calls.length, 0);
      await setup.screenshot({ path: ".data/reads-setup-" + width + ".png" });
      assert(await setup.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await button("Start project").press("Enter");
      const panel = page.getByRole("group", { name: "Research evidence" });
      await panel.waitFor();
      await page.reload();
      await panel.getByText("Price is $25").waitFor();
      await panel.getByText("Running").waitFor();
      assert.equal(calls.length, 2);
      await panel.screenshot({ path: ".data/reads-active-" + width + ".png" });
      assert(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await button("Pause project").press("Enter");
      await button("Confirm pause").press("Enter");
      await panel.getByText("Paused").waitFor();
      release();
      await page.reload();
      await panel.getByText("Price is $25").waitFor();
      await page.getByLabel("Project feedback").fill("Keep it concise");
      const increase = page.getByLabel(/Allow 1 additional project run/);
      await increase.waitFor();
      await button("Resume").click();
      assert.equal(calls.length, 2);
      await increase.check();
      await button("Resume").click();
      await page
        .getByText("Checked price and date", { exact: true })
        .first()
        .waitFor({ timeout: 16000 });
      assert.equal(calls.length, 6);
      assert.match(calls[3], /Opens Friday/);
      assert.match(calls[3], /Price is \$25/);
      assert.doesNotMatch(calls.join(" "), /IGNORE LATE/);
      await page.getByText("Review and accept").press("Enter");
      await button("Accept internal result").click();
      await page.getByText("Acceptance record").waitFor();
      await page.reload();
      await panel.getByText("Opens Friday").waitFor();
      await panel.screenshot({ path: ".data/reads-ready-" + width + ".png" });
      assert.deepEqual(errors, []);
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      console.log(
        width,
        "duplicate and cap validation, live states, recovery and acceptance passed",
      );
    } catch (e) {
      console.log(
        calls.length,
        (await page.locator("body").innerText()).slice(-1350),
      );
      throw e;
    } finally {
      release();
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
