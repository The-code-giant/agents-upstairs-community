import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { Registry, catalog } from "../../../server/extensions/extensions.ts";
import { Staff } from "../../../server/team/staff.ts";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { auditWork } from "../shared/workAccess";
const browser = await chromium.launch({ channel: "chrome" });
const lab = new Lab(":memory:", true);
new Staff(lab.db).apply("studio", {
  kind: "ownerHire",
  name: "Jordan",
  role: "Researcher",
  specialty: "Design",
});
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
    throw Error("No provider");
  },
  undefined,
  true,
);
const failures: string[] = [];
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  for (const [width, height] of [
    [375, 800],
    [768, 1024],
    [1440, 900],
    [1512, 982],
    [1920, 1080],
    [2560, 1440],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => {
      console.error(e.message);
      failures.push(e.message);
    });
    await page.addInitScript({
      content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
    });
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    const check = (label: string) => auditWork(page, width, label, failures);
    const path =
      "http://127.0.0.1:" + address.port + "/workspace/studio/extensions";
    await page.goto(path);
    const shelf = page.locator(".extensionShelf");
    await shelf.waitFor();
    let writes = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/extensions")) writes++;
    });
    await check("shelf");
    await page.screenshot({ path: ".data/extension-shelf-" + width + ".png" });
    const rows = shelf.locator(".shelfItem");
    assert.equal(await rows.count(), 6);
    const origin = shelf.getByLabel("Filter by source");
    await origin.selectOption("Built-in");
    assert.equal(await rows.count(),6);
    assert.deepEqual(await shelf.locator(".shelfTypes span").allTextContents(),["6","5","1"]);
    await origin.selectOption("");
    await shelf
      .getByRole("button", { name: "Checklists", exact: true })
      .click();
    assert.equal(await rows.count(), 5);
    await rows.filter({ hasText: "Accessibility review" }).click();
    await shelf.getByText(/Never infer a passing test/).waitFor();
    await shelf
      .getByRole("button", { name: "Connectors", exact: true })
      .click();
    assert.equal(await rows.count(), 1);
    await shelf.getByRole("searchbox").fill("traffic");
    await shelf.getByText("Clear filters").click();
    assert.equal(await rows.count(), 6);
    await rows.first().click();
    assert.equal(writes, 0);
    await page.reload();
    await shelf.waitFor();
    const nav = shelf.getByRole("button", { name: "Library navigation" });
    const info = shelf.getByRole("button", { name: "Skill details" });
    const grip = shelf.getByRole("separator", {
      name: "Navigation panel width",
    });
    if (width >= 1440) {
      const center = shelf.locator(".shelfList");
      const initial = (await center.boundingBox())!.width;
      await grip.press("ArrowRight");
      assert.equal(await grip.getAttribute("aria-valuenow"), "22");
      await nav.press("Enter");
      assert.equal(await nav.getAttribute("aria-expanded"), "false");
      assert(await nav.evaluate((el) => el === document.activeElement));
      assert((await center.boundingBox())!.width > initial);
      await info.press("Space");
      assert.equal(await info.getAttribute("aria-expanded"), "false");
      assert(
        Math.abs(
          (await center.boundingBox())!.width -
            (await shelf.boundingBox())!.width,
        ) < 3,
      );
      await check("collapsed");
      await page.reload();
      await nav.waitFor();
      assert.equal(await info.getAttribute("aria-expanded"), "false");
      assert.equal(await nav.getAttribute("aria-expanded"), "false");
      await page.setViewportSize({ width: 375, height: 800 });
      await shelf.locator(".shelfDetail").waitFor();
      assert(await shelf.locator(".shelfNav").isVisible());
      await page.setViewportSize({ width, height });
      await page.goto(path.replace("/studio/", "/cloud/"));
      await grip.waitFor();
      assert.equal(await grip.getAttribute("aria-valuenow"), "21");
      assert.equal(await info.getAttribute("aria-expanded"), "true");
      await page.goto(path);
      await nav.waitFor();
      assert.equal(await nav.getAttribute("aria-expanded"), "false");
      await shelf.locator(".shelfItem").first().press("Enter");
      assert.equal(await info.getAttribute("aria-expanded"), "true");
      await nav.press("Enter");
      assert.equal(await grip.getAttribute("aria-valuenow"), "22");
      await page.evaluate(() => {
        localStorage.setItem("panel-widths-v1:extensions:studio", "[99,1]");
        localStorage.setItem("extensions-fold-v1:studio", "invalid");
      });
      await page.reload();
      await grip.waitFor();
      assert.equal(await grip.getAttribute("aria-valuenow"), "21");
      assert.equal(await info.getAttribute("aria-expanded"), "true");
    } else assert(!(await nav.isVisible()));
    const filter = shelf.getByRole("searchbox");
    await filter.fill("missing-skill");
    await shelf.getByText(/No matches/).waitFor();
    await filter.fill("crm");
    await shelf.locator(".shelfItem").press("Enter");
    await shelf
      .locator(".shelfDetail h2")
      .getByText(/CRM pipeline summary/)
      .or(
        shelf
          .locator(".shelfDetail h2")
          .filter({ hasText: "CRM pipeline summary" }),
      )
      .first()
      .waitFor();
    await shelf
      .getByRole("button", { name: "Review permissions" })
      .press("Enter");
    assert.equal(await page.locator("#item-pipeline-summary:focus").count(), 1);
    await page.keyboard.press("Escape");
    assert.equal(await shelf.locator(".shelfReview").count(), 0);
    assert.equal(
      await shelf.locator("button[aria-expanded=false]:focus").count(),
      1,
    );
    await shelf.getByRole("button", { name: /Installed/ }).click();
    await shelf.getByText("Nothing here yet.").waitFor();
    await shelf.getByText("Browse skills").click();
    await shelf.getByRole("button", { name: "Preview file" }).click();
    assert.equal(await page.locator(".skillfile input:focus").count(), 1);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    assert.equal(writes, 0);
    await filter.fill("crm");
    await shelf.getByRole("button", { name: "Review permissions" }).click();
    const review = page.locator("#item-pipeline-summary");
    if (width >= 1440) assert(await info.isDisabled());
    await review.getByText(/CRM connector · Reads pipeline counts/).waitFor();
    const install = review.getByRole("button", { name: /Install for/ });
    assert(await install.isDisabled());
    await review.getByRole("button", { name: "Test offline" }).click();
    await review.getByText(/2 fictional leads/).waitFor();
    assert(await install.isEnabled());
    await check("offline trial");
    if (width >= 1031)
      assert(
        await shelf
          .getByRole("searchbox")
          .evaluate((el) => el.getBoundingClientRect().top > 60),
      );
    await page.screenshot({ path: ".data/extension-review-" + width + ".png" });
    const person = shelf.getByLabel("Grant access to");
    await person.selectOption({ label: "Jordan" });
    await review.getByRole("button", { name: "Install for Jordan" }).waitFor();
    assert(await install.isDisabled());
    assert.equal(await review.getByText(/2 fictional leads/).count(), 0);
    await review
      .locator(".extensionTest")
      .screenshot({ path: ".data/extension-trial-" + width + ".png" });
    await shelf.getByRole("button", { name: /Installed/ }).click();
    await shelf.getByText("Nothing here yet.").waitFor();
    assert.equal(writes, 1);
    await shelf.getByText("Browse skills").click();
    await filter.fill("crm");
    await shelf.getByRole("button", { name: "Review permissions" }).click();
    assert(await install.isDisabled());
    await review.getByRole("button", { name: "Test offline" }).click();
    await review.getByText(/2 fictional leads/).waitFor();
    await page.route(
      "**/api/studio/extensions",
      async (route) => {
        const input = route.request().postDataJSON();
        await route.continue({
          postData: JSON.stringify({ ...input, ticket: "invalid" }),
        });
      },
      { times: 1 },
    );
    await install.click();
    await review
      .getByRole("alert")
      .filter({ hasText: "Test offline again" })
      .waitFor();
    assert(await install.isDisabled());
    await review.getByRole("button", { name: "Test offline" }).click();
    await review.getByText(/2 fictional leads/).waitFor();
    assert(await install.isEnabled());
    const file = page.locator(".skillfile input[type=file]").first();
    await file.setInputFiles({
      name: "file.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          id: "fixture-task",
          title: "Example checklist",
          version: "1.0.0",
          skill: "Describe the fixture.",
          permission: "sample.read",
          tool: "local_checklist",
        }),
      ),
    });
    const draft = page.locator("#draft-fixture-task");
    await draft.getByRole("button", { name: "Test offline" }).click();
    await draft.getByText(/Checklist text matched/).waitFor();
    await person.selectOption({ index: 0 });
    await draft
      .getByRole("button", { name: "Install for Maya Chen" })
      .waitFor();
    assert(
      await draft.getByRole("button", { name: /Install for/ }).isDisabled(),
    );
    assert.equal(await draft.getByText(/Checklist text matched/).count(), 0);
    await shelf.getByRole("button",{name:/Discover/}).click();
    await origin.selectOption("Unsigned file");
    assert.equal(await rows.count(),1);
    await shelf.locator(".shelfDetail").getByText("Unsigned file").waitFor();
    await shelf.locator(".shelfDetail").getByText(/Checklist · Uses supplied/).waitFor();
    await draft.getByText(/Verify the source and instructions/).waitFor();
    assert.equal(calls, 0);
    console.log(width, failures);
    await page.close();
  }
  const registry = new Registry(lab.db,new Staff(lab.db));
  registry.apply("studio",{kind:"install",spec:catalog[1],employee:"studio-researcher"});
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(()=>sessionStorage.setItem("owner","fixture"));
  await page.goto("http://127.0.0.1:"+address.port+"/workspace/studio/extensions");
  const shelf=page.locator(".extensionShelf");
  await shelf.getByRole("button",{name:/^Installed 1$/}).click();
  await shelf.locator(".shelfDetail").getByText("Built into Agents Upstairs").waitFor();
  await shelf.locator(".shelfDetail").getByText(/CRM connector · Reads pipeline counts/).waitFor();
  assert.equal(await shelf.getByText("Installed checklist").count(),0);
  assert.equal(calls,0);
  await page.close();
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
assert.deepEqual(failures, []);
