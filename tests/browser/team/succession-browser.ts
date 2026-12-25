import assert from "node:assert/strict";
import {chromium} from "playwright-core";
import {serve} from "../../../server/http.ts";
import {Lab} from "../../../server/lab.ts";
import {OfficeService} from "../../../server/operations/officeService.ts";
import {Conversations} from "../../../server/conversation/conversations.ts";
import {Runner} from "../../../server/runtime/runner.ts";

const browser = await chromium.launch({channel:"chrome"});
try {
  for (const width of [1440,375]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const server = serve(lab,"fixture","dist",undefined,undefined,undefined,async()=>{
      calls++;
      throw Error("Unexpected inference");
    });
    try {
      const desk = new OfficeService(new Conversations(new Runner(lab)));
      const seats = desk.view("studio").seats;
      await desk.act("studio",{kind:"structure",base:seats,seats:[
        ...seats,...["Lynn","Jordan","Remy"].map(name=>({
          name,specialty:"Writing",department:"Editorial",lead:name==="Remy"?"Lynn":"Office manager"
        }))
      ]});
      await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
      const addr=server.address();
      assert(addr && typeof addr!=="string");
      const page=await browser.newPage({viewport:{width,height:915}});
      const errors:string[]=[];
      page.on("pageerror",e=>errors.push(e.message));
      page.setDefaultTimeout(6500);
      await page.addInitScript(()=>sessionStorage.setItem("owner","fixture"));
      await page.goto("http://127.0.0.1:"+addr.port+"/workspace/studio/team");
      const inspect=(name:string)=>page.getByRole("button",{name:new RegExp("^Inspect .* "+name+" ")});
      await inspect("Lynn").click();
      const panel=page.locator(".orgInspector .departure");
      const open=panel.getByRole("button",{name:"Retire",exact:true});
      await open.click();
      const pick=panel.getByLabel("Who will they report to?");
      await pick.waitFor();
      assert.deepEqual(await pick.locator("option").allTextContents(),["Office manager","Jordan"]);
      await pick.selectOption({label:"Jordan"});
      await panel.getByText("Keep employee").click();
      await open.click();
      assert.equal(await pick.inputValue(),"");
      await pick.selectOption({label:"Jordan"});
      await panel.getByLabel("Leave a new handover note").check();
      const confirm = panel.getByRole("button",{name:"Confirm retirement",exact:true});
      assert(await confirm.isDisabled());
      await panel.getByLabel("Who should receive it?").selectOption({label:"Jordan"});
      const note = panel.getByLabel("Handover note",{exact:true});
      await note.fill("Check the style guide before editing.");
      const preview = panel.getByText("Preview handover",{exact:true});
      await preview.press("Enter");
      await panel.getByText("For Jordan · 30 days").waitFor();
      assert.equal(desk.notes.all("studio").length,0);
      await panel.getByLabel("Keep for").selectOption("7");
      assert(await confirm.isDisabled());
      await preview.click();
      await panel.getByText("For Jordan · 7 days").waitFor();
      assert.equal(await pick.locator("option:checked").innerText(),"Jordan");
      const summary = panel.locator(".departureKnowledge");
      await summary.getByText("Personal notes kept separate").scrollIntoViewIfNeeded();
      await page.screenshot({path:".data/succession-summary-"+width+".png"});
      await panel.locator(".briefPreview").scrollIntoViewIfNeeded();
      await page.screenshot({path:".data/succession-"+width+".png"});
      assert(await panel.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
      await panel.getByRole("button",{name:"Confirm retirement",exact:true}).click();
      await inspect("Lynn").waitFor({state:"detached"});
      await page.reload();
      await inspect("Remy").click();
      assert.equal(await page.getByLabel("Reports to",{exact:true}).inputValue(),"Jordan");
      const [brief]=desk.notes.all("studio");
      assert.equal(brief.note,"Check the style guide before editing.");
      assert.equal(brief.target,desk.c.people("studio").find(e=>e.name==="Jordan")!.id);
      assert(Math.abs(brief.expires!-brief.at!-7*86400000)<1000);
      assert.equal(calls,0);
      assert.deepEqual(errors,[]);
      console.log(width,"retirement, cancel, transfer and reload passed");
      await page.close();
    } finally {
      server.close();
      server.closeAllConnections();
      lab.db.close();
    }
  }
} finally {await browser.close()}
