import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { auditWork } from "../shared/workAccess";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { Notebook } from "../../../server/knowledge/notebook";
const browser = await chromium.launch({ channel: "chrome" });
const lab = new Lab(":memory:", true);
let calls = 0;
const notes = new Notebook(
  new Conversations(
    new Runner(lab, async () => {
      calls++;
      throw Error();
    }),
  ),
);
notes.edit("cloud", {
  scope: "owner",
  target: "owner",
  text: "Other workspace marker",
});
notes.edit("studio", {
  scope: "owner",
  target: "owner",
  text: "Founder planning notes",
});
notes.edit("studio", {
  scope: "preference",
  target: "studio",
  text: "Cite each source before making a recommendation.",
});
notes.edit("studio", {
  scope: "person",
  target: "studio-researcher",
  text: "Compare full months\nUse complete reporting periods. Flag missing dates and avoid attributing changes to a campaign without evidence.",
  days: 30,
});

import { Vault } from "../../../server/workspace/vault";
const vault = new Vault(lab);
for (let i = 0; i < 52; i++)
  vault.handle("studio", {
    kind: "save",
    draft: {
      source: "Audit source " + i,
      text: "Shared reference number " + i,
    },
  });
const base = vault.handle("studio", {
  kind: "save",
  draft: { source: "Traffic handbook", text: "Old version" },
})[0];
vault.handle("studio", {
  kind: "save",
  previous: base.id,
  days: 7,
  draft: {
    source: base.source,
    text: "Compare only complete reporting periods. Include the source and flag missing days.",
  },
});
vault.handle("cloud", {
  kind: "save",
  draft: { source: "Private cloud file", text: "Other office content" },
});
assert.equal(vault.read("studio").length, 50);
assert.equal(vault.read("studio", "reference").length, 3);
const server = serve(
  lab,
  "fixture",
  "dist",
  undefined,
  undefined,
  undefined,
  async () => {
    calls++;
    throw Error("No provider");
  },
  undefined,
  true,
);
const failures: string[] = [];
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  for (const width of [375, 768, 1440]) {
    const page = await browser.newPage({
      viewport: { width, height: 800 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => {
      console.error(e.message);
      failures.push(e.message);
    });
    await page.addInitScript({
      content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
    });
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    const check = (label: string) => auditWork(page, width, label, failures);
    const path =
      "http://127.0.0.1:" + address.port + "/workspace/studio/memory";
    await page.goto(path);
    const desk = page.locator("#company-notebook .knowledgeGrid"),
      reader = desk.locator(".kReader");
    const button = (name: string) =>
      desk.getByRole("button", { name, exact: true });
    await reader.getByText(/Use complete reporting/).waitFor();
    await page.screenshot({ path: ".data/knowledge-" + width + ".png" });
    assert(!(await desk.innerText()).includes("Other workspace marker"));
    assert((await reader.innerText()).includes("Expires"));
    assert(await desk.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
    await check("notebook");
    const grip=desk.getByRole("separator",{name:"Navigation panel width"});
    const end=desk.getByRole("separator",{name:"Reading panel boundary"});
    const key="panel-widths-v1:notebook";
    if(width===1440){
      const area=await desk.boundingBox();
      const left=await grip.boundingBox();
      assert(area&&left);
      await page.mouse.move(left.x+7,left.y+140);
      await page.mouse.down();
      await page.mouse.move(left.x+7+area.width*.04,left.y+140,{steps:5});
      await page.mouse.up();
      assert.equal(await grip.getAttribute("aria-valuenow"),"25");
      await end.press("End");
      assert.equal(await end.getAttribute("aria-valuenow"),"70");
      await page.reload();
      await reader.getByText(/Use complete reporting/).waitFor();
      assert.equal(await page.evaluate(k=>localStorage.getItem(k),key),"[25,70]");
      assert.equal(await grip.getAttribute("aria-valuenow"),"25");
      assert.equal(await end.getAttribute("aria-valuenow"),"70");
      const graph=desk.locator(".kMap");
      await graph.locator(".kEdges path").waitFor({state:"attached"});
      const old=await graph.locator(".kEdges path").getAttribute("d");
      await end.press("Home");
      assert.equal(await end.getAttribute("aria-valuenow"),"60");
      await page.waitForFunction(previous=>document.querySelector(".kMap .kEdges path")?.getAttribute("d")!==previous,old);
      const grab=await end.boundingBox();
      assert(grab);
      await end.focus();
      await page.mouse.move(grab.x+7,grab.y+160);
      await page.mouse.down();
      await page.mouse.move(grab.x+90,grab.y+160);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      assert.equal(await end.getAttribute("aria-valuenow"),"60");
      await grip.press("Shift+ArrowRight");
      assert.equal(await grip.getAttribute("aria-valuenow"),"25");
      await page.setViewportSize({width:390,height:800});
      assert(!await grip.isVisible());
      assert(await desk.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await page.setViewportSize({width,height:800});
      await grip.press("Enter");
      assert.equal(await page.evaluate(k=>localStorage.getItem(k),key),"[21,61]");
      await page.evaluate(k=>localStorage.setItem(k,"[-10,500]"),key);
      await page.reload();
      await reader.getByText(/Use complete reporting/).waitFor();
      assert.equal(await grip.getAttribute("aria-valuenow"),"21");
      await page.evaluate(()=>{Storage.prototype.setItem=()=>{throw Error("unavailable")}});
      await grip.press("ArrowRight");
      assert.equal(await grip.getAttribute("aria-valuenow"),"22");
      await page.reload();
      await reader.getByText(/Use complete reporting/).waitFor();
    } else assert(!await grip.isVisible());
    const map = desk.locator(".kMap");
    const labels = await map.innerText();
    const zoom = button("Zoom in");
    const height = async () => (await map.locator(".kCentral").boundingBox())!.height;
    const before = await height();
    for (let i=0;i<6;i++) await zoom.press("Enter");
    assert.equal(await desk.locator(".mapTools output").innerText(),"150%");
    assert(await height()>before);
    assert(await map.evaluate(el=>{
      const area=el.getBoundingClientRect();
      const nodes=Array.from(el.querySelectorAll(".kNode"),node=>node.getBoundingClientRect());
      const path=el.querySelector(".kEdges path");
      const coords=path?.getAttribute("d")?.split("M").filter(Boolean);
      return coords?.length===nodes.length-1 && nodes.every((r,i)=>
        r.left>=area.left-1 && r.right<=area.right+1 &&
        nodes.slice(i+1).every(b=>r.right<=b.left+1 || b.right<=r.left+1 || r.bottom<=b.top+1 || b.bottom<=r.top+1)
      ) && coords.every((entry,i)=>{
        const segment = document.createElementNS("http://www.w3.org/2000/svg","path");
        segment.setAttribute("d","M"+entry);
        const {x,y}=segment.getPointAtLength(segment.getTotalLength());
        const node=nodes[i===0?0:i+1];
        return Math.abs(x+area.left-node.left-node.width/2)<2 && Math.abs(y+area.top-node.top-node.height/2)<2;
      });
    }),"graph nodes or edges displaced at "+width);
    if (width===375) {
      const title = map.locator(".kCentral b");
      const previous = await title.innerText();
      await title.evaluate(el=>el.textContent="QuarterlyCampaignReview".repeat(5));
      assert(await map.evaluate(el=>el.scrollWidth<=el.clientWidth+1),"long title exceeds map");
      await title.evaluate((el,value)=>el.textContent=value,previous);
    }
    await zoom.press("0");
    assert.equal(await height(),before);
    for(let i=0;i<3;i++) await zoom.press("-");
    assert.equal(await desk.locator(".mapTools output").innerText(),"80%");
    await button("Reset graph zoom").press("Enter");
    assert.equal(await height(),before);
    await button("List").press("Enter");
    assert.equal(await desk.locator(".kList").innerText(), labels);
    await button("Graph").press("Enter");
    await desk.getByRole("button", { name: /Personal 1/ }).press("Enter");
    await reader.getByText("Founder planning notes").waitFor();
    await button("New note").press("Enter");
    const field = page.getByLabel("Scoped note");
    assert.equal(
      await page.getByLabel("Remember for").inputValue(),
      JSON.stringify(["owner", "owner"]),
    );
    await field.fill("a".repeat(799));
    await button("Bold").press("Enter");
    await reader.getByText(/would exceed 800/).waitFor();
    assert.equal((await field.inputValue()).length,799);
    await field.fill("Full months");
    await field.selectText();
    await field.press("Control+b");
    assert.equal(await field.inputValue(),"**Full months**");
    await button("Bold").press("Enter");
    assert.equal(await field.inputValue(),"Full months");
    await field.press("ArrowRight");
    await button("Insert table").press("Enter");
    assert((await field.inputValue()).includes("| Column 1 |"));
    const formatted = "Compare full months\nCompare **complete periods** only.\n| Month | Visits |\n| --- | --- |\n| February | 1,000 |\n| March | 1,120 |\n- Exclude April\n<img src='/never-fetch'> [external](https://example.invalid)";
    await field.fill(formatted);
    await button("Preview").press("Enter");
    await reader.getByRole("cell",{name:"1,120"}).waitFor();
    assert.equal(await reader.locator(".noteBody img,.noteBody a").count(),0);
    assert.equal(await reader.locator(".noteBody strong").innerText(),"complete periods");
    assert.equal(await reader.locator(".noteBody li").innerText(),"Exclude April");
    await check("Markdown preview");
    await button("Write").press("Enter");
    assert.equal(await field.inputValue(),formatted);
    await field.fill(formatted.split("<img")[0].trim());
    await button("Preview").press("Enter");
    await page.waitForFunction(()=>{
      const box = document.querySelector(".noteFormat")?.getBoundingClientRect();
      return !!box && box.top>=72 && box.bottom<window.innerHeight-64;
    });
    await page.screenshot({path:".data/note-format-"+width+".png"});
    for(const action of ["Write","Remember"]) assert(await button(action).evaluate(el=>{
      const r=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }));
    await button("Write").press("Enter");
    assert.equal(await field.inputValue(),formatted.split("<img")[0].trim());
    for (const [label,expected] of [
        ["Heading","## Monthly"],["Bullet list","- Monthly"],["Italic","*Monthly*"],["Inline code","`Monthly`"],
    ]){
      await field.fill("Monthly");
      await field.selectText();
      await button(label).press("Enter");
      assert.equal(await field.inputValue(),expected);
      await button(label).press("Enter");
      assert.equal(await field.inputValue(),"Monthly");
    }
    await field.fill("Unsent example");
    if(width===1440) {
      await end.press("ArrowRight");
      assert.equal(await field.inputValue(),"Unsent example");
      await end.press("Enter");
    }
    await check("editor");
    const query = page.getByLabel("Search notebook");
    await query.fill("no-such-phrase");
    await reader.getByText("No matches").waitFor();
    await query.fill("");
    await desk.getByRole("button", { name: /All records/ }).click();
    await query.fill("missing dates");
    await desk.locator(".kResults button").press("Enter");
    await reader.getByText(/Use complete reporting/).waitFor();
    assert(await reader.evaluate((e) => document.activeElement === e));
    await button("New note").press("Enter");
    assert.equal(await field.inputValue(), "Unsent example");
    await button("Files").press("Enter");
    await page.locator("#company-library:focus").waitFor();
    assert(
      await page
        .locator("#company-library")
        .evaluate((e) => document.activeElement === e),
    );
    const files = page.locator("#company-library"),
      doc = files.locator(".kReader");
    const fileButton = (name: string) =>
      files.getByRole("button", { name, exact: true });
    const find = files.getByLabel("Find references");
    await doc.getByText("Traffic handbook", { exact: true }).waitFor();
    assert.equal(await files.locator(".kResults button").count(), 20);
    assert(!page.url().includes("handbook"));
    await page.screenshot({ path: ".data/shared-files-" + width + ".png" });
    await check("files");
    const fileLabels = await files.locator(".kMap").innerText();
    await fileButton("Zoom in").press("Enter");
    assert.equal(await files.locator(".mapTools output").innerText(),"110%");
    await fileButton("List").click();
    assert.equal(await files.locator(".mapTools").count(),0);
    assert.equal(await files.locator(".kList").innerText(), fileLabels);
    await fileButton("Graph").click();
    await files.getByRole("button", { name: /Revised 1/ }).click();
    await files.locator(".kResults button:only-child").waitFor();
    await files.getByRole("button", { name: /All files 53/ }).click();
    await fileButton("Next").waitFor();
    await fileButton("Next").click();
    await doc.getByText("Audit source 32", { exact: true }).waitFor();
    await fileButton("Next").click();
    await files
      .locator(".kResults button")
      .filter({ hasText: /Audit source 0/ })
      .click();
    await doc.getByText("Shared reference number 0", { exact: true }).waitFor();
    // Hold the first search through completion of a newer one. Aborted
    // responses must never replace the active result or trigger a retry.
    let release!: () => void, started!: () => void, finished!: () => void;
    const slow = new Promise<void>((r) => (release = r)),
      pending = new Promise<void>((r) => (started = r)),
      done = new Promise<void>((r) => (finished = r));
    await page.route(
      "**/studio/notes",
      async (route) => {
        started();
        try {
          await slow;
          await route.fulfill({
            json: {
              page: 0,
              size: 20,
              counts: { all: 0, revised: 0, expiring: 0 },
              rows: [],
            },
          });
        } finally {
          finished();
        }
      },
      { times: 1 },
    );
    await find.fill("unavailable");
    await find.press("Enter");
    await pending;
    await find.fill("handbook");
    await find.press("Enter");
    await doc.getByText("Traffic handbook", { exact: true }).waitFor();
    release();
    await done;
    await fileButton("Revise").waitFor();
    await find.fill("Private cloud file");
    await find.press("Enter");
    await doc.getByText("No matching files").waitFor();
    assert.equal(await files.locator(".mapTools,.kEdges").count(),0);
    assert(!page.url().includes("cloud"));
    await page.route("**/studio/notes", (route) => route.abort(), { times: 1 });
    await find.fill("handbook");
    await find.press("Enter");
    await fileButton("Retry files").waitFor();
    assert.equal(await files.locator(".kNode,.mapTools,.kEdges").count(), 0);
    await fileButton("Retry files").press("Enter");
    await fileButton("Previous versions").click();
    await doc.getByText("Old version").waitFor();
    await fileButton("Revise").click();
    const excerpt = files.getByLabel("Note excerpt");
    await excerpt.fill("Unsent file draft");
    await check("file history and editor");
    assert(await files.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
    await page.goBack();
    await field.waitFor();
    assert.equal(await field.inputValue(), "Unsent example");
    await page.goForward();
    await excerpt.waitFor();
    assert.equal(await excerpt.inputValue(), "Unsent file draft");
    await fileButton("Cancel revision").click();
    await page.reload();
    await doc.getByText("Traffic handbook", { exact: true }).waitFor();
    await files.getByRole("button", { name: /Expiring 1/ }).click();
    await files.locator(".kResults button:only-child").waitFor();
    await page.clock.install();
    await page.reload();
    await doc.getByText("Traffic handbook", { exact: true }).waitFor();
    await fileButton("Revise").click();
    await page.clock.fastForward(8 * 86400000);
    await files.getByText(/Its draft was cleared/).waitFor();
    assert.equal(await excerpt.inputValue(), "");
    await doc.getByText("Audit source 51", { exact: true }).waitFor();
    assert(!(await files.innerText()).includes("Traffic handbook"));

    await page.goto(path);
    await reader.getByText(/Use complete reporting/).waitFor();
    await page.clock.fastForward(16 * 86400000);
    await page.clock.fastForward(16 * 86400000);
    await reader
      .getByText(/Use complete reporting/)
      .waitFor({ state: "detached" });
    assert(!(await desk.innerText()).includes("Compare full months"));
    await button("New note").press("Enter");
    await field.fill(formatted);
    await button("Preview").press("Enter");
    await button("Remember").click();
    await reader.getByText("Private · excluded from AI recall").waitFor();
    await reader.getByRole("cell",{name:"February"}).waitFor();
    await button("Show original text").press("Enter");
    assert.equal(await reader.locator(".noteRaw").textContent(),formatted);
    const saved=notes.all("studio").find(n=>n.note===formatted);
    assert(saved && saved.scope==="owner"&&saved.target==="owner");
    assert(!notes.all("cloud").some(n=>n.note===formatted));
    await button("Correct note").press("Enter");
    const fix=reader.getByLabel("Corrected note");
    await fix.fill("Review delivery each Friday");
    await button("Review impact").press("Enter");
    await button("Back to edit").press("Enter");
    assert.equal(await fix.inputValue(),"Review delivery each Friday");
    await fix.press("Escape");
    assert(notes.all("studio").some(n=>n.id===saved.id));
    await button("Correct note").press("Enter");
    assert.equal(await fix.inputValue(),formatted);
    await fix.fill("Review delivery each Monday");
    await button("Review impact").press("Enter");
    await button("Confirm correction").waitFor();
    assert(!(await button("Copy to company library").isVisible()));
    assert(!(await button("Forget lesson or note").isVisible()));
    await reader.locator(".noteCorrection").scrollIntoViewIfNeeded();
    await page.screenshot({path:".data/note-correction-"+width+".png"});
    await check("correct note");
    await button("Confirm correction").press("Enter");
    await reader.locator(".noteCorrection").waitFor({state:"detached"});
    const corrected=notes.all("studio").find(n=>n.note==="Review delivery each Monday");
    assert(corrected&&corrected.scope==="owner"&&!notes.all("studio").some(n=>n.id===saved.id));
    await button("New note").press("Enter");
    assert.equal(await field.inputValue(),"");
    notes.edit("studio",{remove:corrected.id});
    assert.equal(calls, 0);
    console.log(width, failures);
    await page.close();
  }
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
assert.deepEqual(failures, []);
