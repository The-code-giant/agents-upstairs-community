import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { serve } from "../../../server/http";
import { auditWork } from "../shared/workAccess";
const lab = new Lab(":memory:", true);
let calls = 0;
const invoke = async () => {
  calls++;
  return {
    status: "quota" as const,
    quotaReview: "partial" as const,
    reset: Date.now() + 60000,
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
const r = new Runner(lab, invoke);
const job = await r.run("studio", {
  employee: "studio-researcher",
  event: "interrupted",
  chain: ["codex"],
});
assert.equal(job.state, "Stopped · check provider activity");
const until = Date.now() + 3600000;
lab.db.prepare("UPDATE holds SET until_ms=? WHERE engine='codex'").run(until);
for (let i = 0; i < 31; i++) {
  const j = {
    ...job,
    id: i.toString(16).padStart(64, "0"),
    event: "recent-" + i,
    state: "Canceled",
    attempts: [],
  };
  lab.db
    .prepare("INSERT INTO work VALUES(?,?,?,?)")
    .run(j.id, "studio", j.event, JSON.stringify(j));
}
assert(!r.list("studio").jobs.some((j) => j.id === job.id));
server.listen(0, "127.0.0.1");
await once(server, "listening");
const addr = server.address();
assert(addr && typeof addr === "object");
const base = "http://127.0.0.1:" + addr.port;
const browser = await chromium.launch({ channel: "chrome" });
const errors: string[] = [];
try {
  const endpoint = "/crew?receipt=" + job.id;
  const headers = { authorization: "Bearer fixture" };
  assert.equal((await fetch(base + "/api/studio" + endpoint)).status, 401);
  assert.equal(
    (await fetch(base + "/api/studio" + endpoint, { method: "POST", headers }))
      .status,
    403,
  );
  const cloud = await fetch(base + "/api/cloud" + endpoint, { headers });
  assert.equal(cloud.status, 200);
  assert(!(await cloud.text()).includes(job.id));
  for (const width of [1440, 375]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      page.setDefaultTimeout(6500);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript({
        content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
      });
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      let writes = 0;
      page.on("request", (r) => {
        if (r.method() !== "GET") writes++;
      });
      await page.goto(base + "/workspace/studio/usage");
      const panel = page.getByRole("region", { name: "Recovery" });
      await panel.getByText(/An answer started/).waitFor();
      await panel.getByText(/Connection held until/).waitFor();
      assert.equal(
        await panel.getByRole("button", { name: /retry/i }).count(),
        0,
      );
      await auditWork(page, width, "recovery", errors);
      await page.screenshot({ path: ".data/usage-recovery-" + width + ".png" });
      const button = panel.getByRole("button", { name: /Review receipt/ });
      await page.route("**/api/studio/usage/0", (r) => r.abort(), { times: 1 });
      await page.getByRole("button", { name: "Refresh", exact: true }).click();
      await page.getByText("Retry connection").waitFor();
      assert(await button.isDisabled());
      await page.getByText("Retry connection").click();
      await page.getByText("Retry connection").waitFor({ state: "detached" });
      await button.press("Enter");
      await page.waitForURL(
        base + "/workspace/studio/runner?receipt=" + job.id,
      );
      const selected = page.locator("#selectedReceipt:focus");
      await selected.getByText(/interrupted/).waitFor();
      assert.equal(
        await selected
          .getByRole("button", { name: /Restore paused brief/ })
          .count(),
        0,
      );
      await page.reload();
      await selected.getByText(/interrupted/).waitFor();
      await page.goBack();
      await panel.waitFor();
      assert.equal(writes, 0);
      assert.equal(calls, 1);
      console.log(width, errors.length);
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
