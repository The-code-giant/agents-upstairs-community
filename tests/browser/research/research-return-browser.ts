import { interruptedWrite } from "./researchRecovery.ts";
import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { researchJourney } from "./researchJourney.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
const lab = new Lab(":memory:"),
  key = randomUUID();
const receipt = await researchJourney(lab);
const interrupted = await interruptedWrite(lab);
let calls = 0;
const server = serve(
  lab,
  key,
  "dist",
  undefined,
  undefined,
  undefined,
  async () => {
    calls++;
    throw Error("unexpected provider");
  },
);
server.listen(0, "127.0.0.1");
await once(server, "listening");
const addr = server.address();
assert(addr && typeof addr !== "string");
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const page = await browser.newPage({ viewport: { width, height: 930 } });
    page.setDefaultTimeout(3500);
    await page.addInitScript((k) => sessionStorage.setItem("owner", k), key);
    await page.goto("http://127.0.0.1:" + addr.port + "/workspace/studio/work");
    const result = page
      .locator(".workOutput")
      .filter({ hasText: "Revised findings" })
      .first();
    await result.waitFor();
    await result.locator(".sourceChip").last().press("Enter");
    await result.getByText(/No saved excerpt/).waitFor();
    await result.locator(".sourceChip").first().press("Enter");
    await result.getByText(/UNTRUSTED_PUBLIC_TEXT/).waitFor();
    await page
      .locator(".workEvidence .sourceStamp summary")
      .first()
      .press("Enter");
    await page
      .getByText(/Check selection fingerprint/)
      .first()
      .press("Enter");
    await page.getByText(receipt.digest, { exact: true }).first().waitFor();
    await page
      .getByText(/Check selection fingerprint/)
      .first()
      .press("Enter");
    await page
      .locator(".workEvidence .sourceStamp")
      .first()
      .screenshot({ path: ".data/citation-work-" + width + ".png" });
    await page
      .getByText(/Back to chat with/)
      .first()
      .click();
    await page.reload();
    const answer = page.locator(".researchAnswer").first();
    await answer.waitFor();
    assert.equal(await answer.locator(".sourceChip").count(),2);
    assert.equal(await answer.locator("script").count(),0);
    await answer.getByRole("heading",{name:"Audience"}).waitFor();
    await answer.getByText("3 excerpts").press("Enter");
    await answer.getByText("Line 3",{exact:true}).waitFor();
    await answer.getByText(/No saved excerpt/).waitFor();
    await answer.getByText("3 excerpts").press("Escape");
    assert.equal(await answer.locator(".sourceExcerpt").count(),0);
    await answer.locator(".sourceChip").last().press("Enter");
    await answer.getByText(/Only these lines/).waitFor();
    assert(await answer.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    await answer.locator(".sourceChip").last().press("Escape");
    assert(await answer.locator(".sourceChip").first().evaluate(e=>
      getComputedStyle(e).display==="inline-flex" && e.getBoundingClientRect().height<=32));
    const card = page
      .locator(".returnedProject")
      .filter({ hasText: "Accepted for internal use" })
      .first();
    await card.getByText("View accepted work").press("Enter");
    await card.locator(".sourceStamp > summary").press("Enter");
    await card.getByText(/Check selection fingerprint/).press("Enter");
    await card.getByText(receipt.digest, { exact: true }).waitFor();
    await card.getByText(/Check selection fingerprint/).press("Enter");
    await card.locator(".sourceChip").first().press("Enter");
    await card.locator(".sourceExcerpt").waitFor();
    assert.doesNotMatch(await card.innerText(), /ONLY_RESEARCH|OMITTED_LINE/);
    assert(
      await card.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
    );
    await card.locator(".sourceExcerpt").scrollIntoViewIfNeeded();
    await page.screenshot({ path: ".data/citation-chat-" + width + ".png" });
    const restore = page.getByRole("button", {
      name: "Restore question for review",
    });
    await restore.scrollIntoViewIfNeeded();
    const draft = page.locator(".composer textarea").first();
    await draft.fill("Keep my draft");
    assert(await restore.isDisabled());
    await draft.fill("");
    await restore.focus();
    await page.screenshot({ path: ".data/restore-question-" + width + ".png" });
    await restore.press("Enter");
    assert.equal(await draft.inputValue(), interrupted.text);
    assert.equal(await page.getByText(/INTERRUPTION_OUTPUT/).count(), 0);
    await page.close();
    console.log(width, "work and original chat verified");
  }
  assert.equal(calls, 0);
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
