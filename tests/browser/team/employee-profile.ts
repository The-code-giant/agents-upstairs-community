import { saveProfile } from "../../../server/workspace/identity.ts";
import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { Runner } from "../../../server/runtime/runner.ts";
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
const runner = new Runner(lab);
runner.team.apply("studio", {
  kind: "ownerHire",
  role: "Researcher",
  name: "Rae",
  specialty: "Analytics",
});
const id = runner.team.get("studio").employees.at(-1)!.id;
runner.team.apply("studio", { kind: "retire", employee: "studio-researcher" });
server.listen(0, "127.0.0.1");
await once(server, "listening");
const browser = await chromium.launch({ channel: "chrome" });
try {
  const addr = server.address();
  assert(addr && typeof addr === "object");
  for (const width of [1440, 375]) {
    const p = await browser.newPage({
      viewport: { width, height: 880 },
      reducedMotion: "reduce",
    });
    p.setDefaultTimeout(6000);
    const errors: string[] = [];
    p.on("pageerror", (err) => errors.push(err.message));
    const button = (name: string) =>
      p.getByRole("button", { name, exact: true });
    await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    await p.goto("http://127.0.0.1:" + addr.port + "/workspace/studio/office");
    await p
      .locator('.colleague[aria-label="Inspect Rae"][data-portrait="2"]')
      .waitFor();
    await p.getByLabel("Find anyone").fill("Rae");
    await p.locator(".viewRow button").first().click();
    const box = p.getByLabel("Message Rae", { exact: true });
    await box.fill("Keep my draft");
    for (const selector of [
      ".viewHero",
      ".hqPerson",
      ".hqStrip [aria-pressed=true]",
    ])
      await p
        .locator(selector + ' [data-portrait="2"]')
        .waitFor({ state: "attached" });
    const summary = p.locator(".focusIdentity summary");
    await summary.press("Enter");
    await p
      .locator(".focusIdentity")
      .getByText(/Own Analytics/)
      .waitFor();
    await button("Full profile & settings").press("Enter");
    await p.waitForURL(
      (u) =>
        u.pathname.endsWith("/studio/team") &&
        u.searchParams.get("person") === id,
    );
    await p.locator('dialog[open] [data-portrait="2"]').waitFor();
    await p.locator(".characterProfile summary").click();
    const pronouns = width === 1440 ? "they/them" : "she/her";
    await p.getByLabel("Pronouns (optional)").fill(pronouns);
    if (width === 1440) {
      saveProfile(runner, "studio", {
        person: id,
        version: 0,
        remit: "Own Analytics projects",
        voice: "Explain the evidence.",
      });
      await button("Save profile").click();
      await p.getByText(/Your edits are still shown/).waitFor();
      assert.equal(
        await p.getByLabel("Pronouns (optional)").inputValue(),
        pronouns,
      );
      assert(await button("Save profile").isDisabled());
      await button("Discard edits and load latest profile").click();
      assert.equal(await p.getByLabel("Pronouns (optional)").inputValue(), "");
      assert.equal(
        await p.getByLabel("How Rae communicates").inputValue(),
        "Explain the evidence.",
      );
      await p.getByLabel("Pronouns (optional)").fill(pronouns);
    }
    await button("Save profile").click();
    await p.getByText("Profile saved for Rae.").waitFor();
    await p.goBack();
    await p.locator(".viewHero").getByText(pronouns).waitFor();
    assert.equal(await box.inputValue(), "Keep my draft");
    await summary.press("Enter");
    await p.locator(".focusIdentity").scrollIntoViewIfNeeded();
    await p.screenshot({ path: ".data/profile-" + width + ".png" });
    assert(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await button("Open full inbox").click();
    await p.locator('.chatHeader [data-portrait="2"]').waitFor();
    await p
      .locator(".chatHeader")
      .getByText(pronouns, { exact: false })
      .waitFor();
    assert.equal(
      await p.getByLabel("Message", { exact: true }).inputValue(),
      "Keep my draft",
    );
    await p.goto(
      "http://127.0.0.1:" +
        addr.port +
        "/workspace/studio/office?person=studio-researcher&panel=chat&floor=1&view=focus",
    );
    let fail = true;
    await p.route("**/api/studio/desk", async (route) => {
      const req = route.request();
      if (
        req.method() === "POST" &&
        req.postDataJSON().kind === "formerChat" &&
        fail
      ) {
        fail = false;
        await route.abort("failed");
      } else await route.continue();
    });
    await button("View archived chat & unfinished work").click();
    await p
      .locator(".formerChat")
      .getByRole("button", { name: "Try again" })
      .click();
    await p.getByText("No direct messages were saved.").waitFor();
    assert.equal(await p.locator(".formerChat textarea").count(), 0);
    await p.goto(
      "http://127.0.0.1:" +
        addr.port +
        "/workspace/cloud/inbox?person=studio-researcher",
    );
    await p.getByText(/conversation is unavailable/).waitFor();
    assert.equal(await p.locator(".formerChat").count(), 0);
    assert.deepEqual(errors, []);
    await p.close();
    console.log(width, "retirement, profile edit, return, inbox, draft passed");
  }
  assert.equal(calls, 0);
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
