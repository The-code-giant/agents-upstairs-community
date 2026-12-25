import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { serve } from "../../../server/http";
import { ToolReads } from "../../../server/extensions/toolReads";
import { Registry } from "../../../server/extensions/extensions";
import { Runner } from "../../../server/runtime/runner";
import { Lab } from "../../../server/lab";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
function author() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cos-author-")));
  try {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const file = (name: string, text: string) => {
      const path = join(dir, name);
      writeFileSync(path, text, { mode: 0o600 });
      return path;
    };
    const priv = file(
      "key.pem",
      privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    );
    const pub = file(
      "public.pem",
      publicKey.export({ type: "spki", format: "pem" }).toString(),
    );
    const cli = (...args: string[]) =>
      execFileSync(
        process.execPath,
        ["--import", "tsx", "server/sdk.ts", ...args],
        { encoding: "utf8" },
      ).trim();
    const raw = cli("new", "traffic-review");
    const first = cli("sign", file("check.json", raw), priv);
    const next = cli(
      "sign",
      file(
        "traffic.json",
        JSON.stringify({
          ...JSON.parse(raw),
          version: "2.0.0",
          permission: "analytics.summary",
          tool: "analytics_report",
        }),
      ),
      priv,
    );
    cli("verify", file("bundle.json", next), pub);
    return { first, next, fingerprint: cli("fingerprint", pub) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const packages = author();
const lab = new Lab(":memory:");
let calls = 0;
const server = serve(
  lab,
  "synthetic-owner",
  "dist",
  undefined,
  undefined,
  undefined,
  async () => {
    calls++;
    return {
      status: "ok",
      tokens: 100,
      text: JSON.stringify({
        deliverable: "Evidence · 6 items. Risks · uncertain demand.",
        nextStep: "Review the order",
        uncertainty: "Unverified",
        lesson: "Check stock counts",
      }),
    };
  },
);
lab.db.prepare("INSERT INTO duty(office,business,body) VALUES(?,?,?)").run(
  "gateway",
  "fixture",
  JSON.stringify({
    name: "Fixture",
    state: "Empty pipeline",
    stats: { total: 0, counts: {} },
    checked: Date.now(),
    success: Date.now(),
  }),
);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const addr = server.address();
if (!addr || typeof addr === "string") throw Error();
const url = "http://127.0.0.1:" + addr.port;
try {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    for (const width of [1440, 375]) {
      const page = await browser.newPage({ viewport: { width, height: 950 } });
      page.setDefaultTimeout(3500);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("request", (r) => {
        if (!r.url().startsWith(url + "/")) errors.push(r.url());
      });
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "synthetic-owner"),
      );
      await page.goto(url);
      await page.getByText("Business portfolio", { exact: true }).waitFor();
      const click = async (name: string) =>
        page.getByRole("button", { name }).first().click();
      const wait = async (text: string) =>
        page.getByText(text, { exact: false }).first().waitFor();
      const check = async () =>
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
      const office = width === 1440 ? "studio" : "cloud";
      await page.getByLabel("Company", { exact: true }).selectOption(office);
      await page.getByRole("heading", { name: "Pine Apps" }).waitFor();
      await wait("Pause monitoring");
      await click("Team");
      await click("Set temporary hiring limits");
      await page.getByLabel("Temporary seats").selectOption("1");
      await page.getByLabel("Temporary effort").selectOption("high");
      await check();
      await page
        .locator(".tempPolicy")
        .screenshot({ path: ".data/temp-policy-" + width + ".png" });
      await click("Save temporary hiring");
      await wait("0 of 1 in use");
      await click("CEO");
      const before = calls;
      await page.getByRole("button",{name:"Workflows",exact:true}).click();
      const hours = page.locator(".workflowHours");
      await hours.locator("summary").press("Enter");
      await hours.getByLabel("Enable quiet hours").check();
      await hours.getByLabel("Time zone").fill("America/Vancouver");
      const saveHours = hours.getByRole("button", { name: "Save quiet hours" });
      page.once("dialog", (d) => d.dismiss());
      await saveHours.press("Enter");
      assert.match(await hours.locator("summary").innerText(), /Off/);
      page.once("dialog", (d) => d.accept());
      await saveHours.press("Enter");
      await hours.getByText("Quiet hours saved.").waitFor();
      await check();
      await hours.screenshot({ path: ".data/hours-" + width + ".png" });
      await hours.locator("summary").press("Enter");
      await click("Try an offline mission");
      await wait("12 units to request");
      await check();
      assert.equal(calls, before);
      await click("Close walkthrough");
      await page
        .getByLabel("Manager goal")
        .fill("Review inventory stock and reorder demand");
      const reviewEndpoint = "**/api/" + office + "/workflows";
      let expire = true;
      await page.route(reviewEndpoint, async (route) => {
        if (
          !expire ||
          route.request().method() !== "POST" ||
          route.request().postDataJSON()?.kind !== "plan"
        )
          return route.continue();
        expire = false;
        const response = await route.fetch(),
          json = await response.json();
        json.staffingReview.expires = Date.now() - 1;
        await route.fulfill({ response, json });
      });
      await click("Preview plan");
      await wait("Review ended");
      assert.equal(
        await page.getByLabel("Manager goal").inputValue(),
        "Review inventory stock and reorder demand",
      );
      assert.equal(await page.getByText("Authorize and start").count(), 0);
      await check();
      await page.getByRole("button", { name: "Review again" }).press("Enter");
      await wait("Review expires at");
      await page.unroute(reviewEndpoint);
      await wait("Authorize and start");
      await wait("One job · up to 4 hours");
      await page
        .locator(".goalDesk .tempOption")
        .last()
        .getByText(/high effort/)
        .waitFor();
      assert.ok(
        (await page.locator(".goalDesk .tempOption").last().boundingBox())!
          .height < 500,
      );
      await page
        .locator(".goalDesk .tempOption")
        .last()
        .screenshot({ path: ".data/temp-preview-" + width + ".png" });
      await page.getByLabel("Use permanent staff only").check();
      await click("Preview plan");
      await wait("Authorize and start");
      assert.equal(await page.getByText(/One job · up to/).count(), 0);
      await page.getByLabel("Use permanent staff only").uncheck();
      await click("Preview plan");
      await wait("One job · up to 4 hours");
      assert.equal(calls, before);
      await check();
      if (width === 1440) {
        await click("Authorize and start");
        await page
          .getByText("Ready for owner", { exact: true })
          .waitFor({ timeout: 14000 });
        await check();
        await wait("Access ended");
        await click("Accept and learn");
        await wait("Accepted");
        await page.getByLabel("Use relevant memory").check();
        await click("Preview plan");
        await wait("Lesson · Check stock counts");
        assert.equal(calls, 2);
      }
      await click("Dismiss");
      const search = page.getByLabel("Search workflows");
      await search.fill("support");
      await click("Preview Support triage");
      await wait("Trust and install");
      await check();
      await click("Back to catalog");
      await click("Explore example workflow");
      await wait("Trust and install");
      await check();
      page.once("dialog", (d) => d.accept());
      await click("Trust and install");
      await wait("Review assignment");
      await check();
      page.once("dialog", (d) => d.accept());
      await click("Revoke");
      await page.getByText("Review assignment").waitFor({ state: "hidden" });
      await click("Advanced");
      await click("Progress");
      await wait("Pipeline monitor");
      await wait("Build verification");
      await check();
      await click("Portfolio");
      await click("Edit workspace");
      await page.getByLabel("Company name").fill("Pilot " + width);
      await click("Save workspace");
      await page.getByRole("heading", { name: "Pilot " + width }).waitFor();
      await check();
      if (process.env.SHOTS)
        await page.screenshot({
          path: ".data/portfolio-" + width + ".png",
          fullPage: true,
        });
      await click("Simulation lab");
      await click("Run simulation");
      await wait("5/6");
      await check();
      if (process.env.SHOTS)
        await page.screenshot({
          path: ".data/review-" + width + ".png",
          fullPage: true,
        });
      await click("Adopt lesson");
      await wait("Adopted");
      await page.reload();
      await page
        .locator("nav [aria-current=page]")
        .filter({ hasText: "Simulation lab" })
        .waitFor();
      assert.equal(page.url(), url + "/workspace/" + office + "/lab");
      assert.equal(
        await page.getByLabel("Company", { exact: true }).inputValue(),
        office,
      );
      await click("Company memory");
      await wait("Active");
      await page.getByRole("button", { name: "Files", exact: true }).click();
      await page.getByText("Add a note or review Markdown").click();
      await page.getByLabel("Evidence source").fill("notes.md");
      await page
        .getByLabel("Note excerpt")
        .fill("Review references before onboarding");
      await click("Save reviewed note");
      await page.getByText("notes.md", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Revise", exact: true }).click();
      await page.getByLabel("Note excerpt").fill("New agreement");
      await click("Save reviewed note");
      await page.getByText("New agreement", { exact: true }).waitFor();
      await page
        .getByRole("button", { name: "Previous versions" })
        .press("Enter");
      await check();
      page.once("dialog", (dialog) => dialog.accept());
      await page
        .getByRole("button", { name: "Restore version" })
        .press("Enter");
      await page
        .getByText("New agreement", { exact: true })
        .waitFor({ state: "detached" });
      await page
        .getByText("Review references before onboarding", { exact: true })
        .waitFor();
      await check();
      await page.getByText("Take your notes to Obsidian").press("Enter");
      await page
        .getByRole("button", { name: "Download Obsidian folder" })
        .waitFor();
      const [zip] = await Promise.all([
        page.waitForEvent("download"),
        click("Download Obsidian folder"),
      ]);
      const path = await zip.path();
      assert(path);
      const note = execFileSync(
        "python3",
        [
          "-c",
          "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]);print(z.read(next(n for n in z.namelist() if not n.endswith('/Index.md'))).decode())",
          path,
        ],
        { encoding: "utf8" },
      );
      const edited = note.replace(
        "Review references before onboarding",
        "Check signed references",
      );
      const choose = () =>
        page.getByLabel("Choose edited Markdown").setInputFiles({
          name: "change.md",
          mimeType: "text/markdown",
          buffer: Buffer.from(edited),
        });
      await choose();
      await wait("Proposed edit");
      await check();
      await click("Discard edit");
      await choose();
      await page
        .getByRole("button", { name: "Save as new version" })
        .press("Enter");
      await wait("New version saved");
      await choose();
      await wait("No new changes");
      await check();
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.getByText("Export Markdown").click(),
      ]);
      assert.equal(download.suggestedFilename(), office + "-memory.md");
      await page.getByRole("button", { name: "Notebook", exact: true }).click();
      if(await page.getByRole("button",{name:"Write a note",exact:true}).isVisible()) await page.getByRole("button",{name:"Write a note",exact:true}).click();
      await page
        .getByLabel("Remember for")
        .selectOption({ label: "Only me · excluded from AI recall" });
      await page.getByLabel("Scoped note").fill("Private office guidance");
      await page.getByRole("button", { name: "Remember", exact: true }).click();
      const share = page.getByRole("button", {
        name: "Copy to company library",
      });
      await share.waitFor();
      await check();
      page.once("dialog", (d) => d.dismiss());
      await share.click();
      assert.equal(await page.getByText(/^Owner guidance /).count(), 0);
      page.once("dialog", (d) => d.accept());
      await share.click();
      await page.getByRole("button", { name: "Files", exact: true }).click();
      await page
        .getByText(/^Owner guidance /)
        .first()
        .waitFor();
      await check();
      await click("Roll back");
      await wait("Restored v1");
      await click("Simulation lab");
      await page.getByLabel("Scenario").selectOption("exhausted");
      await click("Run simulation");
      await wait("All routes cooling down");
      await click("Reset lab limits");
      await wait("New simulation window");
      await click("Resume checkpoint");
      await wait("Adopt lesson");
      await click("Run history");
      await check();
      await click("evt-002");
      await page.getByLabel("Event ID").fill("evt-002");
      await click("Run simulation");
      await wait("Duplicate event");
      await click("Team");
      await click("Enable hiring");
      await click("Add team member");
      await page
        .getByLabel("Employee", { exact: true })
        .fill("Pilot researcher");
      await page.getByLabel("Role template").selectOption("Writing");
      await page.getByLabel("Expected deliverable").fill("One supplier memo");
      await page.getByText(/Additional skill sets/).click();
      await page
        .locator(".hirePacks")
        .getByRole("checkbox", { name: "Design", exact: true })
        .check();
      await page
        .locator(".proposedSeat")
        .screenshot({ path: ".data/proposal-" + width + ".png" });
      await check();
      const template = page.getByLabel("Role template");
      await template.focus();
      page.once("dialog", (dialog) => void dialog.dismiss());
      await template.selectOption("Review");
      assert.equal(await template.inputValue(), "Writing");
      await click("Review hire");
      await page.getByRole("button", { name: "Approve hire" }).press("Enter");
      await wait("Pilot researcher");
      await check();
      const fixture = new Runner(
        lab,
        async () => ({ status: "timeout" }),
        100,
        500000,
      );
      await fixture.run(office, {
        event: "missing-" + width,
        employee: office + "-researcher",
        chain: ["codex"],
      });
      assert.equal(fixture.list(office).pendingUsage.length, 1);
      await click("Runner");
      const missing = page
        .locator("summary")
        .filter({ hasText: "Verify missing usage" });
      await missing.press("Enter");
      const count = page.getByPlaceholder("Verified tokens");
      await count.fill("10");
      await check();
      page.once("dialog", (d) => d.accept());
      await count.press("Enter");
      await missing.waitFor({ state: "detached" });
      assert.equal(fixture.list(office).pendingUsage.length, 0);
      await page
        .getByLabel("Assigned researcher")
        .selectOption({ label: "Pilot researcher" });
      await page
        .getByLabel("Objective", { exact: true })
        .fill("Draft an internal onboarding checklist for a new customer.");
      await click("Review brief");
      await wait("Brief for Codex");
      await page
        .locator(".routeStats strong")
        .filter({ hasText: /effort/ })
        .first()
        .waitFor();
      await check();
      await click("Run local checklist");
      await wait("Awaiting review");
      await click("Accept result");
      await page
        .locator(".job.receipt")
        .getByText("Accepted", { exact: true })
        .first()
        .waitFor();
      await check();
      if (process.env.SHOTS)
        await page.screenshot({
          path: ".data/runner-" + width + ".png",
          fullPage: true,
        });
      await click("Decisions");
      await page.locator("input[name=event]").fill("qa-" + width);
      await page.locator("input[name=identity]").check();
      await page.locator("input[name=current]").check();
      await page.locator("input[name=current]").check();
      await click("Assess record");
      await click("Accept assessment");
      await wait("Accepted");
      await check();
      await click("Extensions");
      await click("Enable research");
      const practice = page.locator(".agencyPractice");
      await practice.locator("summary").press("Enter");
      await click("Load 10 sample leads");
      await click("Maple Dental");
      assert.equal(
        await practice.getByRole("button", { name: "Shortlist" }).count(),
        0,
      );
      await click("Birch Dental");
      await check();
      const practiceUrl = url + "/api/" + office + "/prospects";
      const postPractice = (fields: object) =>
        page.request.post(practiceUrl, {
          headers: { authorization: "Bearer synthetic-owner", origin: url },
          data: { kind: "practice", ...fields },
        });
      const sample = await (await postPractice({ action: "open" })).json();
      assert.equal(
        (
          await postPractice({
            action: "move",
            revision: sample.revision,
            domain: sample.rows[2].evidence.domain,
            next: "Pass",
          })
        ).status(),
        200,
      );
      await click("Shortlist");
      await wait("Practice changed");
      await click("Reload practice");
      await click("Shortlist");
      await click("Book discovery");
      await practice.getByLabel("Estimated value in CAD").fill("4500");
      await click("Prepare proposal");
      await wait("Review contract");
      await check();
      if (process.env.SHOTS)
        await practice.screenshot({
          path: join(tmpdir(), "agency-" + width + ".png"),
        });
      await click("Disable research");
      const history = page
        .locator(".readHistory")
        .filter({ hasText: "Connected tool activity" });
      await history.locator("summary").press("Enter");
      await history.getByText("No connected tool reads recorded.").waitFor();
      await page.getByRole("button",{name:"Review permissions",exact:true}).click();
      await click("Test offline");
      await click("Install for");
      await wait("Granted to");
      await check();
      const grants = new Registry(lab.db, fixture.team);
      const app = grants.list(office).installed[0];
      await new ToolReads(lab.db, grants).read(
        office,
        app.employee,
        app.spec.id,
        app.spec.tool,
        new AbortController().signal,
        async () => "synthetic output",
      );
      await history
        .getByRole("button", { name: "Refresh activity" })
        .press("Enter");
      await history.getByText("Completed", { exact: true }).waitFor();
      assert(!(await history.innerText()).includes("synthetic output"));
      await history.screenshot({ path: ".data/reads-log-" + width + ".png" });
      await check();
      page.once("dialog", d=>d.accept());
      await click("Remove grant");
      await page
        .getByText("Granted to", { exact: false })
        .first()
        .waitFor({ state: "hidden" });

      const upload = async (value: string) =>
        page
          .locator('input[type="file"][accept=".md,.json"]')
          .first()
          .setInputFiles({
            name: "test.json",
            mimeType: "application/json",
            buffer: Buffer.from(value),
          });
      await upload(packages.first);
      const fp = page.getByLabel("Publisher fingerprint");
      await fp.fill("x".repeat(64));
      await wait("Fingerprint does not match");
      assert.ok(
        await page
          .getByRole("button", { name: "Install for" })
          .first()
          .isDisabled(),
      );
      await fp.fill(packages.fingerprint);
      await fp.press("Tab");
      await page.keyboard.press("Enter");
      await click("Install for");
      await wait("Granted to");
      await click("Pause access");
      await wait("Resume access");
      await click("Resume access");
      await wait("Access resumed");
      await upload(packages.next);
      await page.getByLabel("Analytics property ID").fill("123");
      await click("Test offline");
      await wait("Sample report passed");
      await check();
      await click("Update for");
      await wait("Paused · review");
      await check();
      if (process.env.SHOTS)
        await page.screenshot({
          path: join(tmpdir(), "cos5-ui-" + width + ".png"),
        });
      const endpoint = url + "/api/" + office + "/extensions";
      assert.equal((await page.request.get(endpoint)).status(), 401);
      const headers = { authorization: "Bearer synthetic-owner", origin: url };
      const { installed } = await (
        await page.request.get(endpoint, { headers })
      ).json();
      const grant = installed.find((g: { paused: boolean }) => g.paused);
      const other = await page.request.post(endpoint, {
        headers,
        data: { kind: "approve", id: grant.spec.id, hash: grant.hash },
      });
      assert.equal(other.status(), 200);
      await click("Approve access");
      await wait("Installation changed");
      await click("Reload library");
      await wait("Granted to");
      const exported = page.waitForEvent("download");
      await page.getByRole("link", { name: "Export package" }).click();
      const packageDownload = await exported;
      assert.equal(packageDownload.suggestedFilename(), "traffic-review.json");
      await packageDownload.delete();

      for (const testHeaders of [
        { origin: url },
        { ...headers, origin: "https://example.invalid" },
      ]) {
        const denied = await page.request.post(endpoint, {
          headers: testHeaders,
          data: { kind: "analyticsDesk", input: { op: "inspect" } },
        });
        assert.ok([401, 403].includes(denied.status()));
      }
      const view = page.locator(".analyticsReview");
      await view.locator("summary").first().press("Enter");
      await view.getByRole("button", { name: "Inspect tools" }).press("Enter");
      await view.getByText("publish_report · Blocked").waitFor();
      const guide = view.locator(".credentialGuide");
      const guideToggle = guide.locator("summary");
      assert.equal(await guide.evaluate(e => (e as HTMLDetailsElement).open), false);
      await guideToggle.press("Enter");
      assert.match(await guide.innerText(), /No live credential/);
      assert.match(await guide.innerText(), /resume access and inspect tools/);
      assert.match(await guide.innerText(), /Connected tool activity/);
      assert.equal(await guide.locator("input, textarea, select").count(), 0);
      assert.equal(await view.locator('input[type="password"]').count(), 0);
      await guide.screenshot({path: join(".data", "credential-guide-" + width + ".png")});
      await guideToggle.press("Enter");
      await view.getByText("analytics_summary · Eligible for one read").click();
      await view.screenshot({
        path: join(".data", "gateway-" + width + ".png"),
      });
      await check();
      await view
        .getByRole("button", { name: "Run sample read" })
        .press("Enter");
      await view.getByText("Sample counts · Reference only").waitFor();
      await view.getByText("Active users").waitFor();
      await view.screenshot({
        path: join(".data", "summary-" + width + ".png"),
      });
      if (!(await history.evaluate((e) => (e as HTMLDetailsElement).open)))
        await history.locator("summary").press("Enter");
      await history.getByRole("button", { name: "Refresh activity" }).click();
      await history
        .getByText(/Analytics tool inspection/)
        .waitFor({ state: "attached" });
      await history
        .getByText(/Analytics summary/)
        .waitFor({ state: "attached" });
      await check();
      page.once("dialog", (d) => d.dismiss());
      await view
        .getByRole("button", { name: "Disconnect Analytics" })
        .press("Enter");
      await view.getByText("Sample counts · Reference only").waitFor();
      await view.getByRole("button", { name: "Inspect tools" }).click();
      await view.getByRole("button", { name: "Run sample read" }).waitFor();
      page.once("dialog", (d) => d.accept());
      await view
        .getByRole("button", { name: "Disconnect Analytics" })
        .press("Enter");
      await wait("Resume access");
      assert.equal(await view.count(), 0);
      await click("Resume access");
      await wait("Access resumed");
      await view.locator("summary").first().press("Enter");
      assert.equal(
        await view.getByRole("button", { name: "Run sample read" }).count(),
        0,
      );
      const settings = page.locator(".propertyEdit");
      await settings.locator("summary").press("Enter");
      await settings.getByLabel("New property ID").fill("456");
      await settings.screenshot({ path: ".data/property-" + width + ".png" });
      await check();
      page.once("dialog", (d) => d.dismiss());
      await settings.getByRole("button").press("Enter");
      await settings.getByLabel("New property ID").waitFor();
      page.once("dialog", (d) => d.accept());
      await settings.getByRole("button").press("Enter");
      await wait("Property changed. Review before granting access.");
      await wait("Paused · review");
      await click("Approve access");
      await wait("Access approved");
      await click("Roll back to property 123");
      await wait("Paused · review");
      await page.getByLabel("Keep a copy").check();
      page.once("dialog", d=>d.accept());
      await click("Remove grant");
      await wait("Grant removed");
      await wait("Saved copy · No access");
      page.once("dialog", d=>d.accept());
      await click("Delete saved copy");
      await wait("Saved copy deleted");
      const team = fixture.team;
      for (const person of team
        .get(office)
        .employees.filter((x) => x.role === "Researcher" && x.active))
        team.apply(office, { kind: "retire", employee: person.id });
      await click("Reload");
      await wait("Hire a researcher in Team");
      await page.getByRole("button",{name:"Review permissions",exact:true}).click();
      assert.ok(
        await page
          .getByRole("button", { name: "Install for" })
          .first()
          .isDisabled(),
      );
      await check();
      assert.deepEqual(errors, []);
      console.log(width, "passed");
      await page.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  server.close();
  lab.db.close();
}
