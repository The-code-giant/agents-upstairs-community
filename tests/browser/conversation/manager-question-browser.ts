import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { OfficeService } from "../../../server/operations/officeService";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [375, 1060, 1440]) {
    const lab = new Lab(":memory:");
    const full = width !== 375;
    const replies = [
      ...(full
        ? [JSON.stringify({ action: "guide", reason: "Include an appendix" })]
        : []),
      "Draft with sources",
      JSON.stringify({ action: "finish", reason: "Checked" }),
    ];
    const calls: string[] = [];
    const invoke = async (_: unknown, text: string) => {
      calls.push(text);
      return {
        status: "ok" as const,
        tokens: 1,
        text: replies.shift() ?? "unexpected",
      };
    };
    const runner = new Runner(lab, invoke, 20, 500000);
    const desk = new OfficeService(new Conversations(runner));
    const o = "studio";
    desk.start(o, {
      id: randomUUID(),
      employee: "studio-researcher",
      goal: "Draft a guide",
      due: "",
      limit: width===1060 ? 1 : full ? 3 : 2,
      recall: false,
    });
    const p = desk.list(o)[0];
    desk.askOwner(o, p, "May I use an appendix?");
    desk.save(o, p);
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      invoke,
    );
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    assert(addr && typeof addr === "object");
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      page.setDefaultTimeout(5000);
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(
        "http://127.0.0.1:" +
          addr.port +
          "/workspace/studio/work?project=" +
          p.id +
          "&question=" +
          p.question!.id,
      );
      const button = page
        .getByRole("button", {
          name: width===1060 ? /Allow 2 more runs and let .* decide/ : full ? /Let .* decide/ : /Continue with team defaults/,
        })
        .first();
      await button.scrollIntoViewIfNeeded();
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await page.screenshot({
        path: ".data/manager-question-" + width + ".png",
      });
      await button.click();
      await button.waitFor({ state: "hidden" });
      for (let i = 0; i < 40 && desk.list(o)[0].state !== "Ready"; i++)
        await page.waitForTimeout(100);
      assert.equal(desk.list(o)[0].state, "Ready");
      assert.equal(calls.length, full ? 3 : 2);
      await page.reload();
      await page.locator("main").waitFor();
      assert.equal(await button.count(), 0);
      console.log(width, "legacy question to manager review passed");
      const robin = runner.team.apply(o, {kind:"ownerHire", role:"Researcher", name:"Robin"}).employees.at(-1)!;
      lab.db.prepare("INSERT OR REPLACE INTO reporting VALUES(?,?,?,?)")
        .run(o, robin.id, "Research", "studio-researcher");
      replies.push(JSON.stringify({action:"delegate",employee:"Maya Chen",task:"Draft plan",criteria:"One page",reason:"Lead"}),
        JSON.stringify({action:"ask",reason:"Which audience?"}));
      const id = randomUUID();
      desk.start(o,{id,goal:"Write a brief",due:"",employee:"",limit:8,recall:false});
      const project = () => desk.list(o).find(x=>x.id===id)!;
      await desk.advance(o,project());
      await desk.advance(o,project());
      assert.equal(project().leadConsultation?.stage,"Planning");
      const hold = runner.holds.employee(o,"studio-researcher");
      runner.holds.change(hold.scope,true,hold.revision);
      await desk.advance(o,project());
      assert.equal(project().actor,"studio-manager");
      await page.goto("http://127.0.0.1:"+addr.port+"/workspace/studio/work?project="+id);
      const panel = page.getByRole("region",{name:"Lead guidance"});
      await panel.getByText("Which audience?",{exact:true}).waitFor();
      assert.match(await panel.innerText(), /Paused · waiting for Maya/);
      assert.equal(await page.locator(".ownerAnswer").count(),0);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await panel.screenshot({path:".data/lead-guidance-"+width+".png"});
      console.log(width,"lead consultation pauses without an owner request");
    } finally {
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
