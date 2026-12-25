import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { serve } from "../../../server/http";
import { Lab } from "../../../server/lab";
import { destinations } from "../../../src/app/routes";

const lab = new Lab(":memory:");
const server = serve(lab, "synthetic-owner", "dist");
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw Error();
const base = "http://127.0.0.1:" + address.port;
try {
  for (const path of ["/workspace/studio/unknown", "/workspace/studio/team/extra", "/assets/missing.js"])
    assert.equal((await fetch(base + path)).status, 404);
  assert.equal((await fetch(base + "/api/studio")).status, 401);
  const browser = await chromium.launch({channel:"chrome"});
  try {
    for (const width of [1440, 375]) {
      const page = await browser.newPage({viewport:{width,height:900}});
      page.setDefaultTimeout(5000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("request", (request) => {
        if (request.url().includes("/api/missing")) errors.push(request.url());
      });
      await page.addInitScript(() => sessionStorage.setItem("owner", "synthetic-owner"));
      const nav = page.locator("nav");
      const company = page.getByLabel("Company", {exact:true});
      async function check(id:string, slug:string) {
        await page.waitForURL(base + "/workspace/" + id + "/" + slug);
        const label = destinations.find(([key]) => key === slug)![1];
        await nav.locator("[aria-current=page]").filter({hasText:label}).waitFor();
        assert.equal(await company.inputValue(), id);
        assert.equal(await page.title(), label + " · Agents Upstairs");
      }
      await page.goto(base + "/#canvas");
      await check("studio", "team");
      const mark = page.locator(".railBrand img");
      await mark.evaluate((img: HTMLImageElement) => img.decode());
      assert.ok(await mark.evaluate((img: HTMLImageElement) =>
        img.naturalWidth > 0 && new URL(img.src).origin === location.origin
      ));
      await company.selectOption("cloud");
      await check("cloud","team");
      await nav.getByText("Work", {exact:true}).press("Enter");
      await check("cloud","work");
      await page.reload();
      await check("cloud","work");
      await page.goBack();
      await check("cloud","team");
      await page.goBack();
      await check("studio","team");
      await page.goForward();
      await check("cloud","team");
      for (const [slug,label] of destinations) {
        const item = nav.getByRole("button", {name:label});
        if (!(await item.count())) await nav.getByText("Advanced").click();
        await item.click();
        await check("cloud",slug);
        await page.reload();
        await check("cloud",slug);
      }
      await page.goto(base + "/workspace/studio/inbox");
      const selected = page.locator(".wsList [aria-pressed=true]");
      const first = await selected.innerText();
      await page.locator(".wsList [aria-pressed=false]").first().click();
      const second = await selected.innerText();
      assert.notEqual(second,first);
      assert.match(page.url(),/inbox\?person=/);
      await page.reload();
      assert.equal(await selected.innerText(),second);
      await page.goBack();
      await selected.filter({hasText:first.split("\n")[0]}).waitFor();
      await page.goForward();
      await selected.filter({hasText:second.split("\n")[0]}).waitFor();
      for(const path of ["office?person=studio-researcher","office?floor=99","office?panel=tasks&panel=chat","inbox?person=studio-researcher"]) {
        await page.goto(base + "/workspace/cloud/"+path);
        await page.getByText(/This (office view|conversation) is unavailable/).waitFor();
        assert.equal(await page.locator("textarea").count(),0);
      }
      await page.goto(base + "/workspace/cloud/decisions/");
      await check("cloud", "decisions");
      await page.evaluate(() => { location.hash = "#canvas"; });
      await check("cloud", "team");
      await page.reload();
      await check("cloud", "team");
      await page.goBack();
      await check("cloud", "decisions");
      await page.goto(base + "/workspace/missing/team");
      await page.getByText("Workspace unavailable").waitFor();
      await page.getByText("Open portfolio").click();
      await page.getByText("Business portfolio", {exact:true}).waitFor();
      assert.deepEqual(errors, []);
      await page.close();
      console.log(width, "all routes and history passed");
    }
  } finally { await browser.close(); }
} finally { server.close(); lab.db.close(); }
