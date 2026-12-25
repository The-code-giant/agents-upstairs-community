// Two data roots, one checkout. All mutations go through the browser.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
const errors: string[] = [];
function inspect(root: string, expected: number, restored = false) {
  const db = new DatabaseSync(join(root, ".data", "office.sqlite"), {
    readOnly: true,
  });
  try {
    for (const table of [
      "work",
      "reservations",
      "extensions",
      "employee_checks",
      "report_schedules",
    ]) {
      assert.equal(
        db.prepare("SELECT count(*) n FROM " + table).get()?.n,
        0,
        table,
      );
    }
    assert.equal(
      db.prepare("SELECT count(*) n FROM companies").get()?.n,
      expected,
    );
    if (restored) {
      const office = db
        .prepare("SELECT office FROM recovered_history")
        .get()?.office;
      assert.equal(typeof office, "string");
      assert.equal(
        db
          .prepare(
            "SELECT held FROM execution_holds WHERE scope=? ORDER BY revision DESC LIMIT 1",
          )
          .get(String(office))?.held,
        1,
      );
    }
  } finally {
    db.close();
  }
}
async function launch(root: string, width: number) {
  const child = spawn(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), resolve("server/index.ts")],
    {
      cwd: root,
      env: { HOME: root, PATH: "", PORT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const done = once(child, "exit");
  let out = "";
  const timer = setTimeout(() => child.kill("SIGKILL"), 60000);
  try {
    const base = await Promise.race([
      new Promise<string>((resolve) =>
        child.stdout.on("data", (chunk) => {
          out += chunk;
          const found = out.match(/http:\/\/127\.0\.0\.1:\d+\n/);
          if (found) resolve(found[0].trim());
        }),
      ),
      done.then(() => {
        throw Error("Host exited before startup");
      }),
    ]);
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      serviceWorkers: "block",
    });
    page.setDefaultTimeout(6000);
    page.on("pageerror", (e) => errors.push(e.name));
    await page.route("**/*", (r) => {
      if (new URL(r.request().url()).origin !== base) {
        errors.push("unexpected origin");
        return r.abort();
      }
      return r.continue();
    });
    const btn = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const click = (name: string) => btn(name).click();
    const field = (name: string) => page.getByLabel(name, { exact: true });
    const stop = async () => {
      clearTimeout(timer);
      child.kill("SIGTERM");
      assert.equal((await done)[0], 0);
      await page.close();
    };
    await page.goto(base);
    return { base, page, btn, click, field, stop };
  } catch (error) {
    clearTimeout(timer);
    child.kill("SIGKILL");
    throw error;
  }
}
async function onboarding(
  host: Awaited<ReturnType<typeof launch>>,
  root: string,
  password: string,
) {
  const { page, click, field } = host;
  await page.getByRole("heading", { name: "Welcome to Agents Upstairs" }).waitFor();
  await field("Owner key").fill(
    readFileSync(join(root, ".data", "owner-key"), "utf8"),
  );
  await click("Unlock");
  await click("Set up on this device");
  await click("Continue");
  await field("Your name").fill("Recovery owner");
  await field("Local password").fill(password);
  await field("Confirm password").fill(password);
  await click("Create local profile");
  await click("Continue locally");
  await click("Set up later");
}
try {
  for (const width of [1440, 375]) {
    const root = mkdtempSync(join(tmpdir(), "cos-recovery-"));
    const newRoot = mkdtempSync(join(tmpdir(), "cos-recovered-"));
    const password = randomUUID();
    const company = "Recovery studio";
    const start = Date.now();
    let running: Awaited<ReturnType<typeof launch>> | undefined;
    try {
      const source = (running = await launch(root, width));
      await onboarding(source, root, randomUUID());
      const { page, click, field } = source;
      await page.getByLabel(/Create an empty office/).check();
      await click("Continue");
      await field("Organization name").fill(company);
      await click("Continue with a team");
      await click("Continue with CEO");
      await page.getByLabel(/Review team manually/).check();
      await page
        .locator("textarea")
        .fill(
          "Review recovery procedures and report any missing documentation to the founder.",
        );
      await page.getByRole("checkbox").check();
      await click("Propose a team");
      await field("Employee 1").fill("Harper");
      await click("Review permissions");
      await click("Review first assignment");
      await click("Approve team & enter");
      await page.waitForURL(/\/workspace\/org[a-f0-9]+\//);
      const office = new URL(page.url()).pathname.split("/")[2];
      await page.goto(source.base + "/workspace/" + office + "/usage");
      await click("Backups");
      const box = page.getByRole("dialog", { name: "Company backups" });
      const download = async (name: string) => {
        const d = page.waitForEvent("download");
        await click(name);
        const item = await d;
        const target = join(root, item.suggestedFilename());
        await item.saveAs(target);
        return target;
      };
      const key = await download("Download new key");
      await box.getByLabel("Recovery key").setInputFiles(key);
      const archive = await download("Save encrypted copy");
      await box.getByLabel("Encrypted archive").setInputFiles(archive);
      await click("Check isolated restore");
      await box.getByText(/Verified in/).waitFor();
      const history = await download("Save recovery history");
      const hash = await box.locator(".historyProof code").first().innerText();
      assert.equal(
        hash,
        createHash("sha256").update(readFileSync(history)).digest("hex"),
      );
      inspect(root, 1);
      await source.stop();
      // Remove only this drill's disposable source data. Downloads are outside .data.
      rmSync(join(root, ".data"), { recursive: true });
      running = undefined;
      const target = (running = await launch(newRoot, width));
      await onboarding(target, newRoot, password);
      await target.click("Restore from an encrypted backup");
      const review = target.page.locator(".restoreDialog");
      await review.getByLabel("Original company ID").fill(office);
      for (const [name, file] of [
        ["Original recovery key", key],
        ["Encrypted backup", archive],
        ["Recovery history", history],
      ])
        await review.getByLabel(name).setInputFiles(file);
      const fp = review.getByLabel("Trusted history fingerprint");
      await fp.fill("0".repeat(64));
      await target.click("Check backup");
      await review.getByRole("alert").waitFor();
      inspect(newRoot, 0);
      await fp.fill(hash);
      const damaged = readFileSync(archive);
      damaged[Math.floor(damaged.length / 2)] ^= 1;
      await review
        .getByLabel("Encrypted backup")
        .setInputFiles({
          name: "damaged.cosbak",
          mimeType: "application/octet-stream",
          buffer: damaged,
        });
      await Promise.all([
        target.page.waitForResponse(
          (r) => r.url().endsWith("/api/restore-office") && !r.ok(),
        ),
        target.click("Check backup"),
      ]);
      await review.getByRole("alert").waitFor();
      inspect(newRoot, 0);
      await review.getByLabel("Encrypted backup").setInputFiles(archive);
      await target.click("Check backup");
      await review.locator(".restore-review").waitFor();
      await review
        .getByText(/Harper/)
        .first()
        .waitFor();
      assert(await target.btn("Create paused office").isDisabled());
      assert(
        await review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      await review.screenshot({ path: ".data/loss-drill-" + width + ".png" });
      inspect(newRoot, 0);
      await review.getByRole("checkbox").check();
      await target.click("Create paused office");
      await target.click("Open paused office");
      await target.page.waitForURL(/\/workspace\/org[a-f0-9]+\//);
      const restored = new URL(target.page.url()).pathname.split("/")[2];
      assert.notEqual(restored, office);
      inspect(newRoot, 1, true);
      await target.stop();
      running = undefined;
      const restarted = (running = await launch(newRoot, width));
      await restarted.field("Local password").fill(password);
      await restarted.click("Unlock");
      await restarted.page.getByText(new RegExp(company)).first().waitFor();
      await restarted.page.goto(
        restarted.base + "/workspace/" + restored + "/usage",
      );
      await restarted.click("Backups");
      await restarted.page
        .getByText("Recovered history", { exact: true })
        .waitFor();
      await restarted.page
        .getByText("Recovered history", { exact: true })
        .click();
      const records = restarted.page.locator(".restored");
      await records.getByLabel("Original key").setInputFiles(key);
      await records.getByLabel("Record type").selectOption("employees");
      await restarted.click("Read records");
      await records
        .getByText(/Harper/)
        .first()
        .waitFor();
      assert.equal(await records.locator("dl").count(), 3);
      await restarted.click("Lock history");
      assert.equal(await records.locator("dl").count(), 0);
      assert.equal(await records.getByLabel("Original key").inputValue(), "");
      inspect(newRoot, 1, true);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "UI setup, verified downloads, wrong fingerprint, approval, paused recovery, restart, zero work or grants",
        Date.now() - start,
        "ms",
      );
    } finally {
      try {
        await running?.stop();
      } finally {
        for (const d of [root, newRoot])
          rmSync(d, { recursive: true, force: true });
      }
    }
  }
} finally {
  await browser.close();
}
