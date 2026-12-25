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
    const replies = [
      JSON.stringify({
        action: "assign",
        employee: "Maya Chen",
        task: "Prepare guide",
        criteria: "Cite evidence",
        reason: "Research",
      }),
      JSON.stringify({
        action: "ask",
        reason: "Should I include an appendix?",
      }),
      JSON.stringify({ action: "guide", reason: "Use a concise appendix." }),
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
    const desk = new OfficeService(new Conversations(new Runner(lab, invoke)));
    const o = "studio";
    desk.start(o, {
      id: randomUUID(),
      employee: "",
      goal: "Draft a guide",
      due: "",
      limit: 5,
      recall: false,
    });
    const current = () => desk.list(o)[0];
    await desk.advance(o, current());
    await desk.advance(o, current());
    const p = current(),
      ticket = p.tickets[0].id;
    await desk.act(o, {
      kind: "taskDeadline",
      project: p.id,
      revision: p.revision,
      ticket,
      version: 0,
      due: Date.UTC(2020, 1, 1),
    });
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
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/inbox",
      );
      await page.getByText("Tasks & team", { exact: true }).click();
      const card = page
        .locator(".personProject")
        .filter({ hasText: "Waiting for manager guidance" });
      await card.getByText(/Task overdue/).waitFor();
      assert.doesNotMatch(await card.innerText(), /appendix/i);
      await card.getByRole("button", { name: /Draft a guide/ }).press("Enter");
      await page.locator("#ticket-" + ticket + ":focus").waitFor();
      const panel = page.getByRole("region", { name: "Team guidance" });
      await panel.getByText("Should I include an appendix?").waitFor();
      await panel.getByText(/Task overdue/).waitFor();
      await page
        .getByText(/Office manager · Answer the writer/)
        .first()
        .waitFor();
      await panel.screenshot({ path: ".data/guidance-" + width + ".png" });
      assert(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      assert.equal(calls.length, 2);
      await desk.advance(o, current());
      await page.reload();
      await panel.getByText("Manager guidance received").waitFor();
      await panel.getByText("Use a concise appendix.").waitFor();
      assert.equal(calls.length, 3);
      await desk.resume();
      assert.equal(calls.length, 3);
      await panel.getByText(/Paused · .*daily/i).waitFor();
      const runner = desk.c.r;
      runner.setEnforcement(o,false,runner.capacity(o).version,true);
      await desk.resume();
      assert.equal(current().state,"Ready");
      await page.reload();
      await page.locator("#ticket-" + ticket).waitFor();
      assert.equal(await panel.count(), 0);
      assert.equal(current().state, "Ready");
      assert.equal(calls.length, 5);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "overdue internal question, reply and delivery passed",
      );
    } finally {
      await page.close();
      server.close();
      server.closeAllConnections();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
