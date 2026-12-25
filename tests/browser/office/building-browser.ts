import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { OfficeService } from "../../../server/operations/officeService";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { serve } from "../../../server/http";
import { Conversations } from "../../../server/conversation/conversations";
import { chart, organize } from "../../../server/team/organization";
import { once } from "node:events";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const count of [20, 50]) {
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
        throw Error("No AI");
      },
    );
    const runner = new Runner(lab);
    const chat = new Conversations(runner);
    const office = "studio";
    for (let i = chat.people(office).length + 1; i <= count; i++)
      runner.team.apply(office, {
        kind: "ownerHire",
        name: count === 20 && i === 16 ? "Maya Park" : "Person " + i,
        role: "Researcher",
        specialty: count === 20 && i === 16 ? "Analyst" : "Design",
      });
    const root = chat.people(office).find((p) => p.role === "Manager")!.name;
    const flat = chart(chat, office);
    const last = "Person " + count;
    const parts = flat.map((s, i) => ({
      ...s,
      department:
        count === 20
          ? i < 1
            ? "Leadership"
            : i < 9
              ? "Engineering"
              : i < 14
                ? "Creative"
                : "Insights"
          : "Engineering",
      lead: root,
    }));
    organize(chat, office, parts, true);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr === "object");
    try {
      for (const width of [1440, 375, 768, 320]) {
        const p = await browser.newPage({
          viewport: { width, height: 900 },
          reducedMotion: "reduce",
        });
        const errors: string[] = [];
        p.on("pageerror", (e) => errors.push(e.message));
        p.on("request", (r) => {
          if (r.method() !== "GET") errors.push(r.url());
        });
        await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
        p.setDefaultTimeout(4500);
        const button = (name: string) =>
          p.getByRole("button", { name, exact: true });
        await p.goto(
          "http://127.0.0.1:" + addr.port + "/workspace/studio/office",
        );
        await p.locator(".buildingRoom").first().waitFor();
        const fit = async () =>
          assert(
            await p.evaluate(
              () =>
                document.documentElement.scrollWidth <= innerWidth &&
                [...document.querySelectorAll(".mapTools,.cameraSwitch")].every(
                  (el) => el.scrollWidth <= el.clientWidth + 1,
                ),
            ),
          );
        await fit();
        const rooms = p.locator(".roomAccess");
        await p.waitForTimeout(380);
        await p.screenshot({
          path: ".data/building-" + count + "-" + width + ".png",
        });
        const bounds = await p
          .locator(".buildingGrid .colleague")
          .evaluateAll((list) =>
            list.map((el) => {
              const r = el.getBoundingClientRect();
              return [
                r.width / r.height,
                !!el.contains(
                  document.elementFromPoint(
                    r.x + r.width / 2,
                    r.y + r.height / 2,
                  ),
                ),
              ];
            }),
          );
        assert(
          bounds.length &&
            bounds.every(([r, hit]) => Math.abs(Number(r) - 0.5) < 0.02 && hit),
          JSON.stringify(bounds),
        );
        const all = new Set<string>();
        async function scan() {
          for (const room of await rooms.all()) {
            await room.press("Enter");
            const dialog = p.getByRole("dialog");
            await dialog.waitFor();
            assert(
              await dialog.evaluate(
                (el) => el.scrollWidth <= el.clientWidth + 1,
              ),
            );
            for (const name of await dialog
              .locator(".buildingMember strong")
              .allTextContents())
              all.add(name);
            await p.keyboard.press("Escape");
            assert(await room.evaluate((el) => el === document.activeElement));
          }
        }
        await scan();
        if (count === 50) {
          assert.equal(all.size, 36);
          await button("Next rooms").click();
          await p.locator(".roomSign").filter({ hasText: "Floor 5" }).waitFor();
          await scan();
          await p.reload();
          await p.locator(".roomSign").filter({ hasText: "Floor 5" }).waitFor();
          await button("Departments").click();
          await p
            .locator(".roomSign")
            .filter({ hasText: "Engineering" })
            .waitFor();
          await p.screenshot({ path: ".data/big-dept-" + width + ".png" });
        }
        assert.equal(all.size, count);
        assert.equal(await p.locator(".floorPicker:visible").count(), 0);
        const room = rooms.filter({
          hasText: count === 20 ? "Insights" : "Engineering",
        });
        await room.press("Enter");
        await p
          .getByRole("dialog")
          .getByRole("button", { name: "Message " + last, exact: true })
          .click();
        const field = p.getByLabel("Message " + last, { exact: true });
        await field.fill("Keep this draft");
        await button("All rooms").click();
        assert.equal(await p.locator(".roomZone").count(), 10);
        await button(count === 50 ? "Floors" : "Departments").click();
        await fit();
        assert.equal(await field.inputValue(), "Keep this draft");
        if (count === 20 && (width === 1440 || width === 375)) {
          await room.press("Enter");
          await p.route("**/api/studio/workflows", async (route) => {
            const response = await route.fetch();
            const data = await response.json();
            data.reporting = data.roster.map(
              (e: { id: string }, i: number) => ({
                id: e.id,
                department: "New group " + ((i % 6) + 1),
              }),
            );
            await route.fulfill({ response, json: data });
          });
          await p
            .getByText(/This group has changed/)
            .waitFor({ timeout: 7000 });
          assert.equal(await p.locator(".buildingMember").count(), 0);
          await p.keyboard.press("Escape");
          await button("Next rooms").press("Enter");
          await p
            .locator(".roomSign")
            .filter({ hasText: "New group 6" })
            .waitFor();
          await button("Previous rooms").press("Enter");
          await p
            .locator(".roomSign")
            .filter({ hasText: "New group 1" })
            .waitFor();
          await p.route("**/api/studio/workflows", (route) =>
            route.fulfill({ status: 423, json: {} }),
          );
          await p
            .locator(
              ".buildingRoom .colleague[aria-description*='Office paused']",
            )
            .first()
            .waitFor({ timeout: 7000 });
          await p.route("**/api/studio/workflows", (route) =>
            route.fulfill({ status: 503, json: {} }),
          );
          await p.getByText(/Office unavailable/).waitFor({ timeout: 7000 });
          assert.equal(await rooms.count(), 0);
        }
        assert.deepEqual(errors, []);
        await p.close();
        console.log(count, width, "passed");
      }
      if(count===20){
        const service = new OfficeService(chat);
        const employee = chat.people(office).find(e=>e.name==="Maya Park")!.id;
        service.start(office,{id:randomUUID(),employee,goal:"Website audit",due:"",limit:4,recall:false});
        const task = service.list(office)[0];
        service.askOwner(office,task,"I need the traffic report to finish the audit.","2026-03");
        service.save(office,task);
        const page = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:"reduce"});
        page.setDefaultTimeout(7000);
        const writes:string[]=[];
        page.on("request",r=>{if(r.method()!=="GET") writes.push(r.url())});
        await page.addInitScript(()=>sessionStorage.setItem("owner","fixture"));
        await page.goto("http://127.0.0.1:"+addr.port+"/workspace/studio/office");
        const room = page.locator(".roomAccess").filter({hasText:"Insights"}).filter({hasText:"1 waiting"});
        const draft = page.locator(".hqDesk textarea").first();
        await draft.fill("My private draft");
        await room.press("Enter");
        const modal=page.getByRole("dialog");
        const feature=modal.locator(".roomDecision");
        await feature.getByText("Maya Park",{exact:true}).waitFor();
        await feature.getByText("Report · 2026-03").waitFor();
        const directory = modal.getByText("View all 5 people");
        await directory.waitFor();
        const map=await page.locator(".mapFrame").boundingBox();
        const drawer=await modal.boundingBox();
        assert(drawer && map && drawer.x>=map.x+map.width-1,JSON.stringify({map,drawer}));
        await page.screenshot({path:".data/insights-1440.png"});
        await directory.press("Enter");
        assert.equal(await modal.locator(".buildingMember:visible").count(),5);
        await page.keyboard.press("Escape");
        assert.equal(await draft.inputValue(),"My private draft");
        assert(await room.evaluate(el=>el===document.activeElement));
        await room.press("Enter");
        await page.setViewportSize({width:375,height:812});
        await feature.waitFor();
        await page.screenshot({path:".data/insights-375.png"});
        service.save(office,service.list(office)[0]);
        await modal.getByText(/This request changed/).waitFor();
        assert.equal(await feature.count(),0);
        assert.equal(await modal.locator(".buildingMember:visible").count(),5);
        await page.keyboard.press("Escape");
        assert.equal(await draft.inputValue(),"My private draft");
        await room.press("Enter");
        await feature.getByRole("button",{name:"Message Maya Park"}).click();
        await page.getByLabel("Message Maya Park",{exact:true}).waitFor();
        assert.deepEqual(writes,[]);
        await page.close();
        console.log("Report, roster, retained draft, stale revision and message passed");
      }
      assert.equal(calls, 0);
    } finally {
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
