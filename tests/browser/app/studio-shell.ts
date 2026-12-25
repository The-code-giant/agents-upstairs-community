import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";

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
server.listen(0, "127.0.0.1");
await once(server, "listening");
const browser = await chromium.launch({ channel: "chrome" });
try {
  const a = server.address();
  assert(a && typeof a === "object");
  for (const width of [375, 768, 1024, 1440, 1512, 1920, 2560]) {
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
    await p.locator(".mapFrame").waitFor();
    await fit();
    const trigger = p.locator(".directoryTrigger");
    const directory = p.getByRole("dialog", { name: "Workspace directory" });
    await trigger.press("Enter");
    await directory.waitFor();
    assert(await directory.evaluate(el => el.scrollWidth <= el.clientWidth && el.contains(document.activeElement)));
    await p.keyboard.press("Shift+Tab");
    await p.keyboard.press("Tab");
    assert(await directory.evaluate(el => el.contains(document.activeElement)));
    if ([375,1440].includes(width)) await p.screenshot({path:".data/directory-"+width+".png"});
    await p.keyboard.press("Escape");
    await directory.waitFor({state:"hidden"});
    assert(await trigger.evaluate(el => el === document.activeElement));
    await trigger.click();
    await p.mouse.click(2,2);
    await directory.waitFor({state:"hidden"});
    await trigger.click();
    await directory.getByRole("button",{name:"People",exact:true}).click();
    await p.waitForURL("**/studio/team");
    await p.goto("http://127.0.0.1:"+a.port+"/workspace/studio/office?view=focus&person=previous");
    await trigger.click();
    const select = directory.getByLabel("Choose company");
    const other = await select.locator("option").evaluateAll(list => list.map(el => (el as HTMLOptionElement).value).find(id=>id!=="studio"));
    assert(other);
    await select.selectOption(other);
    await directory.getByRole("button",{name:"Switch",exact:true}).click();
    await p.waitForURL("**/"+other+"/office");
    assert(!p.url().includes("previous"));
    await p.getByLabel("Company", {exact:true}).selectOption("studio");
    await p.locator(".mapFrame").waitFor();
    const art = await p.locator(".mapFrame").boundingBox();
    assert(art && art.y < 200);
    console.log(width, art);
    await p.getByLabel("Company", { exact: true }).focus();
    await p.keyboard.press("Tab");
    assert.equal(
      await p.evaluate(
        () =>
          document.activeElement?.getAttribute("aria-label") ||
          document.activeElement?.textContent?.trim(),
      ),
      width > 1020 ? "Living Office" : "Search company",
    );
    await button("Questions for you").click();
    await p
      .locator(".findKinds button[aria-pressed=true]")
      .filter({ hasText: "Questions" })
      .waitFor();
    await p.keyboard.press("Escape");
    await button("Run controls").click();
    await p.getByRole("dialog", { name: "Run controls" }).waitFor();
    await p.keyboard.press("Escape");
    if (width > 1020) {
      await button("Expand navigation").press("Enter");
      await fit();
      await p.reload();
      await button("Collapse navigation").click();
      const divider = p.locator(".officeDivider");
      await divider.press("Home");
      await divider.press("ArrowRight");
      assert.equal(await divider.getAttribute("aria-valuenow"), "38");
      await divider.press("Home");
      assert.equal(await divider.getAttribute("aria-valuenow"), "35");
      const d = await divider.boundingBox();
      assert(d);
      await p.mouse.move(d.x + d.width / 2, d.y + 10);
      await p.mouse.down();
      await p.mouse.move(d.x + 115, d.y + 10, { steps: 4 });
      await p.mouse.up();
      const size = await divider.getAttribute("aria-valuenow");
      assert(Number(size) > 35);
      await p.reload();
      await divider.waitFor();
      assert.equal(await divider.getAttribute("aria-valuenow"), size);
    } else {
      await button("Company menu").click();
      await p.keyboard.press("Escape");
      await button("Company menu").waitFor();
      assert.equal(
        await button("Company menu").getAttribute("aria-expanded"),
        "false",
      );
    }
    const chat = p.locator(".hqDesk textarea").first();
    await chat.fill("Private draft");
    await button("Hide conversation").click();
    await chat.waitFor({ state: "hidden" });
    await fit();
    await button("Focus").click();
    assert.equal(await chat.inputValue(), "Private draft");
    await button("Hide conversation").click();
    await button("Living Office").click();
    await button("Show conversation").click();
    assert.equal(await chat.inputValue(), "Private draft");
    await button("Focus").click();
    await button("Show conversation").waitFor();
    await p
      .locator("#companyNav")
      .getByRole("button", { name: "Work", exact: true })
      .click();
    await p.route(
      "**/api/studio/desk",
      async (r) => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        await r.continue();
      },
      { times: 1 },
    );
    await button("Ask CEO").click();
    await chat.waitFor();
    await p.waitForFunction(() =>
      document.activeElement?.matches(".hqDesk textarea"),
    );
    await fit();
    if (width === 375 || width === 1440) {
      await button("Activity").click();
      await button("Hide conversation").click();
      await p.reload();
      await p
        .locator(".hqTabs [aria-pressed=true]")
        .filter({ hasText: "Activity" })
        .waitFor();
      await button("Chat").click();
      await chat.fill("Studio only");
      if (width === 1440) await button("Expand navigation").click();
      const company = p.getByLabel("Company", { exact: true });
      await company.selectOption("cloud");
      await p.waitForURL(/cloud\/office/);
      await chat.waitFor();
      assert.equal(await chat.inputValue(), "");
      if (width === 1440) await button("Expand navigation").waitFor();
      await company.selectOption("studio");
      if (width === 1440) await button("Collapse navigation").waitFor();
      await p.route("**/api/holds", (r) => r.fulfill({ status: 503 }));
      await p.route("**/api/studio/workflows", (r) =>
        r.fulfill({ status: 423 }),
      );
      await p.reload();
      await p.getByText(/Office access paused/).waitFor();
      await p.locator(".holdStatus").filter({ hasText: "Check" }).waitFor();
      await p.unroute("**/api/holds");
      await p.route("**/api/holds", (r) =>
        r.fulfill({ json: [{ scope: "studio", held: true, running: 0, pendingRequests: 3, pendingPatches: 1, pendingReads: 1, overdueRequests: 1 }] }),
      );
      await p.unroute("**/api/studio/workflows");
      await p.route("**/api/studio/workflows", async (r) => {
        const response = await r.fetch();
        const data = await response.json();
        await r.fulfill({ json: { ...data, roster: data.roster.slice(0, 1) } });
      });
      await p.reload();
      await p.locator(".holdStatus").filter({ hasText: "Paused" }).waitFor();
      await button("AI runs paused").press("Enter");
      const controls = p.getByRole("dialog", {name:"Run controls"});
      await controls.getByText(/Cancellation is taking longer/).waitFor();
      await controls.getByText(/3 pending requests · 1 tool read · 1 file check · 1 for AI/).waitFor();
      assert(await button("Resume this company").isDisabled());
      assert(await controls.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await controls.screenshot({path:".data/model-pause-"+width+".png"});
      await p.keyboard.press("Escape");
      await button("Show conversation").click();
      await chat.waitFor();
      await fit();
    }
    assert.deepEqual(errors, []);
    await p.close();
  }
  assert.equal(calls, 0);
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
