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
    const question = "Can you provide the October traffic report?";
    const invoke = async (_: unknown, p: string) => {
      calls.push(p);
      return {
        status: "ok" as const,
        tokens: 5,
        text: [
          JSON.stringify({
            action: "ask",
            reason: question,
            reportMonth: "2026-10",
          }),
          JSON.stringify({
            action: "match",
            month: "2026-10",
            draft: "SECRET_ANALYSIS",
          }),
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
    const alternate = new Runner(lab).team
      .apply("studio", {
        kind: "ownerHire",
        name: "Alex",
        specialty: "Analytics",
        role: "Researcher",
      })
      .employees.at(-1)!;
    desk.start("studio", {
      id: randomUUID(),
      goal: "Compare inbound visits",
      due: "",
      employee: "studio-researcher",
      limit: 5,
      recall: false,
    });
    await desk.resume();
    assert.equal(calls.length, 1);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const base = "http://127.0.0.1:" + addr.port + "/workspace/studio/";

    const p = await browser.newPage({
      viewport: { width, height: 940 },
      reducedMotion: "reduce",
    });
    try {
      p.setDefaultTimeout(6000);
      const sent: string[] = [];
      p.on("request", (r) => {
        if (r.postData()) sent.push(r.postData()!);
      });
      p.on("pageerror", (e) => errors.push(e.message));
      await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
      await p.goto(base + "office?view=focus");
      const button = (name: string) =>
        p.getByRole("button", { name, exact: true });
      const open = async () => {
        await p.locator(".requestBar").press("Enter");
        await p.locator(".ownerAnswer").waitFor();
      };
      await open();
      const file = p.getByLabel("Private document");
      const attach = async (month: string) =>
        file.setInputFiles({
          name: "oct-payroll-private.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("Month: " + month + "\nSECRET_DATA"),
        });
      const share = button("Share report with Maya Chen");
      const review = button("Review sharing");
      assert.equal(await review.count(), 0);
      await file.setInputFiles({
        name: "empty.txt",
        mimeType: "text/plain",
        buffer: Buffer.alloc(0),
      });
      await p.getByText(/Choose a readable UTF-8/).waitFor();
      assert.equal(await review.count(), 0);
      assert.equal(await share.count(), 0);
      assert.equal(await p.locator(".localPreview").count(), 0);
      await attach("2026-09");
      await button("Replace file").waitFor();
      assert.equal(await share.count(), 0);
      await attach("2026-10");
      const pending = p.getByText("Selected by you · Not shared");
      await pending.waitFor();
      await button("Detach file").click();
      assert.equal(await pending.count(), 0);
      await attach("2026-10");
      await pending.waitFor();
      await button("Decide later").click();
      await button("Operations view").click();
      await button("Focus").click();
      await open();
      await pending.waitFor();
      assert.equal(await share.count(), 0);
      assert.doesNotMatch(sent.join(""), /SECRET_DATA|oct-payroll-private/);
      assert.equal(
        lab.db.prepare("SELECT count(*) n FROM private_excerpts").get()?.n,
        0,
      );
      await button("Decide later").click();
      await p.reload();
      await open();
      await file.waitFor();
      assert.equal(await pending.count(), 0);
      assert.equal(await file.inputValue(), "");
      await attach("2026-10");
      await pending.waitFor();
      if (width === 375) {
        for (const id of [alternate.id, "studio-researcher"]) {
          await p.getByText("Ask the manager to reassign").click();
          await p.getByLabel("New specialist").selectOption(id);
          await button("Reassign without file").click();
          await button("Open updated request").click();
          await file.waitFor();
          assert.equal(await pending.count(), 0);
          assert.equal(calls.length, 1);
        }
        await attach("2026-10");
        await pending.waitFor();
      }
      const consent = p.getByLabel(/Allow Maya Chen to use lines/);
      await button("Review sharing").press("Enter");
      assert(await consent.evaluate((el) => el === document.activeElement));
      assert(await share.isDisabled());
      await consent.check();
      await button("Back to preview").press("Enter");
      assert.equal(await share.count(), 0);
      assert(
        await button("Review sharing").evaluate(
          (el) => el === document.activeElement,
        ),
      );
      await button("Review sharing").press("Enter");
      await consent.check();
      await p.getByLabel("Through line").fill("1");
      assert.equal(await share.count(), 0);
      await p.getByLabel("Through line").fill("2");
      await button("Review sharing").press("Enter");
      assert(!(await consent.isChecked()));
      assert(await share.isDisabled());
      await consent.check();
      await share.scrollIntoViewIfNeeded();
      await p.screenshot({ path: ".data/month-" + width + ".png" });
      assert.ok(
        await p
          .locator(".requestPanel")
          .evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
      );
      await share.press("Enter");
      await p
        .getByText(
          /Received · Awaiting specialist|Report checked · Private draft ready/,
        )
        .waitFor();
      assert.doesNotMatch(sent.join(""), /oct-payroll-private/);
      await p.goto(base + "work");
      await button("Review private draft").waitFor({ timeout: 12000 });
      assert.equal(calls.length, 2);
      assert.match(calls[1], /SECRET_DATA/);
      assert.doesNotMatch(
        await p.locator("body").innerText(),
        /SECRET_DATA|SECRET_ANALYSIS|oct-payroll-private/,
      );
      await button("Review private draft").click();
      await p.getByLabel("Text to share with the team").waitFor();
      assert.equal(
        await p.getByLabel("Text to share with the team").inputValue(),
        "SECRET_ANALYSIS",
      );
      assert.deepEqual(errors, []);
      console.log(
        width,
        "replacement, detach, defer, cross-view recovery, single private validation and release hold passed",
      );
    } finally {
      await p.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
