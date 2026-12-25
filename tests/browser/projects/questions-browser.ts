import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { OfficeService } from "../../../server/operations/officeService";
import { Conversations } from "../../../server/conversation/conversations";
import { Runner } from "../../../server/runtime/runner";
import { randomUUID } from "node:crypto";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    const calls: string[] = [],
      errors: string[] = [];
    const question = "Which province should the guide cover?";
    const invoke = async (_: unknown, p: string) => {
      calls.push(p);
      return {
        status: "ok" as const,
        tokens: 5,
        text: [
          JSON.stringify({ action: "ask", reason: question }),
          "BC draft",
          JSON.stringify({ action: "finish", reason: "Scope checked" }),
        ][calls.length - 1],
      };
    };
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      invoke,
    );
    lab.db
      .prepare("INSERT OR REPLACE INTO limit_controls VALUES(?,0,1)")
      .run("studio");
    const desk = new OfficeService(new Conversations(new Runner(lab, invoke)));
    desk.start("studio", {
      id: randomUUID(),
      goal: "Draft a regional guide",
      due: "",
      employee: "studio-researcher",
      limit: 1,
      recall: false,
    });
    await desk.resume();
    assert.equal(calls.length, 1);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const base = "http://127.0.0.1:" + addr.port + "/workspace/studio/";
    const pages = await Promise.all(
      ["manager", "inbox", "office", "decisions", "work"].map(async (route) => {
        const p = await browser.newPage({ viewport: { width, height: 940 } });
        p.setDefaultTimeout(8000);
        p.on("pageerror", (e) => errors.push(e.message));
        await p.addInitScript(() => {
          sessionStorage.setItem("owner", "fixture");
          sessionStorage.setItem("chat-studio", "studio-researcher");
        });
        await p.goto(base + route);
        return p;
      }),
    );
    try {
      for (const [i, p] of pages.entries()) {
        if (i < 3) await p.locator(".requestBar").press("Enter");
        await p
          .locator(".ownerAnswer")
          .getByText(question, { exact: true })
          .waitFor();
        assert(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
        );
      }
      const [manager, inbox, office, decisions, work] = pages;
      await manager.getByText("Back to chat", { exact: true }).click();
      await manager.getByLabel("Message", { exact: true }).fill("hi");
      await manager.getByRole("button", { name: "Send", exact: true }).click();
      await manager.locator(".thread .answer").waitFor();
      assert.equal(calls.length, 1);
      await manager.reload();
      await manager.locator(".requestBar").click();
      await manager.locator(".ownerAnswer").waitFor();
      await office
        .locator(".requestPanel")
        .screenshot({ path: ".data/ask-office-" + width + ".png" });
      const control = office.locator(".ownerAnswer .btn");
      await control.scrollIntoViewIfNeeded();
      assert(
        await control.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return el.contains(
            document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            ),
          );
        }),
      );
      await inbox.getByText("Back to chat", {exact:true}).click();
      const draft=inbox.getByLabel("Message",{exact:true});
      await draft.fill("What should I do next?");
      await draft.press("Enter");
      const request = inbox.locator(".inlineRequests button");
      await inbox.locator(".inlineRequests button:enabled").waitFor();
      await request.press("Enter");
      assert.equal(calls.length,1);
      const answer = inbox.locator(".ownerAnswer");
      await answer.getByLabel("Your answer").fill("British Columbia");
      const submit = answer.getByRole("button", { name: "Answer and resume" });
      assert(await submit.isDisabled());
      await answer.getByRole("checkbox").check();
      await answer.getByRole("combobox").selectOption("2");
      assert(await submit.isDisabled());
      await answer.getByRole("checkbox").check();
      await inbox
        .locator(".requestPanel")
        .screenshot({ path: ".data/ask-inbox-" + width + ".png" });
      await submit.press("Enter");
      await inbox.getByText("Answer recorded in project history.").waitFor();
      await manager.bringToFront();
      await manager.getByText(/resolved elsewhere/).waitFor({ timeout: 12000 });
      for (const p of [office, inbox, manager, decisions, work]) {
        await p.reload();
        await p.locator("nav [aria-current=page]").waitFor();
        if (p === work) await work.getByText("Review and accept").waitFor();
        else await p.locator(".workspace, .hqDesk").first().waitFor();
        assert.equal(await p.locator(".requestBar,.ownerAnswer").count(), 0);
      }
      assert.equal(calls.length, 3);
      assert.match(calls[1], /British Columbia/);
      assert.match(calls[1], /Which province/);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "same question across five surfaces, chat isolation, allowance, answer, stale window and review passed",
      );
    } catch (e) {
      for (const p of pages)
        console.log(p.url(), (await p.locator("body").innerText()).slice(-300));
      throw e;
    } finally {
      for (const p of pages) await p.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
