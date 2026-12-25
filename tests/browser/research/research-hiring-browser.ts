import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { offices } from "../../../src/contracts";
import { researchSource } from "./researchJourney";
const browser=await chromium.launch({channel:"chrome"});
try {
 for(const width of [1440,375]){
 const lab=new Lab(":memory:",false);
 lab.create("studio",offices.studio);
 const {desk,url}=await researchSource(lab);
 process.env.COMPANYOS_PUBLIC_PAGES=JSON.stringify({studio:[url]});
 const base=desk.view("studio").seats;
 const prompts:string[]=[];
 const server=serve(lab,"fixture","dist",undefined,undefined,undefined,async(_,prompt)=>{
 prompts.push(prompt);
 return {status:"ok",tokens:5,text:JSON.stringify([...base,{...base[0],name:"Dana",specialty:"Writing",hire:{remit:"Draft briefs",voice:"Brief and clear",deliverable:"A short memo",packs:["Review"]}}])};
 });
 await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
 const addr=server.address();assert(addr && typeof addr!=="string");
 const p=await browser.newPage({viewport:{width,height:940}});
 try{
 p.setDefaultTimeout(3500);
 await p.addInitScript(()=>sessionStorage.setItem("owner","fixture"));
 const root="http://127.0.0.1:"+addr.port+"/workspace/studio/";
 await p.goto(root+"team");
 await p.getByRole("button",{name:"Design team",exact:true}).press("Enter");
 await p.getByLabel("Describe your team").fill("Propose an editorial team");
 await p.getByLabel(/public research \(optional\)/).selectOption({index:1});
 const ask=p.getByRole("button",{name:/for a draft/});
 assert(await ask.isDisabled());
 await p.getByText(/Public research excerpts/).press("Enter");
 await p.locator(".inlineExcerpt input").first().press("Space");
 assert(await ask.isEnabled());
 await ask.scrollIntoViewIfNeeded();
 await p.screenshot({path:".data/hire-research-"+width+".png"});
 await ask.press("Enter");
 await p.getByText(/1 new hire/).first().waitFor();
 assert.equal(prompts.length,1);
 assert.match(prompts[0],/UNTRUSTED_PUBLIC_TEXT/);
 assert.doesNotMatch(prompts[0],/OMITTED_LINE|ONLY_RESEARCH/);
 assert.deepEqual(desk.view("studio").seats,base);
 await p.getByRole("button",{name:"Review team changes"}).press("Enter");
 await p.getByText(/A short memo/).first().waitFor();
 assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 await p.screenshot({path:".data/hire-review-"+width+".png"});
 console.log("Research hiring review",width);
 }catch(e){console.log((await p.locator("body").innerText()).slice(-820));throw e}
 finally{await p.close(); server.close();lab.db.close();}
 }
}finally{await browser.close()}
