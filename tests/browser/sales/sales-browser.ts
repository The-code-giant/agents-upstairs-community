import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { ContactDirectory } from "../../../plugins/prospects/contactEvidence";
import { prospects } from "../../../plugins/prospects/prospects";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const host = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        calls++;
        return { status: "error" };
      },
    );
    await new Promise<void>((r) => host.listen(0, "127.0.0.1", r));
    const a = host.address();
    assert(a && typeof a !== "string");
    const base = "http://127.0.0.1:" + a.port;
    const p = await browser.newPage({ viewport: { width, height: 990 } });
    const errors: string[] = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (!r.url().startsWith(base + "/")) errors.push(r.url());
    });
    p.setDefaultTimeout(4800);
    await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    const day = p.locator("div.salesDay"),
      record = day.locator(".salesDetail");
    const button = (name: string) =>
      p.getByRole("button", { name, exact: true });
    const check = async () =>
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    const today = new Date().toLocaleDateString("sv-SE");
    const row = () =>
      prospects(
        lab.db,
        "studio",
        { kind: "read" },
        new ContactDirectory(true),
      ).rows.find((x) => x.domain === "pine.invalid")!;
    try {
      await p.goto(base + "/workspace/studio/sales");
      await button("Enable research").press("Enter");
      const brief = p.locator(".productBrief");
      await brief.locator("summary").press("Enter");
      await button("Try sample page").press("Enter");
      await button("Discard draft").click();
      await button("Try sample page").click();
      await brief.getByLabel("Your offer").fill("Independent\nbrand design");
      await brief
        .getByLabel("Your audience")
        .fill("Independent dental clinics");
      await check();
      await brief.screenshot({ path: ".data/brief-" + width + ".png" });
      await button("Confirm sales profile").press("Enter");
      await brief.getByText("Confirmed for Sales").waitFor();
      await p.reload();
      await brief.locator("summary").press("Enter");
      await brief
        .getByText("Independent brand design", { exact: true })
        .waitFor();
      const company = p.getByLabel("Company", { exact: true });
      let release!: () => void, started!: () => void;
      const hold = new Promise<void>((r) => (release = r)),
        caught = new Promise<void>((r) => (started = r));
      await p.route(
        "**/api/studio/positioning",
        async (route) => {
          const res = await route.fetch();
          started();
          await hold;
          await route.fulfill({ response: res }).catch(() => {});
        },
        { times: 1 },
      );
      try {
        await button("Use audience in assessment").click();
        await caught;
        await company.selectOption("cloud");
        await button("Enable research").click();
        await brief.locator("summary").press("Enter");
        await brief.getByText(/Start with one page/).waitFor();
      } finally {
        release();
      }
      await button("Try sample page").click();
      await button("Discard draft").click();
      assert.equal(await p.locator("input[name=profile]").inputValue(), "");
      assert(!(await brief.innerText()).includes("Independent brand design"));
      await company.selectOption("studio");
      await p.waitForURL("**/workspace/studio/sales");
      await brief.locator("summary").press("Enter");
      await button("Use audience in assessment").click();
      assert.equal(
        await p.locator("input[name=profile]:focus").inputValue(),
        "Independent dental clinics",
      );
      p.once("dialog", (d) => d.accept());
      await button("Remove profile").click();
      await brief.getByText(/Start with one page/).waitFor();
      await brief.locator("summary").click();
      await button("Add prospect").click();
      const form = p.locator(".assessBusiness");
      await form.locator("input[name=domain]:focus").waitFor();
      for (const [name, value] of Object.entries({
        domain: "pine.invalid",
        profile: "Independent dental clinics",
        role: "Office manager",
        observed: today,
        source: "https://pine.invalid/news",
        signal: "Second location announced",
      }))
        await form.locator("input[name=" + name + "]").fill(value);
      await form.getByLabel("Contact history").selectOption("clear");
      await form.getByLabel("Verified role").check();
      await form.getByLabel("Matches profile").check();
      await button("Save assessment").click();
      await day.getByText("Review fit · pine.invalid").waitFor();
      await button("Review now").press("Enter");
      await day.locator("h3:focus").waitFor();
      await button("Shortlist for research").click();
      await day.getByLabel("Sales view").selectOption("Shortlist");
      await button("Preview research goal").waitFor();
      const review = record.getByRole("region", { name: "Contact review" });
      await review.getByText(/Possible match only/).waitFor();
      assert.equal(await button("Select Sam Park").count(), 0);
      await button("Select Jamie Lane").press("Enter");
      await button("Cancel").click();
      await button("Select Jamie Lane").click();
      await button("Confirm contact").click();
      await review.getByText("Approved for internal review").waitFor();
      await p.reload();
      await day.getByLabel("Sales view").selectOption("Approved contacts");
      await review.getByText("Approved for internal review").waitFor();
      await check();
      await review.screenshot({ path: ".data/contacts-" + width + ".png" });
      const exp = p.locator(".exportProspects");
      await exp.locator("summary").press("Enter");
      await button("Preview file").click();
      await exp.getByRole("alert").waitFor();
      await exp.getByLabel(/Jamie Lane/).check();
      await button("Preview file").click();
      await exp.locator("pre").waitFor();
      assert(!(await exp.locator("pre").innerText()).includes("jamie@"));
      await button("Change selection").click();
      await exp.locator("button:focus").waitFor();
      await exp.getByLabel("Email", { exact: true }).check();
      await button("Preview file").press("Enter");
      await exp.getByText(/jamie@pine/).waitFor();
      await check();
      await exp.screenshot({ path: ".data/export-" + width + ".png" });
      const [download] = await Promise.all([
        p.waitForEvent("download"),
        button("Download reviewed file").click(),
      ]);
      assert.equal(download.suggestedFilename(), "studio-contacts.csv");
      assert.equal(
        await (
          await import("node:fs/promises")
        ).readFile(await download.path(), "utf8"),
        '"domain","email"\r\n"pine.invalid","jamie@pine.invalid"\r\n',
      );
      await exp.locator("summary").click();
      const play = record.locator(".salesPlaybook");
      const toggle = play.locator(":scope > summary");
      const duty = (name: string) =>
        play.getByRole("region", { name, exact: true });
      async function assign(name: string) {
        const step = duty(name);
        await step.locator("select").selectOption("studio-researcher");
        await step.getByText("Save duty").click();
        await step.getByText(/effort/).waitFor();
      }
      async function exercise(name: string) {
        const step = duty(name);
        await step.getByText("Review inputs").press("Enter");
        await step.getByText("Try offline").click();
        await step.getByText("Keep internally").click();
        await step.getByText(/Kept internally/).waitFor();
      }
      await toggle.press("Enter");
      await duty("Writing")
        .getByText(/In Team/)
        .waitFor();
      lab.db
        .prepare("INSERT INTO employee_skills VALUES(?,?,1,?)")
        .run(
          "studio",
          "studio-researcher",
          JSON.stringify(["Writing", "Sales"]),
        );
      await button("Refresh duties").click();
      await duty("Writing")
        .locator("option")
        .nth(1)
        .waitFor({ state: "attached" });
      await assign("Qualification");
      await assign("Writing");
      await exercise("Qualification");
      await duty("Writing")
        .getByText(/Confirm your offer/)
        .waitFor();
      await brief.locator("summary").press("Enter");
      await button("Try sample page").click();
      await button("Confirm sales profile").click();
      await brief.getByText("Confirmed for Sales").waitFor();
      await button("Refresh duties").click();
      await exercise("Writing");
      await button("Review one message").press("Enter");
      const mail = p.getByRole("dialog", { name: "Message review" });
      await mail.getByText(/care@alder.invalid/).waitFor();
      await mail.getByLabel("Subject").fill("Local review");
      await button("Save for review").click();
      await button("Approve this version locally").waitFor();
      assert(await mail.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await mail.screenshot({ path: ".data/mail-" + width + ".png" });
      await check();
      const cutoff = mail.locator(".mailScope p");
      assert.match(await cutoff.innerText(), /Approval expires/);
      const other = await browser.newContext();
      try {
        const change = async (data: object) => {
          const res = await other.request.post(
            base + "/api/studio/message-review",
            {
              headers: { Authorization: "Bearer fixture", Origin: base },
              data: { domain: "pine.invalid", ...data },
            },
          );
          assert.equal(res.status(), 200);
          return res.json();
        };
        const old = await change({ kind: "view" });
        const clock = new Intl.DateTimeFormat("en-US", {
          timeZone: old.slot.zone,
          dateStyle: "medium",
          timeStyle: "medium",
        });
        assert(
          old.approvalUntil > old.slot.at &&
            old.approvalUntil - old.slot.at <= 900000,
        );
        assert(
          (await mail.locator(".mailSlot strong").innerText()).includes(
            clock.format(old.slot.at),
          ),
        );
        assert(
          (await cutoff.innerText()).includes(clock.format(old.approvalUntil)),
        );
        await mail.locator(".mailScope").scrollIntoViewIfNeeded();
        await mail.screenshot({
          path: ".data/mail-decision-" + width + ".png",
        });
        await change({
          kind: "save",
          source: old.source,
          revision: old.revision,
          subject: "New owner draft",
          body: old.body,
          after: null,
        });
      } finally {
        await other.close();
      }
      await button("Approve this version locally").click();
      await mail.getByText(/Review unavailable or changed/).waitFor();
      assert(await button("Approve this version locally").isDisabled());
      await button("Reload checks").click();
      await mail.getByText("New owner draft").waitFor();
      const preview = await cutoff.innerText();
      await button("Approve this version locally").click();
      await button("Withdraw & edit").waitFor();
      assert.equal(await cutoff.innerText(), preview);
      await button("Withdraw & edit").click();
      await mail.getByLabel("Subject").fill("Revised letter");
      await button("Save for review").click();
      await mail.getByText("Revised letter").waitFor();
      await button("Decline").click();
      await mail.getByText(/First contact · declined/).waitFor();
      await p.keyboard.press("Escape");
      await check();
      await play.screenshot({ path: ".data/playbook-" + width + ".png" });
      lab.db
        .prepare(
          "UPDATE employee_skills SET packs='[\"Sales\"]',revision=2 WHERE office='studio' AND employee='studio-researcher'",
        )
        .run();
      await button("Refresh duties").click();
      const writer = duty("Writing");
      await writer.getByText(/In Team/).waitFor();
      assert.equal(
        await writer.locator("select").inputValue(),
        "studio-researcher",
      );
      assert(await writer.getByText("Save duty").isDisabled());
      assert.equal(await writer.getByText(/Save this change/).count(), 0);
      await writer.locator("select").selectOption("");
      await writer.getByText("Save duty").click();
      await writer.locator("option[disabled]").waitFor({ state: "detached" });
      await toggle.click();
      await button("Remove approval").click();
      await button("Confirm removal").click();
      await button("Select Jamie Lane").waitFor();
      await day.getByLabel("Sales view").selectOption("Shortlist");
      const tools = p.locator(".researchKeys:not(.productBrief)");
      await tools.locator("summary").click();
      async function issue() {
        await tools
          .getByLabel("Shortlisted business")
          .selectOption("pine.invalid");
        await tools
          .getByLabel("Assigned researcher")
          .selectOption({ index: 1 });
        p.once("dialog", (d) => d.accept());
        await button("Create temporary key").click();
        return tools.getByLabel("Temporary research key").inputValue();
      }
      let key = await issue();
      const request = (body: object, path = "sales-agent", origin?: string) =>
        fetch(base + "/api/studio/" + path, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "SalesKey " + key,
            ...(origin ? { Origin: origin } : {}),
          },
          body: JSON.stringify(body),
        });
      assert.equal(
        (await request({ kind: "read" }, "sales-agent", base)).status,
        403,
      );
      assert.equal(
        (await request({ kind: "list" }, "sales-keys", base)).status,
        401,
      );
      assert.equal(
        (
          await request(
            { kind: "suppress", domain: "pine.invalid" },
            "prospects",
            base,
          )
        ).status,
        401,
      );
      assert.equal(
        (await request({ kind: "review", choice: "Accepted" })).status,
        403,
      );
      const evidence = await (await request({ kind: "read" })).json();
      assert.deepEqual(Object.keys(evidence).sort(), [
        "domain",
        "observed",
        "profile",
        "role",
        "signal",
        "source",
      ]);
      const propose = () =>
        request({
          kind: "propose",
          text: "Verify expansion date before proceeding.",
        });
      assert.deepEqual(
        (await Promise.all([propose(), propose()])).map((r) => r.status).sort(),
        [200, 403],
      );
      await button("Refresh suggestions").click();
      await button("Keep as internal note").click();
      await tools.getByText("pine.invalid · Accepted").waitFor();
      await check();
      await tools.screenshot({ path: ".data/keys-" + width + ".png" });
      key = await issue();
      await button("Disable research").click();
      await button("Enable research").click();
      await button("Disable research").waitFor();
      assert.equal((await request({ kind: "read" })).status, 403);
      await day.getByLabel("Sales view").waitFor();
      await day.getByLabel("Sales view").selectOption("All");
      async function note(summary: string, ref: string, extra?: string) {
        const node = record.locator("details").filter({ hasText: summary });
        await node.locator("summary").press("Enter");
        if (summary === "Record a past contact")
          await node.getByLabel("Campaign name").fill("Spring");
        if (extra) await node.getByLabel(/Estimate/).fill(extra);
        await node.getByLabel("Evidence date").fill(today);
        await node.getByLabel("Record ID").fill(ref);
        const pin = row().sale.revision;
        await node.getByRole("button", { name: "Save record" }).press("Enter");
        await node.locator("form").waitFor({ state: "hidden" });
        assert.notEqual(pin, row().sale.revision);
      }
      await button("Select Jamie Lane").click();
      await button("Confirm contact").click();
      await review.getByText("Approved for internal review").waitFor();
      await note("Record a past contact", "crm-1");
      await record.getByText(/Removed from Approved contacts/).waitFor();
      assert.equal(row().contacts.approved, null);
      await note("Record a reply", "msg-1");
      await day.getByText("Classify reply · pine.invalid").waitFor();
      await toggle.press("Enter");
      await assign("Reply review");
      await duty("Reply review")
        .locator("textarea")
        .fill("Requested details about the offer.");
      await exercise("Reply review");
      await duty("Writing")
        .getByText(/History changed/)
        .waitFor();
      await toggle.click();
      await button("Review now").click();
      await record.getByLabel("Reply type").selectOption("Interested");
      await button("Save reply type").click();
      await button("Finish review · keep follow-ups on hold").click();
      await button("Reopen reply review").waitFor();
      await note("Record booked meeting", "cal-3");
      await note("Record qualified opportunity", "opp-1");
      await day.getByText("1 of 1 qualified · 1 unpriced").waitFor();
      await note("Update estimate", "opp-2", "2400");
      await day.getByText("$2,400", { exact: true }).waitFor();
      for (const [i, name] of ["dental", "cedar", "tulip"].entries()) {
        const domain = name + ".invalid";
        prospects(lab.db, "studio", {
          kind: "assess",
          candidate: {
            domain,
            profile: "Independent clinics",
            role: "Owner",
            observed: today,
            source: "https://" + domain + "/news",
            signal: "New website",
            verified: true,
            matches: true,
            history: "clear",
          },
        });
        if (i < 2)
          prospects(lab.db, "studio", {
            kind: "sales",
            domain,
            revision: "",
            event: {
              kind: "contact",
              date: today,
              reference: "contact-" + i,
              campaign: i ? "Spring" : "Winter",
            },
          });
      }
      await p.reload();
      await day.getByText("1 / 3", { exact: true }).waitFor();
      await day.getByLabel("Campaign", { exact: true }).selectOption("Spring");
      await day.getByText("1 / 2", { exact: true }).waitFor();
      await day.getByRole("button", { name: /Qualified/ }).click();
      await record.getByText("pine.invalid", { exact: true }).waitFor();
      await check();
      await day.screenshot({ path: ".data/sales-" + width + ".png" });
      await button("Reopen reply review").click();
      await record.getByLabel("Reply type").selectOption("Opt-out");
      assert.equal(await record.getByText("Update estimate").count(), 0);
      p.once("dialog", (d) => d.accept());
      await button("Save reply type").press("Enter");
      await record.getByText(/Hold · suppressed/).waitFor();
      await check();
      assert.equal(row().history, "suppressed");
      assert.equal(await record.locator("form").count(), 0);
      assert.equal(calls, 0);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "decisions, reply hold, reviewed outcome, campaign denominator, opt-out, reload, offline passed",
      );
    } catch (e) {
      console.error((await p.locator("body").innerText()).slice(-1150));
      throw e;
    } finally {
      await p.close();
      await host.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
