import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { auditWork } from "../shared/workAccess";
const lab = new Lab(":memory:", true);
const server = serve(lab, "fixture", "dist");
server.listen(0, "127.0.0.1");
await once(server, "listening");
const addr = server.address();
assert(addr && typeof addr === "object");
const base = "http://127.0.0.1:" + addr.port;
const browser = await chromium.launch({ channel: "chrome" });
const errors: string[] = [];
try {
  assert.equal((await fetch(base + "/api/studio/usage/0")).status, 401);
  lab.db
    .prepare("INSERT OR REPLACE INTO office_caps VALUES(?,?)")
    .run("studio", 60);
  for (let i = 0; i < 24; i++) {
    const at = Date.now() - 3600000 * i - 150000;
    for (const j of [0, 1])
      lab.db
        .prepare("INSERT INTO reservations VALUES(?,?,?,?)")
        .run(i * 2 + j, at + j * 1000, "test" + i, "codex");
    const attempts = [
      {
        at,
        engine: "codex",
        path: "codex-cli",
        status: "ok",
        tokens: 500 + 100 * ((i * 3) % 11),
        usage: {
          input: 400,
          output: 100 + 100 * ((i * 3) % 11),
          cachedInput: 320,
        },
      },
      {
        at: at + 1000,
        engine: "ollama",
        path: "ollama",
        status: "ok",
        tokens: 200 + ((i * 7) % 9) * 50,
      },
    ];
    lab.db.prepare("INSERT INTO work VALUES(?,?,?,?)").run(
      "test" + i,
      "studio",
      "event" + i,
      JSON.stringify({
        employee: "studio-researcher",
        attempts,
        state: "Finished",
        goal: "hidden content",
      }),
    );
  }
  const endpoint=base+"/api/studio/usage/0?days=";
  assert.equal((await fetch(endpoint+"7")).status,401);
  for(const invalid of ["3","7&days=30","30&end="+(Date.now()+3600000),"7&end="+(Date.now()-7200000)]) {
    assert(!(await fetch(endpoint+invalid,{headers:{authorization:"Bearer fixture"}})).ok,invalid);
  }
  for(let i=0;i<31;i++) {
    lab.db.prepare("INSERT INTO work VALUES(?,?,?,?)").run(
      "past"+i,"studio","past-event"+i,JSON.stringify({
        employee:"studio-researcher",state:"Finished",goal:"private",
        attempts:[{at:Date.now()-3600000*24*(i===0?9:3),engine:"codex",path:"codex-cli",tokens:10,status:"ok"}]
      }));
  }
  for (const width of [1440, 375, 768, 1512, 1920, 2560]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 375 ? 800 : 960 },
    });
    try {
      page.setDefaultTimeout(4800);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript({
        content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
      });
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      let writes = 0;
      page.on("request", (r) => {
        if (r.method() !== "GET") writes++;
      });
      await page.goto(base + "/workspace/studio/usage");
      const home = page.locator(".usageHome");
      await home.getByText(/48 attempts/).waitFor();
      assert.equal(await home.locator(".barTrack button").count(), 24);
      assert(
        await home.locator(".barTrack").evaluate((track) => {
          const ticks = [...track.querySelectorAll(".tickLabel")];
          return (
            ticks.length === 6 &&
            ticks.every(
              (t) =>
                t.getBoundingClientRect().height <= 16 &&
                t.getBoundingClientRect().bottom <=
                  track.getBoundingClientRect().bottom + 1,
            )
          );
        }),
      );
      await page.screenshot({ path: ".data/usage-overview-" + width + ".png" });
      await home.locator(".barTrack button").first().press("Enter");
      assert.equal(
        await home
          .locator(".barTrack button")
          .first()
          .getAttribute("aria-pressed"),
        "true",
      );
      await home.locator("summary").first().press("Enter");
      await home
        .getByText(/320 cached within input/)
        .first()
        .waitFor();
      await home
        .getByText(/Retry 1/)
        .first()
        .waitFor();
      await auditWork(page, width, "usage drilldown", errors);
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      const period=home.getByRole("combobox",{name:"Period",exact:true});
      await period.selectOption("7");
      await home.getByText(/78 attempts/).waitFor();
      assert.equal(await home.locator(".barTrack button").count(),7);
      await home.getByText(/48 of 60 runs/).waitFor();
      const end=await home.locator(".usagePlot > small").innerText();
      await home.getByText("Older tasks").click();
      await home.getByText("Page 2",{exact:false}).waitFor();
      assert.equal(await home.locator(".usagePlot > small").innerText(),end);
      assert.equal(await home.locator("summary").count(),4);
      await period.selectOption("30");
      await home.getByText(/79 attempts/).waitFor();
      assert.equal(await home.locator(".barTrack button").count(),30);
      assert.equal(await home.locator("summary").count(),50);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await home.locator(".barTrack button").first().press("Enter");
      await home.locator(".hourRead").getByText(/24 hours ending/).waitFor();
      await home.locator(".barTrack button").last().press("Enter");
      await page.screenshot({path:".data/usage-month-"+width+".png"});
      await auditWork(page,width,"rolling monthly usage",errors);
      await period.selectOption("1");
      await home.getByText(/48 attempts/).waitFor();
      await page.route("**/api/studio/usage/0", (r) => r.abort(), { times: 1 });
      await home.getByRole("button", { name: "Refresh", exact: true }).click();
      await home.getByText(/Could not refresh/).waitFor();
      await home.getByText("Retry connection").click();
      await home.getByText("Retry connection").waitFor({ state: "detached" });
      await page.getByLabel("Company", { exact: true }).selectOption("cloud");
      await page.getByText("No AI attempts in this window.").waitFor();
      assert.equal(await home.locator("summary").count(), 0);
      assert.equal(writes, 0);
      console.log(width, errors.length);
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
