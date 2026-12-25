import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { once } from "node:events";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { target, respond } from "../../fixtures/lmFixture.ts";
const browser = await chromium.launch({ channel: "chrome" });
import { ollama, serveOllama } from "../../fixtures/ollamaFixture.ts";
delete process.env.COMPANYOS_LM_STUDIO;
delete process.env.COMPANYOS_OLLAMA;
try {
  for (const local of [false, true]) {
    const label = local ? "Ollama" : "LM Studio";
    const route = local ? "ollama" : "lm-studio";
    const key = local ? "COMPANYOS_OLLAMA" : "COMPANYOS_LM_STUDIO";
    process.env[key] = JSON.stringify({ studio: local ? ollama : target });
    for (const mode of local
      ? ["plan-limit", "plan", "note", "project", "recover", "advance", "withdraw", "missing"]
      : ["note"])
      for (const width of [1440, 375]) {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const track = mode === "project";
        const lab = new Lab(":memory:");
        let calls = 0,
          primary = 0;
        const server = serve(
          lab,
          "owner",
          "dist",
          undefined,
          undefined,
          undefined,
          async () => {
            primary++;
            if(mode.startsWith("plan") && primary===1) return {
              status:"ok",tokens:10,text:JSON.stringify({action:"assign",employee:"Maya Chen",
                task:"Draft a delivery enquiry",criteria:"Ask for shipping dates",reason:"Internal staffing reason"}),
            };
            if (mode === "withdraw") await gate;
            return { status: "quota", tokens: 0 };
          },
          undefined,
          false,
          async (body, s) => {
            if (!body && primary && mode === "missing")
              throw Error("model disconnected");
            if (body) calls++;
            return local ? serveOllama(body, s) : respond(body, s);
          },
        );
        if(mode==="plan") lab.db.prepare("INSERT OR REPLACE INTO limit_controls VALUES(?,0,1)").run("studio");
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const addr = server.address();
        assert(addr && typeof addr === "object");
        const origin = "http://127.0.0.1:" + addr.port;
        const page = await browser.newPage({
          viewport: { width, height: 960 },
        });
        try {
          page.setDefaultTimeout(6000);
          const path = origin + "/api/studio/" + route;
          const headers = { origin, "content-type": "application/json" };
          const opt = { method: "POST", headers, body: '{"kind":"check"}' };
          assert.equal((await fetch(path, opt)).status, 401);
          assert.equal(
            (
              await fetch(path, {
                ...opt,
                headers: {
                  ...headers,
                  origin: "https://example.invalid",
                  authorization: "Bearer owner",
                },
              })
            ).status,
            403,
          );
          await page.addInitScript(() =>
            sessionStorage.setItem("owner", "owner"),
          );
          if (mode.startsWith("plan")) {
            await page.goto(origin+"/workspace/studio/work");
            await page.getByLabel("Project goal").fill("Arrange our next shipment");
            await page.getByLabel("Review the plan first").check();
            await page.getByRole("button",{name:"Request plan only"}).press("Enter");
            const plan=page.getByRole("region",{name:"Manager proposal"});
            const opt=plan.getByLabel("Use Ollama if Codex reaches its limit");
            await opt.waitFor();
            assert.equal(await opt.isChecked(),false);
            if(mode==="plan-limit"){
              assert(await opt.isDisabled());
              await plan.getByText(/Backup needs three available attempts/).waitFor();
              assert.equal(primary,1);
              assert.equal(calls,0);
              console.log(label,width,"limited office avoids wasted trial");
              continue;
            }
            await opt.check();
            const panel=plan.locator(".planBackup");
            await panel.screenshot({path:".data/backup-plan-"+width+".png"});
            assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
            const confirmations:string[]=[];
            page.on("dialog",d=>{confirmations.push(d.message());void d.accept();});
            await plan.getByRole("button",{name:"Check backup and approve"}).press("Enter");
            await page.getByText(/Backup draft saved/).first().waitFor({timeout:12000}).catch(async e=>{
              console.error({primary,calls,confirmations},(await page.locator("main").innerText()).slice(-1350));
              throw e;
            });
            assert.equal(confirmations.length,2);
            assert.match(confirmations[1],/Draft a delivery enquiry\nCriteria: Ask for shipping dates/);
            assert.doesNotMatch(confirmations[1],/Internal staffing reason|Arrange our next shipment/);
            await page.reload();
            await page.getByText(/Backup draft saved/).first().waitFor();
            assert.equal(primary,2);
            assert.equal(calls,2);
            console.log(label,width,"manager plan backup and review hold passed");
            continue;
          }
          if (["advance", "withdraw", "missing"].includes(mode)) {
            await page.goto(origin + "/workspace/studio/work");
            await page
              .getByLabel("Project goal")
              .fill("Write a delivery enquiry");
            await page.getByLabel("Who starts?").selectOption(target.employee);
            const optIn = page.getByRole("checkbox", {
              name: /Use Ollama if Codex/,
            });
            assert.equal(await optIn.isChecked(), false);
            await optIn.press("Space");
            await page
              .locator(".briefActions")
              .screenshot({ path: ".data/preapproved-" + width + ".png" });
            const start = page.getByRole("button", {
              name: "Start project",
              exact: true,
            });
            const cancel = page.waitForEvent("dialog").then((d) => d.dismiss());
            await Promise.all([cancel, start.press("Enter")]);
            await page
              .getByRole("button", { name: "Start project", exact: true })
              .waitFor();
            assert.equal(calls, 0);
            const dialogs: string[] = [];
            page.on("dialog", (d) => {
              dialogs.push(d.message());
              void d.accept();
            });
            await start.press("Enter");
            if (mode === "withdraw" || mode === "missing") {
              if (mode === "withdraw") {
                await page
                  .getByRole("button", { name: "Withdraw backup only" })
                  .press("Enter");
                await page
                  .getByText(/You withdrew backup approval/)
                  .first()
                  .waitFor();
                release();
              }
              const message =
                mode === "withdraw"
                  ? /Codex reached its limit. You withdrew backup approval/
                  : /approved local model was unavailable/;
              await page.getByText(message).first().waitFor({ timeout: 12000 });
              await page.reload();
              await page.getByText(message).first().waitFor();
              await page
                .getByRole("button", {
                  name: "Check Ollama backup for this draft",
                })
                .waitFor();
              assert.equal(
                await page
                  .getByRole("button", { name: "Withdraw backup only" })
                  .count(),
                0,
              );
              assert.equal(primary, 1);
              assert.equal(calls, 1);
              console.log(
                label,
                width,
                mode,
                "clear stop reason after reload, no local disclosure",
              );
              continue;
            }
            await page
              .getByText(/Backup draft saved/)
              .first()
              .waitFor({ timeout: 12000 });
            assert.equal(dialogs.length, 2);
            assert.ok(dialogs[1].includes("Write a delivery enquiry"));
            await page.reload();
            await page
              .getByText(/Backup draft saved/)
              .first()
              .waitFor();
            assert.equal(primary, 1);
            assert.equal(calls, 2);
            console.log(
              label,
              width,
              "advance approval, automatic transfer, review pause passed",
            );
            continue;
          }
          if (mode === "recover") {
            const id = crypto.randomUUID();
            const start = await fetch(origin + "/api/studio/desk", {
              method: "POST",
              headers: { ...headers, authorization: "Bearer owner" },
              body: JSON.stringify({
                kind: "start",
                id,
                employee: target.employee,
                goal: "Prepare a shipment enquiry",
                due: "",
                limit: 3,
                recall: false,
              }),
            });
            if (!start.ok) throw Error(await start.text());
            for (let n = 0; n < 80 && !primary; n++)
              await new Promise((resolve) => setTimeout(resolve, 25));
            assert.equal(primary, 1);
            await page.goto(origin + "/workspace/studio/work?project=" + id);
            await page
              .getByRole("button", {
                name: "Check Ollama backup for this draft",
              })
              .press("Enter");
          } else await page.goto(origin + "/workspace/studio/runner");
          const box = page.locator(".localModel");
          if (mode !== "recover") await box.locator("summary").press("Enter");
          assert((await box.innerText()).includes(label));
          assert((await box.innerText()).includes(local ? "11434" : "1234"));
          assert.equal(
            (
              await fetch(
                origin + "/api/studio/" + (local ? "lm-studio" : "ollama"),
                {
                  ...opt,
                  headers: { ...headers, authorization: "Bearer owner" },
                },
              )
            ).status,
            409,
          );
          const btn = (name: RegExp) => box.getByRole("button", { name });
          await btn(/Check loaded model/).click();
          await box.getByText(/Loaded model detected/).waitFor();
          assert.equal(calls, 0);
          page.once("dialog", (d) => d.dismiss());
          await btn(/Test with fictional/).click();
          assert.equal(calls, 0);
          page.once("dialog", (d) => d.accept());
          await btn(/Test with fictional/).press("Enter");
          await box.getByText(/Compatibility passed/).waitFor();
          assert.equal(calls, 1);
          if (mode === "recover") {
            const action = btn(/Review local backup/);
            page.once("dialog", (d) => d.dismiss());
            await action.press("Enter");
            assert.equal(calls, 1);
            page.once("dialog", (d) => d.accept());
            await action.press("Enter");
            await btn(/Open draft in Work/).press("Enter");
            await page
              .getByText(/Backup draft saved/)
              .first()
              .waitFor();
            await page.reload();
            await page
              .getByText(/Backup draft saved/)
              .first()
              .waitFor();
            assert.equal(calls, 2);
            assert.equal(primary, 1);
            console.log(label, width, "existing quota project restored");
            continue;
          }
          const field = box.getByLabel("Non-sensitive brief");
          await field.fill("Prepare a note for a fictional shipment.");
          const choice = box.getByRole("checkbox", { name: /Try Codex first/ });
          assert(!(await choice.isChecked()));
          if (local) {
            await choice.press("Space");
            const project = box.getByRole("checkbox", {
              name: "Save as a project in Work",
            });
            assert(!(await project.isChecked()));
            if (track) await project.press("Space");
            page.once("dialog", (d) => d.dismiss());
            await btn(/Review both destinations/).click();
            assert.equal(primary, 0);
          }
          await box.screenshot({
            path:
              ".data/" + route + (track ? "-project-" : "-") + width + ".png",
          });
          page.once("dialog", (d) => d.accept());
          await btn(
            local ? /Review both destinations/ : /Review and send/,
          ).click();
          if (local)
            await box
              .getByText(/Delivered by Ollama after Codex quota/)
              .waitFor();
          assert.equal(primary, local ? 1 : 0);
          await box.getByText(/Draft ready/).waitFor();
          assert.equal(calls, 2);
          assert.ok(
            await box.evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
          );
          if (track) {
            await box
              .getByRole("button", { name: "Open draft in Work" })
              .press("Enter");
            await page
              .getByText(/No review has started/)
              .first()
              .waitFor({ timeout: 5000 });
            await page.reload();
            await page
              .getByText(/No review has started/)
              .first()
              .waitFor({ timeout: 5000 });
            assert.equal(primary, 1);
            assert.equal(calls, 2);
            console.log(label, width, "paused project preserved");
            continue;
          }
          await page.reload();
          const item = page
            .locator("article")
            .filter({ hasText: "Prepare a note for a fictional shipment." })
            .filter({ hasText: "Awaiting review" })
            .last();
          if (local) {
            await item
              .getByText(
                /Ollama drafted this note after Codex reached its limit/,
              )
              .waitFor();
            await item.getByText(/codex · quota/).waitFor();
            await item.getByText(/ollama · ok/).waitFor();
          }
          await item.getByRole("button", { name: "Accept result" }).click();
          await page
            .locator(".receipt")
            .filter({ hasText: label })
            .getByText("Accepted", { exact: true })
            .waitFor();
          assert.equal(calls, 2);
          console.log(
            label,
            width,
            "owner checks, keyboard, trial, draft, reload and review passed",
          );
        } finally {
          release();
          await page.close();
          server.close();
          lab.db.close();
        }
      }
    delete process.env[key];
  }
} finally {
  await browser.close();
}
