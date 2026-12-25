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
  for (const count of [4, 20, 50]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const invoke = async () => {
      calls++;
      throw Error("No inference expected");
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
    const runner = new Runner(lab, invoke);
    const chat = new Conversations(runner);
    const desk = new OfficeService(chat);
    for (let n = chat.people("studio").length + 1; n <= count; n++) {
      runner.team.apply("studio", {
        kind: "ownerHire",
        role: "Researcher",
        name: "Person " + n,
      });
    }
    const people = chat.people("studio");
    assert.equal(people.length, count);
    const last = people.at(-1)!;
    for (let i = 0; i < count; i++) {
      const employee =
        i === 0 ? last : people[i].role === "Researcher" ? people[i] : last;
      const id = randomUUID();
      desk.start("studio", {
        id,
        goal: "Research market " + i,
        employee: employee.id,
        due: "",
        limit: 4,
        recall: false,
      });
      const project = desk.list("studio").find((p) => p.id === id)!;
      desk.askOwner("studio", project, "Confidential region " + i + "?");
      desk.save("studio", project);
    }
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    try {
      for (const width of [375, 768, 1440]) {
        const p = await browser.newPage({
          viewport: { width, height: 920 },
          reducedMotion: "reduce",
        });
        p.setDefaultTimeout(6000);
        const writes: string[] = [],
          errors: string[] = [];
        p.on("request", (r) => {
          if (r.method() !== "GET") writes.push(r.method());
        });
        p.on("pageerror", (e) => errors.push(e.message));
        await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
        await p.goto(
          "http://127.0.0.1:" +
            addr.port +
            "/workspace/studio/office?view=living",
        );
        const head = p.locator(".officeQueueHead");
        const focus = p.getByRole("button", { name: "Focus", exact: true });
        await focus.press("Enter");
        await head.press("Enter");
        await p.getByLabel("Filter pending requests").waitFor();
        await p.getByRole("button", { name: "Living Office", exact: true }).press("Enter");
        await p.locator(".cameraSwitch").waitFor();
        assert.equal(await p.locator(".officeRequests, .officePausedRequests").count(), 0);
        const gap = await p.locator(".officeLayout").evaluate((layout) => {
          const inner = layout.closest(".inner")!;
          return layout.getBoundingClientRect().top - inner.getBoundingClientRect().top
            - parseFloat(getComputedStyle(inner).paddingTop);
        });
        assert(Math.abs(gap) <= 1, "No space reserved above Living Office");
        if (count === 4) {
          await p.screenshot({ path: ".data/clean-office-" + width + ".png" });
          const search = p.getByPlaceholder("Find anyone");
          await search.fill(last.name);
          await p.getByRole("heading", { name: "Directory", exact: true }).waitFor();
          assert.equal(await head.count(), 0);
          await search.clear();
        }
        await focus.press("Enter");
        await head.waitFor();
        assert.equal(await head.getAttribute("aria-expanded"), "false");
        await head.press("Enter");
        const filter = p.getByLabel("Filter pending requests");
        await p.keyboard.press("Tab");
        assert(await filter.evaluate((el) => el === document.activeElement));
        const start = performance.now();
        const counter = p.locator(".queueFilter output");
        assert.equal(await counter.innerText(), count + " of " + count);
        await filter.fill("Confidential");
        assert.equal(await counter.innerText(), "0 of " + count);
        await p.getByText(/No matches. Try another/).waitFor();
        await filter.press("Escape");
        assert.equal(await filter.inputValue(), "");
        await filter.fill("RESEARCHER market");
        assert.equal(await counter.innerText(), count + " of " + count);
        await p.getByLabel("Clear request filter").press("Enter");
        await filter.press("Escape");
        assert(await head.evaluate((el) => el === document.activeElement));
        await head.press("Enter");
        await filter.fill(last.name + " market 0");
        assert.equal(await counter.innerText(), "1 of " + count);
        assert(
          await p
            .locator("#officeQueue")
            .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        );
        if (count === 50)
          await p.screenshot({
            path: ".data/request-filter-" + width + ".png",
          });
        const result = p.locator("#officeQueue > button");
        assert(
          !(await head.innerText().then((text) => text.includes("market "))),
        );
        await p.keyboard.press("Tab");
        await p.keyboard.press("Tab");
        assert(await result.evaluate((el) => el === document.activeElement));
        await p.keyboard.press("Enter");
        await p.getByLabel("Your answer").waitFor();
        assert.equal(new URL(p.url()).searchParams.get("person"), last.id);
        await p.getByText("Confidential region 0?", { exact: true }).waitFor();
        assert.deepEqual(errors, []);
        assert.deepEqual(writes, []);
        assert.equal(calls, 0);
        console.log(
          count,
          width,
          "synthetic queue checks ms",
          Math.round(performance.now() - start),
          "writes",
          writes.length,
          "calls",
          calls,
        );
        await p.close();
      }
    } finally {
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
