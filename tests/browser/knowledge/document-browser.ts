import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";

import { serve } from "../../../server/http";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const web of [true, false])
    for (const width of [1440, 375]) {
      const lab = new Lab(":memory:");
      const calls: string[] = [];
      const server = serve(
        lab,
        "fixture",
        "dist",
        undefined,
        undefined,
        undefined,
        async (_, p) => {
          calls.push(p);
          return {
            status: "ok",
            tokens: 2,
            text:
              calls.length === 1
                ? "Private copy of PINNED_LINE"
                : JSON.stringify({
                    action: "finish",
                    reason: "The sample is ready.",
                  }),
          };
        },
      );
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      try {
        const addr = server.address();
        assert(addr && typeof addr !== "string");
        const base = "http://127.0.0.1:" + addr.port + "/workspace/studio/";

        const employee = "studio-researcher";
        const page = await browser.newPage({
          viewport: { width, height: 950 },
        });
        page.setDefaultTimeout(5000);
        await page.addInitScript(() =>
          sessionStorage.setItem("owner", "fixture"),
        );
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        const requests: string[] = [];
        page.on("request", (r) => {
          if (!r.url().startsWith(new URL(base).origin + "/"))
            errors.push(r.url());
          if (r.postData()) requests.push(r.postData()!);
        });
        if (web) {
          lab.db
            .prepare("INSERT INTO dialogue VALUES(?,?,?,?,?,?,?)")
            .run(
              "studio",
              crypto.randomUUID(),
              "studio-manager",
              "What is our offer?",
              "PRIVATE_CHAT_SENTINEL",
              "Answered",
              Date.now(),
            );
          await page.goto(base + "manager");
          await page.getByLabel("Message", { exact: true }).fill("Unsent note");
          await page.getByText(/Turn into work/).click();
          await page
            .getByLabel("What counts as done?")
            .fill("Quote only the selected lines");
          await page.getByLabel("Target date").fill("2030-05-22");
          await page.getByLabel("Max Codex runs").selectOption("8");
          await page.getByLabel("First assignment").selectOption(employee);
          await page.getByText(/Add sources or edit in Work/).click();
          assert.equal(
            await page.getByLabel("Project goal").inputValue(),
            "What is our offer?",
          );
          await page.getByText(/Return updates to your chat/).waitFor();
          assert.equal(calls.length, 0);
          await page.reload();
          await page.getByText(/Return updates to your chat/).waitFor();
          assert.equal(
            await page.getByLabel("What counts as done?").inputValue(),
            "Quote only the selected lines",
          );
          assert.equal(
            await page.getByLabel("Maximum Codex runs").inputValue(),
            "8",
          );
          assert.equal(
            await page.getByLabel("Target date").inputValue(),
            "2030-05-22",
          );
          assert.equal(
            await page.getByLabel("Who starts?").inputValue(),
            employee,
          );
        } else {
          await page.goto(base + "manager");
          await page.getByRole("button", { name: "Plan a task" }).click();
          await page
            .getByLabel("What should the team deliver?")
            .fill("Summarize selected terms");
          await page.getByText(/Add sources or edit in Work/).click();
          await page.getByText(/Return updates to your chat/).waitFor();
        }
        await page.getByLabel("Project goal").fill("Summarize selected terms");
        const who = page.getByLabel("Who starts?");
        await who.selectOption(employee);
        const open = page.getByText(/Share selected lines with/);
        await open.press("Enter");
        const file = page.getByLabel("Private document");
        const start = page.getByRole("button", {
          name: "Start project",
          exact: true,
        });
        const card = page.locator(".privateDoc");
        const consent = page.getByLabel(/Allow Maya Chen to use line/);
        if (web) {
          const tab = page.getByRole("button", {
            name: "Public page",
            exact: true,
          });
          await tab.press("Enter");
          const preview = page.getByRole("button", {
            name: "Preview sample page",
          });
          await preview.click();
          const lines = page.getByRole("list", { name: "Page text" });
          await lines.waitFor();
          assert.equal(await lines.locator("li").count(), 6);
          assert.equal(calls.length, 0);
          assert(await start.isDisabled());
          await lines.getByRole("button").nth(2).press("ArrowDown");
          await page.keyboard.press("Enter");
          assert.equal(await page.getByLabel("From line").inputValue(), "4");
          assert.equal(await page.getByLabel("Through line").inputValue(), "4");
          await consent.check();
          await page.getByRole("button", { name: "Local file" }).click();
          assert(!(await lines.count()));
          await tab.click();
          await preview.click();
          await lines.waitFor();
          assert(!(await consent.isChecked()));
          await lines.getByRole("button").nth(3).click();
          await consent.check();
          await page.waitForFunction(
            () =>
              document.querySelector<HTMLInputElement>(".docConfirm input")
                ?.checked,
          );
          assert.equal(await lines.locator("[data-selected=true]").count(), 1);
          assert(await start.isEnabled());
          await card.screenshot({ path: ".data/web-pick-" + width + ".png" });
        } else {
          const upload = async (buffer: Buffer) =>
            file.setInputFiles({
              name: "invoice.md",
              mimeType: "text/markdown",
              buffer,
            });
          for (const invalid of [
            Buffer.from([0xff, 0xfe]),
            Buffer.alloc(262145),
          ]) {
            await upload(invalid);
            await page.getByText(/Choose a readable UTF/).waitFor();
            assert(await start.isDisabled());
          }
          const data = Buffer.from(
            "OMIT_FIRST\r\nPINNED_LINE ![test](https://example.invalid/image.png)\r\nOMIT_LAST",
          );
          await upload(data);
          const from = page.getByLabel("From line"),
            to = page.getByLabel("Through line");
          await from.fill("2");
          await to.fill("2");
          await consent.press("Space");
          await page.waitForFunction(
            () =>
              document.querySelector<HTMLInputElement>(".docConfirm input")
                ?.checked,
          );
          assert(await start.isEnabled());
          await to.fill("3");
          assert(!(await consent.isChecked()));
          await who.selectOption("");
          await who.selectOption(employee);
          await open.click();
          assert.equal(await file.inputValue(), "");
          await upload(data);
          await from.fill("2");
          await to.fill("2");
          await consent.check();
          await card.screenshot({ path: ".data/doc-pick-" + width + ".png" });
        }
        assert(
          await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        );
        await start.click();
        const review = page.getByRole("button", {
          name: "Review private draft",
        });
        await review.waitFor({ timeout: 14000 });
        assert.equal(calls.length, 1);
        const original = page.url();
        const before = requests.length;
        await page.goto(base + "office?view=focus");
        await page.locator(".officeQueueHead").click();
        await page
          .locator("#officeQueue button")
          .filter({ hasText: "Sharing request" })
          .click();
        await review.waitFor();
        assert.equal(requests.length, before);
        assert(
          !(await page.locator("body").innerText()).includes("PINNED_LINE"),
        );
        await review.click();
        const privateEdit = page.getByLabel("Text to share with the team");
        await privateEdit.fill("Unshared working copy");
        for (const mode of ["Operations view", "Living Office", "Focus"]) {
          await page.getByRole("button", { name: mode, exact: true }).click();
          assert.equal(await privateEdit.inputValue(), "Unshared working copy");
        }
        assert.equal(requests.length, before + 1);
        assert.equal(calls.length, 1);
        await page.goto(original);
        await review.waitFor();
        if (web) {
          assert.doesNotMatch(
            calls[0],
            /PRIVATE_CHAT_SENTINEL|Unsent note|What is our offer/,
          );
          assert.match(calls[0], /packaging design/);
          assert.match(calls[0], /juniper.example/);
          assert.doesNotMatch(calls[0], /free on Fridays|Request a quote/);
          assert(
            !requests.some((x) => /free on Fridays|Request a quote/.test(x)),
          );
        } else assert.match(calls[0], /PINNED_LINE/);
        assert(!requests.some((x) => /OMIT_FIRST|OMIT_LAST/.test(x)));
        await page.reload();
        await review.waitFor();
        assert(!(await page.getByText(/PINNED_LINE/).count()));
        if (web)
          await page
            .getByText(/Offline sample · https:.*juniper.example.*line 4/)
            .waitFor();
        if (web) {
          await page.goto(base + "manager");
          await page.locator(".requestBar").click();
          await review.waitFor();
          assert.equal(await page.getByText(/PINNED_LINE/).count(), 0);
          await review.click();
          await page.getByLabel("Text to share with the team").waitFor();
          await page
            .getByRole("button", { name: "Back to chat", exact: true })
            .click();
          assert.equal(await page.getByText(/PINNED_LINE/).count(), 0);
          await page.goto(base + "inbox");
          await page.locator(".requestBar").click();
          await review.waitFor();
          assert.equal(await page.getByText(/PINNED_LINE/).count(), 0);
        }
        await review.click();
        const edit = page.getByLabel("Text to share with the team");
        assert.match(await edit.inputValue(), /PINNED_LINE/);
        assert.equal(await page.locator(".monthlyChart").count(),0);
        await edit.fill(web?"Safe summary":"Month,Visits\n2025-02,1000\n2025-03,1120");
        assert.equal(await page.locator(".monthlyChart").count(),0);
        await card.screenshot({
          path:
            (web ? ".data/web-review-" : ".data/doc-review-") + width + ".png",
        });
        assert(
          await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        );
        page.once("dialog", (d) => d.accept());
        await page.getByText("Share edited draft for review").click();
        if (web) {
          await page
            .getByText("Edited text shared for internal review.")
            .waitFor();
          assert.equal(await page.getByText(/PINNED_LINE/).count(), 0);
          await page.getByText("Open project in Work ↗").click();
        }
        await page
          .getByText("The sample is ready.", { exact: true })
          .first()
          .waitFor({ timeout: 15000 });
        assert.equal(calls.length, 2);
        assert.match(calls[1],web?/Safe summary/:/2025-03,1120/);
        if(!web){
          const chart=page.locator(".monthlyChart");
          await chart.getByText("+12%").waitFor();
          assert.equal(await page.locator(".reviewAuthor strong").innerText(),"You");
          assert.match(await chart.innerText(),/Text released by you/);
          assert.doesNotMatch(await chart.innerText(),/PINNED_LINE/);
        }else assert.equal(await page.locator(".monthlyChart").count(),0);
        assert.doesNotMatch(
          calls[1],
          /PINNED_LINE|juniper.example|packaging design/,
        );
        assert.equal(
          lab.db.prepare("SELECT count(*) n FROM private_excerpts").get()?.n,
          0,
        );
        if (web) {
          const back = page.getByText(/Back to chat with/);
          await back.click();
          const card = page.locator(".threadWork");
          await card.getByText("Review in Work ↗").waitFor();
          assert.doesNotMatch(
            await card.innerText(),
            /PINNED_LINE|Safe summary|juniper.example/,
          );
          assert.equal(await page.locator(".thread .exchange").count(), 1);
          await card.getByText("Review here").click();
          const review=page.getByRole("dialog",{name:"Project review"});
          await review.getByText("Safe summary").waitFor();
          assert.doesNotMatch(await review.innerText(),/PINNED_LINE|juniper.example/);
          await review.getByRole("button",{name:"Close project review"}).click();
          await page.getByText(/View linked project/).click();
          await page.getByText("Review and accept").click();
          await page
            .getByRole("button", { name: "Accept internal result" })
            .click();
          await page.getByText("Acceptance record").waitFor();
          await back.click();
          await card.getByText("View accepted work").click();
          await card.getByText("Safe summary").waitFor();
          const webStamp = card.locator(".sourceStamp");
          await webStamp.waitFor();
          assert.match(
            await webStamp.innerText(),
            /Offline sample · Static text · Line 4/,
          );
          assert(
            await webStamp.evaluate(
              (el) => el.scrollWidth <= el.clientWidth + 1,
            ),
          );
          assert.doesNotMatch(
            await card.innerText(),
            /PINNED_LINE|juniper.example/,
          );
          assert.equal(calls.length, 2);
          await card.screenshot({
            path: ".data/manager-return-" + width + ".png",
          });
          await page.goto(base + "office");
          await page.locator(".hqDesk .threadWork").waitFor();
          assert.equal(await page.locator(".hqDesk .threadWork").count(), 1);
          await page
            .locator(".hqDesk .threadWork")
            .screenshot({ path: ".data/hq-return-" + width + ".png" });
          assert.equal(calls.length, 2);
        } else {
          const back = page.getByText(/Back to chat with/);
          await back.click();
          const threadCard = page.locator(".threadWork");
          await threadCard.getByText("Review in Work ↗").waitFor();
          assert.equal(await threadCard.locator(".sourceStamp").count(), 0);
          assert.doesNotMatch(
            await threadCard.innerText(),
            /PINNED_LINE|OMIT_FIRST|OMIT_LAST|invoice\.md|One-use recipient/,
          );
          await threadCard.getByText("Review in Work ↗").click();
          await page.getByText("Review and accept").click();
          await page
            .getByRole("button", { name: "Accept internal result" })
            .click();
          await page.getByText("Acceptance record").waitFor();
          const beforeReturn = requests.length;
          await back.click();
          await threadCard.getByText("View accepted work").click();
          await threadCard.getByText("2025-03,1120").waitFor();
          const stamp = threadCard.locator(".sourceStamp");
          await stamp.waitFor();
          const stampText = await stamp.innerText();
          assert.match(stampText, /Local file · invoice\.md · Line 2/);
          assert.match(stampText, /One-use recipient: Maya Chen/);
          assert.match(
            stampText,
            /Excerpt and private draft removed on release\./,
          );
          assert.doesNotMatch(
            stampText,
            /PINNED_LINE|OMIT_FIRST|OMIT_LAST|expir|[\\/]invoice\.md/i,
          );
          await stamp.getByText("Source receipt").click();
          const receiptText = await stamp.innerText();
          assert.match(receiptText, /File SHA-256 · [0-9a-f]{64}/);
          assert.match(receiptText, /Excerpt SHA-256 · [0-9a-f]{64}/);
          assert.match(receiptText, /Released text SHA-256 · [0-9a-f]{64}/);
          assert.doesNotMatch(
            receiptText,
            /PINNED_LINE|OMIT_FIRST|OMIT_LAST|expir|[\\/]invoice\.md/i,
          );
          assert.doesNotMatch(
            await threadCard.innerText(),
            /PINNED_LINE|OMIT_FIRST|OMIT_LAST/,
          );
          assert(
            await threadCard.evaluate(
              (el) => el.scrollWidth <= el.clientWidth + 1,
            ),
          );
          assert(
            await stamp.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          );
          assert(
            !requests
              .slice(beforeReturn)
              .some((x) => x.includes("privateReview")),
          );
          assert.equal(calls.length, 2);
          await page.goto(base + "office");
          const hq = page.locator(".hqDesk .threadWork");
          await hq.waitFor();
          await hq.getByText("View accepted work").click();
          const hqStamp = hq.locator(".sourceStamp");
          await hqStamp.waitFor();
          assert.match(
            await hqStamp.innerText(),
            /Local file · invoice\.md · Line 2/,
          );
          assert.match(
            await hqStamp.innerText(),
            /One-use recipient: Maya Chen/,
          );
          assert.match(
            await hqStamp.innerText(),
            /Excerpt and private draft removed on release\./,
          );
          assert.doesNotMatch(
            await hq.innerText(),
            /PINNED_LINE|OMIT_FIRST|OMIT_LAST|expir/i,
          );
          assert(
            await hq.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          );
          assert(
            await hqStamp.evaluate(
              (el) => el.scrollWidth <= el.clientWidth + 1,
            ),
          );
          assert(
            !requests
              .slice(beforeReturn)
              .some((x) => x.includes("privateReview")),
          );
          assert.equal(calls.length, 2);
        }
        assert.deepEqual(errors, []);
        await page.close();
        console.log(
          width,
          web
            ? "sample page, selection, recipient, release and purge passed"
            : "file checks, scope, approval, reload, redaction and purge passed",
        );
      } finally {
        server.close();
        lab.db.close();
      }
    }
} finally {
  await browser.close();
}
