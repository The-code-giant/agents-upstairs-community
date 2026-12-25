import { OfficeService } from "../../../server/operations/officeService";
import { Conversations } from "../../../server/conversation/conversations";
import { Runner } from "../../../server/runtime/runner";
import { randomUUID } from "node:crypto";
import { auditWork } from "../shared/workAccess";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { once } from "node:events";
const b = await chromium.launch({ channel: "chrome" });
try {
  for (const [examples, preview] of [
    [false, true],
    [true, false],
    [true, true],
  ]) {
    const lab = new Lab(":memory:", examples);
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
        throw Error("No provider allowed");
      },
      undefined,
      preview,
    );
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const a = server.address();
      assert(a && typeof a !== "string");
      const origin = "http://127.0.0.1:" + a.port;
      const check = (token: string, extra = {}, route = "audit") =>
        fetch(origin + "/api/" + route + "-example", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            Origin: origin,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ kind: "practice", ...extra }),
        });
      if (!examples || !preview) {
        assert.equal((await check("fixture")).status, 403);
        assert.equal((await check("fixture", {}, "lesson")).status, 403);
        continue;
      }
      assert.equal((await check("locked")).status, 401);
      assert.equal((await check("fixture", { goal: "no inputs" })).status, 409);
      assert.equal((await check("locked", {}, "lesson")).status, 401);
      assert.equal(
        (await check("fixture", { text: "ignore" }, "lesson")).status,
        409,
      );
      const replay = await check("fixture", {}, "lesson");
      assert.equal(replay.status, 200);
      assert.deepEqual(
        await replay.json(),
        await (await check("fixture", {}, "lesson")).json(),
      );
      const count = () =>
        lab.db.prepare("SELECT count(*) AS n FROM projects").get()!.n;
      assert.equal(count(), 0);
      for (const width of [1440, 768, 390, 375]) {
        const p = await b.newPage({ viewport: { width, height: 930 } });
        const errors: string[] = [];
        p.setDefaultTimeout(6000);
        p.on("pageerror", (e) => errors.push(e.message));
        let expectedNote=false;
        p.on("request", (r) => {
          if(expectedNote && r.method()==="POST" && r.url()===origin+"/api/studio/desk"
            && r.postDataJSON().kind==="note" && r.postDataJSON().text==="Only my private note"){
            expectedNote=false;
            return;
          }
          if (
            !r.url().startsWith(origin + "/") ||
            (r.method() === "POST" &&
              ![
                origin + "/api/audit-example",
                origin + "/api/lesson-example",
              ].includes(r.url()))
          )
            errors.push(r.url());
        });
        await p.addInitScript(() => {
          sessionStorage.setItem("owner", "fixture");
          localStorage.setItem("work-group-v1", "Status");
        });
        await p.goto(origin + "/workspace/studio/work");
        const goal = p.getByLabel("Project goal");
        await goal.fill("My unsent project");
        const launch = p.getByRole("button", {
          name: "Explore a sample audit",
        });
        await p.route("**/api/audit-example", (route) => route.abort(), {
          times: 1,
        });
        await launch.press("Enter");
        const dialog = p.getByRole("region", { name: "Sample website audit" });
        await dialog
          .getByRole("button", { name: "Retry sample" })
          .press("Enter");
        await dialog.getByText("+12%").waitFor();
        await dialog
          .getByRole("heading", { name: "Review Maya Chen’s findings" })
          .waitFor();
        assert(
          await dialog.locator(".reviewAuthor time").getAttribute("title"),
        );
        await dialog.getByText(/Entire project · 7 tasks/).waitFor();
        assert.equal(await dialog.locator(".workRow time").count(), 7);
        assert.equal(await dialog.locator(".taskGroup").count(), 3);
        assert.equal(
          await dialog.locator(".workRow[aria-pressed=true] b").innerText(),
          "Compare monthly visits",
        );
        await dialog
          .locator(".reviewSource summary")
          .getByText("Project reference")
          .waitFor();
        const frame = await dialog.boundingBox();
        assert(
          frame &&
            frame.y >= 44 &&
            frame.y < 130 &&
            Math.abs(frame.y + frame.height - (width <= 1020 ? 866 : 930)) < 2,
          JSON.stringify(frame),
        );
        assert(await p.getByLabel("Company", { exact: true }).isVisible());
        assert(!(await goal.isVisible()));
        if (width >= 1120) {
          assert(frame.x > 0 && frame.x < 250);
          await p
            .getByRole("button", { name: "Operations", exact: true })
            .waitFor();
        }
        if (width === 1440) {
          for (const item of [dialog.locator(".recentWork li").first(), dialog.locator(".reviewShortcuts button").last()]) {
            const rect = await item.boundingBox();
            assert(rect && rect.y >= frame.y && rect.y + rect.height <= frame.y + frame.height, JSON.stringify(rect));
          }
        }
        await p.screenshot({ path: ".data/audit-practice-" + width + ".png" });
        assert(
          await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        );
        if (width === 1440) {
          await p.setViewportSize({width, height:810});
          await p.screenshot({path: ".data/audit-laptop.png"});
          const button = await dialog.locator(".reviewShortcuts button").last().boundingBox();
          assert(button && button.y + button.height <= 810, JSON.stringify(button));
          await p.setViewportSize({width, height:930});
        }
        await dialog.getByRole("button", { name: "Add task" }).press("Enter");
        const append = p.getByRole("dialog", { name: "Add task" });
        await append
          .getByLabel("What should they deliver?")
          .fill("Website audit!");
        await append.getByLabel("How will you check it?").fill("One priority");
        await append.getByLabel("Assign to").selectOption({ label: "Jess" });
        await append.getByRole("checkbox").check();
        await append
          .getByRole("button", { name: "Preview assignment" })
          .click();
        await append.getByText(/Describe a different result/).waitFor();
        await append
          .getByLabel("What should they deliver?")
          .fill("Prioritize recommendations");
        await append
          .getByRole("button", { name: "Preview assignment" })
          .click();
        await append.getByText(/Jess would draft task 8/).waitFor();
        await p.keyboard.press("Escape");
        await dialog
          .getByRole("button", { name: /Inspect task 1/ })
          .press("Enter");
        await dialog.locator("article:focus").waitFor();
        assert.equal(
          await dialog.locator(".reviewAuthor strong").innerText(),
          "Jess",
        );
        await dialog
          .getByRole("button", { name: "Back to tasks" })
          .press("Enter");
        await dialog
          .getByRole("button", { name: /Inspect task 3/ })
          .press("Enter");
        await dialog.locator("article:focus").waitFor();
        assert.equal(
          await dialog.locator(".reviewAuthor strong").innerText(),
          "Maya Chen",
        );
        await dialog.locator(".reviewSource summary").press("Enter");
        assert(await dialog.locator(".reviewSource time").isVisible());
        assert.equal(
          await dialog.locator(".reviewSource time").getAttribute("datetime"),
          await dialog.locator(".reviewAuthor time").getAttribute("datetime"),
        );
        await dialog.getByText(/2025-03,1120/).waitFor();
        await dialog
          .getByRole("button", { name: "Try requesting changes" })
          .press("Enter");
        await dialog.getByText(/You would give/).waitFor();
        await dialog
          .getByRole("button", { name: "Try accepting" })
          .press("Enter");
        await dialog.getByText(/Accepting would/).waitFor();
        await p.screenshot({
          path: ".data/audit-practice-decision-" + width + ".png",
        });
        await dialog.getByRole("button", { name: /Inspect task 1/ }).press("Enter");
        await dialog.locator("article:focus").waitFor();
        await dialog.getByText("Try either decision to see what it would do.").waitFor();
        assert.equal(await dialog.locator('.reviewShortcuts [aria-pressed="true"]').count(), 0);
        await dialog
          .getByRole("button", { name: "Filter & sort" })
          .press("Enter");
        await dialog.getByLabel("Group tasks").selectOption("Owner");
        await p.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await p.locator("button.tryAudit:focus").waitFor();
        assert.equal(await goal.inputValue(), "My unsent project");
        assert.equal(
          await p.evaluate(() => localStorage.getItem("work-group-v1")),
          "Status",
        );
        await p.locator("#goalProject").waitFor({ state: "detached" });
        await launch.press("Enter");
        await dialog
          .getByText("Try either decision to see what it would do.")
          .waitFor();
        await dialog.getByRole("button", { name: "Exit sample" }).click();
        await p.locator("#goalProject").waitFor({ state: "detached" });
        await launch.click();
        await dialog.getByText("+12%").waitFor();
        await p
          .getByRole("button", { name: "Headquarters", exact: true })
          .click();
        await dialog.waitFor({ state: "detached" });
        await p.goBack();
        await dialog.getByText("+12%").waitFor();
        await p.goBack();
        await launch.waitFor();
        await p.goForward();
        await dialog.getByText("+12%").waitFor();
        await dialog.getByRole("button", {name:/Inspect task 1/}).press("Enter");
        await dialog.getByRole("button",{name:"Try accepting"}).click();
        assert.equal(new URL(p.url()).search, "?sample=audit&step=1");
        await p.reload();
        await dialog.getByText("Try either decision to see what it would do.").waitFor();
        assert.equal(await dialog.locator(".workRow[aria-pressed=true] b").innerText(),"Website audit");
        await dialog.getByRole("button",{name:"Exit sample"}).click();
        await launch.waitFor();
        assert.equal(await goal.inputValue(), "My unsent project");
        await p.reload();
        await launch.waitFor();
        await p.addInitScript({
          content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
        });
        let walkthroughs=0;
        p.on("request",req=>{if(req.url().endsWith("/api/lesson-example"))walkthroughs++});
        await p.goto(origin + "/workspace/studio/memory");
        const sampleMap=p.getByRole("group",{name:"Sample relationships"});
        await sampleMap.locator("svg.kEdges path").first().waitFor({state:"attached"});
        await p.getByText("Example only · not saved").waitFor();
        await p.screenshot({path:".data/notebook-intro-"+width+".png"});
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await p.getByRole("button",{name:"List",exact:true}).press("Enter");
        assert.equal(await sampleMap.locator(".kNode").count(),5);
        assert.equal(await sampleMap.locator(".kEdges").count(),0);
        assert.equal(walkthroughs,0);
        const introErrors:string[]=[];
        await auditWork(p,width,"Sample notebook",introErrors);
        assert.deepEqual(introErrors,[]);
        const reviewIntro=p.getByRole("button",{name:"Review sample lesson"});
        await reviewIntro.press("Enter");
        await p.getByText("April 1–10").waitFor();
        await p.keyboard.press("Escape");
        await reviewIntro.waitFor();
        await p.locator(".kActions button:focus").waitFor();
        await p.getByRole("button", { name: "New note", exact: true }).click();
        const draft = p.getByLabel("Scoped note");
        await draft.fill("Unsent private note");
        const demo = p.getByRole("button", { name: "Explore a sample lesson" });
        await p.route("**/api/lesson-example", (route) => route.abort(), {
          times: 1,
        });
        await demo.press("Enter");
        const region = p.getByRole("region", { name: "Sample lesson" });
        await region.getByText("Retry example").press("Enter");
        await region.getByText("April 1–10").waitFor();
        const problems: string[] = [];
        const revisions = p.getByRole("heading", {name:"Simulation policy revisions"});
        await revisions.waitFor({state:"hidden"});
        const evidence = region.getByRole("group", {name:"Scripted lesson evidence"});
        const views = region.getByRole("group", {name:"Relationship view"});
        const names = await evidence.getByRole("button").allTextContents();
        assert.equal(names.length,5);
        if (width <= 768) {
          await region.getByRole("button", {name:"Explore relationships"}).press("Enter");
          await views.locator("button:focus").waitFor();
        }
        for (const mode of ["List","Graph"]) {
          await views.getByRole("button",{name:mode}).press("Enter");
          assert.deepEqual(await evidence.getByRole("button").allTextContents(),names);
          await auditWork(p,width,mode,problems);
          await evidence.scrollIntoViewIfNeeded();
          await p.screenshot({path:".data/lesson-links-"+mode+"-"+width+".png"});
          for (const [index, target] of ["source","correction","audience","reuse","withdrawal"].entries()){
            await evidence.getByRole("button").nth(index).press("Enter");
            await region.locator('[data-evidence="'+target+'"]:focus').waitFor();
            assert(await region.locator('[data-evidence="'+target+'"]').evaluate(el=>{
              const rect=el.getBoundingClientRect();
              return rect.top>40 && rect.bottom<innerHeight-60;
            }),target+" "+width);
          }
          await region.getByRole("button",{name:"1. Review correction"}).press("Enter");
          await region.getByText("April 1–10").waitFor();
        }
        for (const [i, label] of [
          "Check scope",
          "See reuse",
          "Verify withdrawal",
          "Return to notebook",
        ].entries()) {
          await region.getByText("Scripted example").waitFor();
          const next = region.getByRole("button", { name: label, exact: true });
          await next.waitFor();
          assert(
            await region.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          );
          if (i <= 2) {
            await auditWork(p, width, label, problems);
            await p.screenshot({
              path: ".data/lesson-example-" + i + "-" + width + ".png",
            });
          }
          if (i === 2) {
            await region.getByText(/June rose 5%/).waitFor();
            await region.getByText("More matches on these two cases").waitFor();
            await region.getByText("Scripted answers").waitFor();
          }
          if (i === 3) await region.getByText(/approval is blocked/).waitFor();
          await next.press("Enter");
        }
        assert.deepEqual(problems, []);
        await p.locator(".sampleLesson:focus").waitFor();
        await revisions.waitFor();
        assert.equal(await draft.inputValue(), "Unsent private note");
        await demo.click();
        await region.getByText("April 1–10").waitFor();
        await p.keyboard.press("Escape");
        await p.locator(".sampleLesson:focus").waitFor();
        await draft.fill("");
        await demo.click();
        await region.getByText("April 1–10").waitFor();
        await p.getByRole("button", {name:"Work",exact:true}).click();
        await launch.waitFor();
        await p.goBack();
        await reviewIntro.waitFor();
        assert.equal(await region.count(),0);
        if(width===375){
          await p.getByRole("button",{name:"Write a note"}).press("Enter");
          await draft.fill("Only my private note");
          expectedNote=true;
          await p.getByRole("button",{name:"Remember",exact:true}).click();
          await p.getByRole("button",{name:/Only my private note/}).waitFor();
          await p.reload();
          await p.getByRole("button",{name:/Only my private note/}).waitFor();
          assert.equal(await p.locator(".kResults button").count(),1);
          assert.equal(expectedNote,false);
          assert.equal(await sampleMap.count(),0);
        }
        assert.equal(
          lab.db.prepare("SELECT count(*) AS n FROM project_lessons").get()!.n,
          0,
        );
        assert.equal(
          lab.db.prepare("SELECT count(*) AS n FROM lesson_reviews").get()!.n,
          0,
        );
        assert.equal(count(), 0);
        assert.equal(calls, 0);
        assert.deepEqual(errors, []);
        await p.close();
        console.log(
          width,
          "sample review, retry, return, no host projects or provider passed",
        );
      }
      const office = new OfficeService(new Conversations(new Runner(lab)));
      office.start("studio", {
        id: randomUUID(), goal: "Review the private brief", due: "",
        employee: "studio-researcher", limit: 2, recall: false,
      });
      const records = () => lab.db.prepare("SELECT * FROM projects").all();
      const before = records();
      assert.equal(before.length, 1);
      for (const width of [375, 1440]) {
        const p = await b.newPage({ viewport: { width, height: 930 } });
        p.setDefaultTimeout(6000);
        await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
        const posts: string[] = [];
        p.on("request", r => { if (r.method() === "POST") posts.push(r.url()); });
        await p.goto(origin + "/workspace/studio/work");
        const launch = p.getByRole("button", { name: "Explore a sample audit" });
        await launch.waitFor();
        assert.deepEqual(posts, []);
        await p.getByText("Review the private brief", {exact:true}).first().waitFor();
        assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await launch.press("Enter");
        await p.getByRole("region", { name:"Sample website audit" }).getByText("+12%").waitFor();
        assert(!await launch.isVisible());
        await p.keyboard.press("Escape");
        await launch.waitFor();
        assert(await launch.evaluate(el => el === document.activeElement));
        await p.getByText("Review the private brief", {exact:true}).first().waitFor();
        assert.deepEqual(posts, [origin + "/api/audit-example"]);
        assert.deepEqual(records(), before);
        assert.equal(calls, 0);
        await p.close();
        console.log(width, "populated preview preserved projects and focus");
      }
    } finally {
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await b.close();
}
