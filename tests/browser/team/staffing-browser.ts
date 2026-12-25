import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
for (const width of [1440, 375]) {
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

  for (const [name, specialty] of [
    ["Lina", "Web analytics"],
    ["Tom", "GA4"],
    ["Bea", "Analytics"],
    ["Raj", "QA"],
  ]) {
    runner.team.apply("studio", {
      kind: "ownerHire",
      name,
      specialty,
      role: "Researcher",
    });
  }
  const id = runner.team
    .get("studio")
    .employees.find((e) => e.name === "Lina")!.id;
  lab.db.prepare("INSERT INTO prior_usage VALUES(?,46288)").run(Date.now());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const addr = server.address();
    assert(addr && typeof addr === "object");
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

    await p.goto(
      "http://127.0.0.1:" + addr.port + "/workspace/studio/office?view=focus",
    );
    const box = p.getByLabel("Message Office manager", { exact: true });
    await box.fill("Who has capacity?");
    await p.getByText(/Team lookup · No AI runs/).waitFor();
    await button("Send").click();
    await p.getByText(/I counted active project assignments/).first().waitFor();
    assert.equal(calls,0);
    assert.equal(lab.db.prepare("SELECT count(*) n FROM projects").get()?.n,0);
    await p.waitForFunction(()=>{
      const row=document.querySelector("[data-shortlist=latest] .answer");
      const log=row?.closest("[role=log]");
      return row && log && row.getBoundingClientRect().top>=log.getBoundingClientRect().top-2 && row.getBoundingClientRect().top+45<log.getBoundingClientRect().bottom;
    });
    assert.equal(await button("Turn into work").count(),0);
    await p.screenshot({path:".data/capacity-"+width+".png"});
    await box.fill("Who should review traffic?");
    await button("Send").click();
    const list = p.locator(".staffingAnswer");
    await list.waitFor();
    assert.equal(await list.locator(".staffingCandidate").count(), 3);
    assert.doesNotMatch(await list.innerText(), /Raj/);
    assert.match(await list.innerText(), /No matching verified/);
    await p.waitForFunction(() => {
      const row = document.querySelector("[data-shortlist=latest]");
      return (
        row &&
        row.getBoundingClientRect().top >=
          row.closest("[role=log]")!.getBoundingClientRect().top - 2
      );
    });
    await p.screenshot({ path: ".data/ranking-start-" + width + ".png" });
    await box.fill("Unrelated draft");
    const assign = button("Review assignment for Lina");
    await assign.focus();
    await p.screenshot({ path: ".data/ranking-" + width + ".png" });
    assert.ok(
      await list.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    await assign.press("Enter");
    const panel = p.locator(".chatProposal");
    await panel.waitFor();
    assert.equal(await panel.getByLabel("First assignment").inputValue(), id);
    const goal = panel.locator("textarea").first();
    assert.match(await goal.inputValue(), /website traffic/);
    await goal.fill("Review last week's traffic");
    await panel.getByText("Cancel", { exact: true }).click();
    assert.equal(await box.inputValue(), "Unrelated draft");
    await assign.click();
    const go = panel.locator(".briefGo");
    assert.ok(await go.isEnabled());
    runner.team.apply("studio", { kind: "retire", employee: id });
    await panel.getByText(/The team changed/).waitFor({ timeout: 26000 });
    assert.ok(await go.isDisabled());
    assert.match(await goal.inputValue(), /website traffic/);
    await panel.getByText("Cancel", { exact: true }).click();
    await p.reload();
    await list.getByText("Retired", { exact: true }).waitFor();
    assert.equal(await assign.count(), 0);
    assert.deepEqual(errors, []);
    assert.equal(calls, 0);
    console.log(width, "local shortlist, review, draft and retirement passed");
  } finally {
    await browser.close();
    await server.drain();
    lab.db.close();
  }
}
