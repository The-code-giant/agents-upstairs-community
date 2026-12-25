import { generateKeyPairSync } from "node:crypto";
import { starter, signPlugin, inspectPlugin } from "../../../sdk/extensions/hooks.ts";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { serve } from "../../../server/http";
import { Lab } from "../../../server/lab";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:"),
      prompts: string[] = [];
    const finish = JSON.stringify({ action: "finish", reason: "Checked" });
    const queue = [
      "Draft",
      JSON.stringify({ action: "revise", reason: "Check consent" }),
      "Verified consent",
      finish,
      "Checked outreach",
      finish,
    ];
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async (_, p) => {
        prompts.push(p);
        return { status: "ok", tokens: 5, text: queue.shift() };
      },
    );
    lab.db
      .prepare("INSERT OR REPLACE INTO limit_controls VALUES(?,0,1)")
      .run("studio");
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const page = await browser.newPage({ viewport: { width, height: 940 } });
    try {
      const addr = server.address();
      assert(addr && typeof addr === "object");
      const url = "http://127.0.0.1:" + addr.port + "/workspace/studio/";
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(10000);
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );

      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });

      const open = async () =>
        page
          .locator("summary")
          .filter({ hasText: "Decision journals" })
          .first()
          .click();
      const denied = await page.request.post(
        new URL("/api/studio/extensions", url).href,
        { data: { kind: "journal", input: { op: "enable" } } },
      );
      assert.ok([401, 403].includes(denied.status()));
      await page.goto(url + "extensions");
      await open();
      await button("Preview Office journal").press("Enter");
      await button("Install disabled").click();
      await button("Enable journal").click();
      await button("Disable journal").waitFor();
      lab.db.exec(
        "CREATE TRIGGER offline BEFORE UPDATE ON receipt_events WHEN NEW.state='delivered' BEGIN SELECT raise(ABORT,'offline');END",
      );
      await page.goto(url + "work");
      const goal = "Check outreach request",
        rule = "Verify the consent record.";
      const setup = async () => {
        await page.getByLabel("Project goal").fill(goal);
        await page.getByLabel("Who starts?").selectOption("studio-researcher");
      };
      await setup();
      await button("Start project").click();
      await page
        .getByText("Review and accept")
        .click({ timeout: 25000 });
      async function hold(held: boolean) {
        const revision = Number(
          lab.db
            .prepare(
              "SELECT max(revision) rev FROM execution_holds WHERE scope='studio'",
            )
            .get()?.rev ?? 0,
        );
        const res = await page.evaluate(
          async (input) =>
            (
              await fetch("/api/holds", {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: "Bearer fixture",
                },
                body: JSON.stringify(input),
              })
            ).status,
          { scope: "studio", held, revision },
        );
        assert.equal(res, 200);
      }
      await hold(true);
      await button("Accept internal result").click();

      await page.getByLabel("Reusable guidance").waitFor();
      await page.goto(url + "extensions");
      await open();
      await page.getByText("0 delivered · 1 waiting · 0 failed").waitFor();
      await hold(false);
      await hold(true);
      await page.reload();
      await open();
      await page.getByText("Resume the office before retrying.").waitFor();
      assert.ok(await button("Retry failed receipts").isDisabled());
      await hold(false);
      await page.reload();
      await open();
      await button("Retry failed receipts").waitFor();
      lab.db.exec("DROP TRIGGER offline");
      await button("Retry failed receipts").click();
      await page.getByText("1 delivered · 0 waiting · 0 failed").waitFor();
      const card = page
        .locator("details")
        .filter({ has: button("Disable journal") })
        .first();
      await card.screenshot({ path: ".data/hooks-" + width + ".png" });
      assert(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await page.getByRole("link", { name: /Open project / }).click();
      await page.getByLabel("Reusable guidance").waitFor();
      await page.goto(url + "extensions");
      await open();
      await page.getByText("Package details").click();
      await button("Disable journal").press("Enter");
      await button("Enable journal").waitFor();
      assert.ok(
        await button("Enable journal").evaluate(
          (e) => e === document.activeElement,
        ),
      );
      assert.ok(await page.getByText(/SHA-256/).isVisible());
      page.once("dialog", (d) => d.accept());
      await button("Remove journal").click();
      await button("Preview Office journal").waitFor();
      const upload = page.getByLabel("Import signed journal");
      await upload.setInputFiles({
        name: "bad.json",
        mimeType: "application/json",
        buffer: Buffer.from("{"),
      });
      await page.getByText("Choose a valid JSON journal file.").waitFor();
      const response = page.waitForResponse(
        (r) =>
          r.url().endsWith("/extensions") && r.request().method() === "POST",
      );
      await upload.setInputFiles({
        name: "bad.json",
        mimeType: "application/json",
        buffer: Buffer.from("{}"),
      });
      assert.equal((await response).status(), 400);
      await page.getByText(/Use a signed receipt plugin/).waitFor();
      const doc = signPlugin(
        { ...starter, id: "journal-demo", title: "Decision ledger" },
        generateKeyPairSync("ed25519").privateKey,
      );
      await page.getByLabel("Import signed journal").setInputFiles({
        name: "signed.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(doc)),
      });
      await button("Install disabled").waitFor();
      assert.ok(await button("Install disabled").isDisabled());
      await page.getByLabel("Publisher fingerprint").fill("incorrect");
      await page.getByText(/Fingerprint does not match/).waitFor();
      const journal = page
        .locator(".readHistory")
        .filter({ hasText: "Decision journals" });
      assert(await journal.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await page
        .getByLabel("Publisher fingerprint")
        .fill(inspectPlugin(doc).publisher);
      await button("Install disabled").press("Enter");
      await page.getByText("Decision ledger · Disabled").waitFor();
      await page.getByText("Package details").click();
      assert(await journal.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await journal.screenshot({ path: ".data/journal-" + width + ".png" });
      await hold(true);
      await page.reload();
      await open();
      assert.ok(await button("Enable journal").isDisabled());
      assert.equal(prompts.length, 4);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "journal preview, grant, acceptance, recovery, revoke and remove passed",
      );
    } catch (e) {
      console.error((await page.locator("body").innerText()).slice(-1100));
      throw e;
    } finally {
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
