import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { auditWork } from "../shared/workAccess";

const lab = new Lab(":memory:", false);
let calls = 0;
const server = serve(
  lab,
  "wizard-fixture",
  "dist",
  undefined,
  undefined,
  undefined,
  async () => {
    calls++;
    throw Error("no provider");
  },
);
server.listen(0, "127.0.0.1");
await once(server, "listening");
const addr = server.address();
assert(addr && typeof addr !== "string");
const url = "http://127.0.0.1:" + addr.port;
const browser = await chromium.launch({ channel: "chrome" });
try {
  const denied = await fetch(url + "/api/setup");
  assert([401, 403].includes(denied.status));
  const errors: string[] = [];
  for (const [width, height] of [
    [1440, 900],
    [1512, 982],
    [1920, 1080],
    [2560, 1440],
    [768, 1024],
    [375, 812],
  ]) {
    const p = await browser.newPage({
      viewport: { width, height },
      reducedMotion: "reduce",
    });
    p.setDefaultTimeout(5000);
    const posts: string[] = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (!r.url().startsWith(url + "/")) errors.push(r.url());
      if (r.method() === "POST") posts.push(r.url());
    });
    await p.addInitScript({
      content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
    });
    await p.addInitScript(() =>
      sessionStorage.setItem("owner", "wizard-fixture"),
    );
    const press = async (name: string) =>
      p.getByRole("button", { name, exact: true }).press("Enter");
    const inspect = async (label: string) => {
      await p.evaluate(async () => {
        await Promise.all(Array.from(document.images, (i) => i.decode()));
      });
      await auditWork(p, width, label, errors);
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        label,
      );
      await p.screenshot({
        path: ".data/setup-" + label + "-" + width + ".png",
        fullPage: true,
      });
    };
    if (width === 1440)
      await p.route("**/api/setup", (r) => r.abort(), { times: 1 });
    await p.goto(url);
    if (width === 1440) {
      await press("Retry device check");
      await p
        .getByRole("button", { name: "Set up on this device", disabled: false })
        .waitFor();
      await press("Set up on this device");
      await press("Continue");
      await p.getByLabel("Your name").fill("Rae");
      await press("Back");
      await press("Continue");
      assert.equal(await p.getByLabel("Your name").inputValue(), "Rae");
      await p.getByLabel("Local password").fill("offline-wizard-test");
      await p.getByLabel("Confirm password").fill("incorrect");
      await press("Create local profile");
      await p.getByRole("alert").waitFor();
      assert(
        await p
          .getByLabel("Confirm password")
          .evaluate((el) => document.activeElement === el),
      );
      assert.deepEqual(posts, []);
      await p.getByLabel("Confirm password").fill("offline-wizard-test");
      await press("Create local profile");
      await press("Continue locally");
      await press("Set up later");
      assert.deepEqual(posts, [url + "/api/setup", url + "/api/unlock"]);
      posts.length = 0;
    }
    await p.getByLabel(/Try a sample company/).check();
    await inspect("choice");
    await press("Continue");
    await press("Ask for a revision");
    await inspect("sample");
    await press("Return to workspace choices");
    await press("Continue");
    await p.getByLabel("Organization name").fill("Juniper test");
    await press("Continue with a team");
    await press("Continue with CEO");
    await inspect("goal");
    await p.getByLabel(/Review team manually/).check();
    await p.locator("textarea").fill("Summarize customer interviews");
    await press("Propose a team");
    await p.getByLabel("Specialty 1").selectOption("Research");
    await press("Back");
    await press("Propose a team");
    assert.equal(await p.getByLabel("Specialty 1").inputValue(), "Research");
    await inspect("team");
    await press("Review permissions");
    await inspect("rules");
    await press("Review first assignment");
    await inspect("review");
    assert.deepEqual(posts, []);
    assert.equal(lab.db.prepare("SELECT count(*) n FROM offices").get()?.n, 0);
    assert.equal(calls, 0);
    console.log(width, errors.slice(-2));
    await p.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
