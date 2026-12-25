import { chromium } from "playwright-core";
import { once } from "node:events";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { OfficeService } from "../../../server/operations/officeService";
import { Conversations } from "../../../server/conversation/conversations";
import { serve } from "../../../server/http";
const browser = await chromium.launch({ channel: "chrome" });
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
try {
  const chat = new Conversations(new Runner(lab, invoke));
  const desk = new OfficeService(chat);
  const id = randomUUID();
  desk.start("studio", {
    id,
    goal: "Review distributor pricing",
    employee: "studio-researcher",
    due: "",
    limit: 4,
    recall: false,
  });
  const project = desk.list("studio")[0];
  desk.change("studio", { id, op: "pause", revision: project.revision });
  const original = desk.list("studio")[0];
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const path =
    "http://127.0.0.1:" + addr.port + "/workspace/studio/office?view=living";
  for (const width of [375, 1440]) {
    const p = await browser.newPage({
      viewport: { width, height: 920 },
      reducedMotion: "reduce",
    });
    p.setDefaultTimeout(5000);
    const writes: string[] = [];
    p.on("request", (r) => {
      if (r.method() !== "GET") writes.push(r.method());
    });
    await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    const check = async () => {
      await p.waitForURL((u) => u.searchParams.get("project") === id);
      await p.getByRole("button", { name: "Resume", exact: true }).waitFor();
      assert.deepEqual(desk.list("studio")[0], original);
      assert.equal(calls, 0);
      assert.deepEqual(writes, []);
    };
    await p.goto(path);
    await p.getByRole("button", { name: "Focus", exact: true }).press("Enter");
    await p.locator(".officeQueueHead").press("Enter");
    const item = p
      .locator("#officeQueue > button")
      .filter({ hasText: "Review your pause" });
    await item.waitFor();
    await p.screenshot({ path: ".data/office-work-" + width + ".png" });
    await item.press("Enter");
    await check();
    await p.goBack();
    await p.getByRole("button", { name: "Living Office", exact: true }).press("Enter");
    await p
      .getByRole("button", { name: "Departments", exact: true })
      .press("Enter");
    await p
      .locator(".roomAccess")
      .filter({ hasText: /1 waiting/ })
      .first()
      .press("Enter");
    const featured = p.getByRole("dialog").locator(".roomDecision");
    await featured.getByText("Review your pause").waitFor();
    await featured.getByRole("button", { name: "Open in Work" }).press("Enter");
    await check();
    await p.goBack();
    await p
      .getByRole("button", { name: "Operations view", exact: true })
      .click();
    await p.getByRole("button", { name: "Waiting on you · 1" }).press("Enter");
    await p.locator(".decisionRow").getByText("Review your pause").waitFor();
    await p.screenshot({ path: ".data/ops-work-" + width + ".png" });
    assert(
      await p
        .locator(".workload")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    await p
      .getByRole("button", { name: "Open Review distributor pricing in Work" })
      .press("Enter");
    await check();
    console.log(
      width,
      "Work links reached the paused project from both views, zero writes and calls",
    );
    await p.close();
  }
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
