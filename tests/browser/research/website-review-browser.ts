import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { chart, organize } from "../../../server/team/organization";
import { serve } from "../../../server/http";
import { Registry, catalog } from "../../../server/extensions/extensions";
import { invoke, type Invoke } from "../../../server/runtime/cli";
import { offices } from "../../../src/contracts";
import { Projects, reviewDigest } from "../../../server/projects/projects";
const subscribed = process.argv.includes("--use-subscription");
const live = subscribed || process.argv.includes("--public-demo");
const url = "https://www.w3.org/WAI/demos/bad/before/home.html";
process.env.COMPANYOS_PUBLIC_PAGES = JSON.stringify({ studio: [url] });
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of live ? [1440] : [1440, 375]) {
    const path = join(tmpdir(), "companyos-review-" + randomUUID() + ".sqlite");
    const calls: string[] = [],
      errors: string[] = [];
    let lab = new Lab(path, !live);
    const message = randomUUID();
    const site = live ? "CityLights" : "Juniper";
    const goal =
      "Review the selected static website text. Identify the site name and one limitation in one sentence. Do not browse or take action.";
    const observation = site + " is named in the captured page text.";
    const corrected = observation + " Visual prominence remains unverified.";
    const final = "Check the heading in a browser before changing the copy.";
    const steps = [
      observation,
      { action: "revise", reason: "Mention the visual limitation." },
      corrected,
      {
        action: "handoff",
        employee: "Maya Chen",
        task: "Suggest an editorial follow-up.",
        criteria: "One manual check",
        reason: "Editorial review needed.",
      },
      "Check the page manually.",
      { action: "finish", reason: "Editorial check ready." },
      final,
      { action: "finish", reason: "Revised action ready." },
    ];
    let real = 0;
    const execute: Invoke = async (e, p, s, settings) => {
      calls.push(p);
      const step = steps[calls.length - 1];
      if (!step) throw Error("Unexpected inference");
      if (subscribed && calls.length === 1) {
        assert.match(p, /CityLights/i);
        real++;
        const answer = await invoke(e, p, s, settings);
        console.log(
          "Subscription specialist",
          answer.status,
          answer.tokens,
          "tokens",
        );
        return answer;
      }
      return {
        status: "ok",
        tokens: 2,
        text: typeof step === "string" ? step : JSON.stringify(step),
      };
    };
    const page = await browser.newPage({ viewport: { width, height: 950 } });
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    page.on("pageerror", (e) => errors.push(e.message));
    let server: ReturnType<typeof serve> | undefined,
      base = "";
    let previews = 0;
    page.on("request", (r) => {
      if (!r.url().startsWith(new URL(base).origin + "/"))
        errors.push("Unexpected browser request");
      if (r.postData()?.includes('"url":"https://')) previews++;
    });
    const boot = async () => {
      if (server) {
        assert(await server.drain());
        lab.db.close();
        lab = new Lab(path, !live);
      }
      server = serve(
        lab,
        "fixture",
        "dist",
        undefined,
        undefined,
        undefined,
        execute,
      );
      await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
      const a = server.address();
      assert(a && typeof a !== "string");
      base = "http://127.0.0.1:" + a.port + "/workspace/studio/";
    };
    const project = () =>
      new Projects(new Conversations(new Runner(lab, execute))).list(
        "studio",
      )[0];
    try {
      if (live) lab.create("studio", offices.studio);
      const r = new Runner(lab, execute);
      r.setEnforcement("studio", false, r.capacity("studio").version, true);
      const c = new Conversations(r);
      const writer = r.team
        .apply("studio", {
          kind: "ownerHire",
          role: "Researcher",
          name: "Jess",
          specialty: "Writing",
        })
        .employees.at(-1)!.id;
      organize(
        c,
        "studio",
        chart(c, "studio").map((x) => ({
          ...x,
          department: x.name === "Jess" ? "Research" : "Editorial",
        })),
        true,
      );
      assert.equal(
        new Set(chart(c, "studio").map((x) => x.department)).size,
        2,
      );
      const hash = new Registry(lab.db, r.team).apply("studio", {
        kind: "install",
        employee: "studio-researcher",
        spec: {
          ...catalog[0],
          id: "title-check",
          title: "Title review",
          skill: "Apply TITLE_CHECK to the supplied title only.",
        },
      }).installed[0].hash;
      lab.db
        .prepare("INSERT INTO dialogue VALUES(?,?,?,?,?,?,?)")
        .run(
          "studio",
          message,
          "studio-manager",
          goal,
          "CHAT_SENTINEL",
          "Answered",
          Date.now(),
        );
      await boot();
      await page.goto(base + "manager");
      await page.getByText(/Turn into work/).click();
      await page.getByText(/Add sources or edit in Work/).click();
      await page.getByLabel("Who starts?").selectOption(writer);
      await page.locator(".briefOptions > summary").click();
      await page.getByLabel("Maximum Codex runs").selectOption("8");
      await page
        .getByLabel("Checklist for this project only")
        .selectOption(hash);
      await page.getByLabel("Allow Jess to use").check();
      await page.getByText(/Share selected lines with/).click();
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      await button("Public page").click();
      if (live) page.once("dialog", (d) => d.accept());
      await button(live ? "Read page once" : "Preview sample page").click();
      const line = page
        .getByRole("list", { name: "Page text" })
        .getByRole("button", { name: new RegExp(site, "i") })
        .first();
      await line.waitFor({ timeout: 14000 });
      await line.click();
      await page.getByLabel(/Allow Jess to use line/).check();
      assert.equal(calls.length, 0);
      await page.getByText(/One draft · Allow/).click();
      await page
        .getByLabel("Optional second result")
        .fill("Suggest an editorial follow-up.");
      await page.screenshot({ path: ".data/split-" + width + ".png" });
      await button("Start project").click();
      await page
        .getByText(/Allowed follow-up · Suggest/)
        .first()
        .waitFor();
      const review = button("Review private draft");
      await review.waitFor({ timeout: subscribed ? 140000 : 15000 });
      assert.equal(calls.length, 1);
      assert.match(calls[0], /TITLE_CHECK/);
      assert.doesNotMatch(calls[0], /CHAT_SENTINEL/);
      const source = project().document!.page!;
      assert.equal(source.sample, !live);
      assert.equal(source.url, live ? url : "https://juniper.example/services");
      await boot();
      await page.goto(base + "work");
      await review.click();
      const edit = page.getByLabel("Text to share with the team");
      assert.match(await edit.inputValue(), new RegExp(site, "i"));
      assert.equal(calls.length, 1);
      await edit.fill(observation);
      page.once("dialog", (d) => d.accept());
      await button("Share edited draft for review").click();
      await page
        .getByText("Editorial check ready.", { exact: true })
        .first()
        .waitFor({ timeout: 22000 });
      assert.equal(calls.length, 6);
      assert.match(calls[2], /visual limitation/);
      assert.match(calls[4], /Visual prominence/);
      const prior = project();
      assert.equal(prior.tickets[1].dependsOn, prior.tickets[0].id);
      assert.equal(prior.tickets[1].employee, "studio-researcher");
      assert.equal(
        lab.db.prepare("SELECT count(*) n FROM private_excerpts").get()?.n,
        0,
      );
      page.once("dialog", (d) => d.accept());
      const revoke = button("Revoke project access");
      await revoke.click();
      await revoke.waitFor({ state: "detached" });
      await boot();
      await page.goto(base + "work");
      await page
        .getByLabel("Project feedback")
        .fill("Make the manual check specific to the heading.");
      assert(!project().loan);
      assert.equal(await revoke.count(), 0);
      await page.getByLabel("Assign revision to").selectOption(writer);
      await button("Request revision").click();
      const impact=page.locator("dialog.impactReview");
      await impact.getByText(/Make the manual check specific/).waitFor();
      assert.match(await impact.innerText(),/Maya Chen/);
      assert.match(await impact.innerText(),/Jess/);
      assert.equal(calls.length,6);
      await page.screenshot({path:".data/impact-writer-"+width+".png"});
      await button("Confirm handoff").click();
      await page
        .getByText("Revised action ready.", { exact: true })
        .first()
        .waitFor({ timeout: 17000 });
      assert.equal(project().tickets[1].employee, writer);
      assert.match(calls[6], /specific to the heading/);
      assert.doesNotMatch(calls[6], /TITLE_CHECK/);
      for (const prompt of calls.slice(1)) {
        assert(!prompt.includes(source.hash) && !prompt.includes(source.url));
        assert.doesNotMatch(prompt, /CHAT_SENTINEL|privateExcerpt/);
      }
      const now = project();
      const oldDigest = reviewDigest("studio", prior);
      assert.ok(oldDigest);
      let intercepted = false;
      await page.route("**/api/studio/desk", async (route) => {
        const req = route.request();
        if (
          !intercepted &&
          req.method() === "POST" &&
          req.postDataJSON().op === "accept"
        ) {
          intercepted = true;
          const payload = req.postDataJSON();
          assert.equal(payload.revision, now.revision);
          return route.continue({
            postData: JSON.stringify({ ...payload, digest: oldDigest }),
          });
        }
        await route.continue();
      });
      await page.locator("#goalProject").evaluate(el=>el.scrollIntoView({block:"start"}));
      await page.screenshot({path:".data/work-result-"+width+".png"});
      const selected=page.locator('article[data-inspected=true]');
      await selected.getByRole("heading",{name:"Review Jess’s findings"}).waitFor();
      assert.equal(await selected.locator('.reviewAuthor strong').innerText(),"Jess");
      assert.equal(await selected.locator('.workOutput').innerText(),final);
      assert.match(await selected.locator('.scopeLabel').innerText(),/Entire project · 2 tasks/);
      assert.equal(await page.locator(".reviewShortcuts").count(),1);
      await page.locator(".reviewOwner summary").click();
      assert.equal(await page.locator(".reviewOwner details p").textContent(),now.goal);
      await page.locator(".reviewOwner summary").click();
      await selected.locator('.reviewSource summary').click();
      assert((await selected.locator('.reviewSource').innerText()).includes(source.url));
      await selected.locator('.reviewSource summary').click();
      await selected.getByRole("button",{name:"Compare drafts"}).click();
      const compare=page.getByRole("dialog",{name:"Compare drafts"});
      const stored=compare.getByRole("region",{name:"Saved draft"});
      assert.match(await stored.innerText(),/Jess/);
      await compare.getByLabel("Draft version").selectOption({index:0});
      await stored.getByText("Check the page manually.").waitFor();
      assert.match(await stored.innerText(),/Maya Chen/);
      assert.doesNotMatch(await stored.innerText(),/Jess/);
      await compare.getByText(/original source for this version may differ/).waitFor();
      await page.keyboard.press("Escape");
      await selected.evaluate(el=>el.scrollIntoView({block:"start"}));
      const header=await selected.locator('.reviewAuthor').boundingBox();
      assert(header && header.y>52 && header.y+header.height<950);
      await page.screenshot({path:".data/author-review-"+width+".png"});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await button("Write feedback").press("Enter");
      await page.locator('textarea[name="feedback"]:focus').waitFor();
      await button("Review decision").press("Enter");
      const decision = page.locator('.projectDecision');
      await decision.locator('[tabindex="-1"]:focus').waitFor();
      assert.equal(project().state,"Ready");
      assert(!intercepted);
      await page.keyboard.press("Escape");
      await decision.locator("button:focus").waitFor();
      assert.equal(await button("Accept internal result").count(),0);
      await button("Review and accept").press("Enter");
      await decision.locator('[tabindex="-1"]:focus').waitFor();
      await page.keyboard.press("Enter");
      assert(!intercepted);
      await decision.screenshot({path:".data/work-decision-"+width+".png"});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await button("Accept internal result").click();
      await page
        .getByText(/Review the current drafts before accepting/)
        .first()
        .waitFor();
      assert(intercepted);
      assert.equal(project().state, "Ready");
      await button("Accept internal result").click();
      await page.getByText("Acceptance record").waitFor();
      await page.getByText(/Back to chat with/).press("Enter");
      const card = page.locator(".threadWork");
      await card.locator("summary:focus").waitFor();
      await page.keyboard.press("Enter");
      const address = card.getByText("Source address");
      assert(!(await card.innerText()).includes(source.url));
      await address.press("Enter");
      await card.getByText(source.url, { exact: true }).waitFor();
      await address.press("Enter");
      await card.getByText(final, { exact: true }).waitFor();
      await card.getByText(corrected, { exact: true }).waitFor();
      assert.match(
        await card.innerText(),
        new RegExp(source.hash.slice(0, 12)),
      );
      assert.equal(project().origin?.message, message);
      assert.equal(project().state, "Complete");
      assert.equal(
        lab.db.prepare("SELECT count(*) n FROM dialogue").get()?.n,
        1,
      );
      assert.equal(calls.length, 8);
      assert.equal(real, Number(subscribed));
      assert.equal(previews, 1);
      assert.deepEqual(errors, []);
      assert(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await card.screenshot({
        path: ".data/site-review-" + (live ? "live-" : "") + width + ".png",
      });
      const open = card.getByRole("button", { name: /Open in Work/ });
      await open.focus();
      await open.scrollIntoViewIfNeeded();
      assert(
        await open.evaluate((el) => {
          const r = el.getBoundingClientRect(),
            t = el.closest(".thread")!.getBoundingClientRect();
          return r.bottom <= t.bottom + 1 && r.top >= t.top - 1;
        }),
      );
      await page.locator(".thread").screenshot({
        path: ".data/site-end-" + (live ? "public-" : "") + width + ".png",
      });
      await open.press("Enter");
      await page.getByText("Acceptance record").waitFor();
      assert.equal(calls.length, 8);
      console.log(
        width,
        site,
        source.hash.slice(0, 12),
        "two departments, correction, two recoveries, revoked access, founder override, approved return",
        real,
        "live specialist calls",
      );
    } catch (e) {
      console.log(
        "Calls",
        calls.length,
        "errors",
        errors,
        "preview requests",
        previews,
        (await page.locator("body").innerText()).slice(-1000),
      );
      throw e;
    } finally {
      await page.close();
      await server?.drain();
      lab.db.close();
      for (const suffix of ["", "-wal", "-shm", "-journal"])
        rmSync(path + suffix, { force: true });
    }
  }
} finally {
  await browser.close();
}
