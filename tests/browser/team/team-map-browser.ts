import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { serve } from "../../../server/http";
import { Conversations } from "../../../server/conversation/conversations";
import { chart, organize } from "../../../server/team/organization";
import { once } from "node:events";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const count of [4, 20, 50]) {
    const lab = new Lab(":memory:");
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
        throw Error("No AI");
      },
    );
    const runner = new Runner(lab);
    const chat = new Conversations(runner);
    const office = "studio";
    for (let i = chat.people(office).length + 1; i <= count; i++)
      runner.team.apply(office, {
        kind: "ownerHire",
        name: "Person " + i,
        role: "Researcher",
        specialty: "Design",
      });
    const root = chat.people(office).find((p) => p.role === "Manager")!.name;
    const flat = chart(chat, office);
    const last = "Person " + count;
    const parts = flat.map((s, i) => ({
      ...s,
      department: i % 2 ? "Strategy" : "Design",
      lead: count === 20 && i >= 4 ? flat[i % 4].name : root,
    }));
    organize(chat, office, parts, true);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr === "object");
    const base = "http://127.0.0.1:" + addr.port + "/workspace/studio/team";
    try {
      for (const width of [1440, 768, 375]) {
        const p = await browser.newPage({
          viewport: { width, height: 910 },
          reducedMotion: "reduce",
        });
        const errors: string[] = [];
        p.on("pageerror", (e) => errors.push(e.message));
        p.setDefaultTimeout(5000);
        await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
        await p.goto(base.replace("/team", "/office?view=operations"));
        await p.locator(".deptHeading").first().waitFor();
        const filter = p.getByLabel("Filter department");
        const officeRows = p.locator(".viewRow:visible");
        assert.equal(await officeRows.count(), count === 4 ? 4 : 7);
        await p.screenshot({
          path: ".data/workload-" + count + "-" + width + ".png",
        });
        const fitOffice = async () =>
          assert(
            await p
              .locator(".viewContent")
              .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          );
        await fitOffice();
        await filter.selectOption("Strategy");
        const find = p.getByLabel("Find anyone");
        await find.fill("nobody on this team");
        await p.locator(".viewContent").getByText(/No matches. Try another/).waitFor();
        await find.fill(last);
        assert.equal(await officeRows.count(), 1);
        await find.fill("");
        assert.equal(await filter.inputValue(), "Strategy");
        await p.locator(".deptHeading").press("Enter");
        assert.equal(await officeRows.count(), 0);
        await p
          .getByRole("button", { name: "Living Office", exact: true })
          .click();
        await p
          .getByRole("button", { name: "Operations view", exact: true })
          .click();
        assert.equal(await filter.inputValue(), "Strategy");
        assert.equal(await officeRows.count(), 0);
        if(count===4){
          await p.getByRole("button",{name:"Living Office",exact:true}).click();
          await p.getByRole("button",{name:"Departments",exact:true}).click();
          await p.locator(".roomAccess").first().waitFor();
          await p.reload();
          await p.locator(".roomAccess").first().waitFor();
          assert(await p.locator(".cameraSwitch").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
          await p.getByRole("button",{name:"Studio",exact:true}).click();
          await p.locator(".sharedStudio").waitFor();
          await p.getByRole("button",{name:"Operations view",exact:true}).click();
        }
        await find.fill(last);
        await officeRows.locator("button").first().click();
        if(width===1440) await p.getByRole("button",{name:"View profile",exact:true}).click();
        await p.locator(".seeGroup").click();
        await p.locator(".deptHeading:focus").waitFor();
        assert.equal(await filter.inputValue(), "Design");
        assert.equal(await officeRows.count(), count / 2);
        assert.equal(
          await p.locator(".deptHeading:focus").getAttribute("data-department"),
          "Design",
        );
        const company = p.getByLabel("Company", { exact: true });
        await company.selectOption("cloud");
        await p.waitForURL(/cloud\/office/);
        await p
          .getByRole("button", { name: "Operations view", exact: true })
          .click();
        assert.equal(await filter.inputValue(), "");
        await company.selectOption("studio");
        await p.waitForURL(/studio\/office/);
        await p
          .getByRole("button", { name: "Operations view", exact: true })
          .click();
        assert.equal(await filter.inputValue(), "");
        assert.equal(await officeRows.count(), count === 4 ? 4 : 7);
        await fitOffice();
        assert.deepEqual(errors, []);
        await p.goto(base);
        if (count === 4) {
          const settings = p.locator(".teamSettings");
          await settings.getByText("Team seats", { exact: true }).waitFor();
          const styles = await settings.locator(".teamSettingBody > p:first-child").evaluateAll(
            paragraphs => paragraphs.map(el => {
              const css = getComputedStyle(el);
              return [el.getBoundingClientRect().left, css.fontSize, css.lineHeight, css.color];
            }),
          );
          assert.equal(styles.length, 3);
          assert.deepEqual(styles, [styles[0], styles[0], styles[0]]);
          assert(await settings.locator(".panel").evaluateAll(cards => cards.every(card => {
            const body = card.querySelector(".teamSettingBody")!;
            const top = card.querySelector(".top")!;
            const inset = parseFloat(getComputedStyle(body).paddingLeft);
            return inset >= 16 && inset === parseFloat(getComputedStyle(top).paddingLeft)
              && card.scrollWidth <= card.clientWidth + 1;
          })));
          await settings.screenshot({ path: ".data/team-settings-" + width + ".png" });
          await settings.getByRole("button", { name: "Set temporary hiring limits" }).press("Enter");
          await settings.getByLabel("Temporary seats").selectOption("1");
          await settings.getByLabel("Temporary effort").waitFor();
          const form = settings.locator("form");
          assert(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
          await form.getByRole("button", { name: "Cancel" }).press("Enter");
          await settings.getByRole("button", { name: "Set temporary hiring limits" }).waitFor();
          await p.locator(".org").first().scrollIntoViewIfNeeded();
        }
        const org = p.locator(".org").first();
        const button = (name: string) =>
          org.getByRole("button", { name, exact: true });
        const input = org.getByLabel("Find a teammate", { exact: true });
        const rows = org.locator(".rosterRows [role=listitem]");
        const map = org.locator(".orgStage");
        const noOverflow = async () =>
          assert(
            await p.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth + 1,
            ),
            "overflow " + count + " " + width,
          );
        const fit = async () => {
          await button("Fit team").press("Enter");
          await map.waitFor();
          await p.waitForFunction(
            (n) =>
              document.querySelectorAll(
                ".orgStage .orgCard,.teamMap circle,.flatMap button",
              ).length === n,
            count,
          );
          await p.waitForFunction(() => {
            const el = document.querySelector(".orgStage")!;
            return (
              el.clientWidth > 0 &&
              el.scrollWidth <= el.clientWidth + 1 &&
              el.scrollHeight <= el.clientHeight + 1
            );
          });
          await noOverflow();
        };
        try {
          await button("Canvas").waitFor();
          await button("Canvas").press("Enter");
          if(count>=20){
            await button("Departments").press("Enter");
            const members=org.locator(".unitColumn .unitPerson");
            assert.equal(await members.count(),4);
            await button("Show all in Design").press("Enter");
            assert.equal(await members.count(),2+parts.filter(x=>x.department==="Design").length);
            await noOverflow();
            await button("Show fewer in Design").press("Enter");
            assert.equal(await members.count(),4);
            await button("Canvas").press("Enter");
          }
          await org
            .getByRole("button", { name: "Collapse " + root, exact: false })
            .press("Enter");
          assert.equal(await map.locator(".orgCard").count(), 1);
          await fit();
          await org.scrollIntoViewIfNeeded();
          await p.screenshot({
            path: ".data/map-" + count + "-" + width + ".png",
          });
          await button("Canvas").click();
          assert.equal(await map.locator(".orgCard").count(), 1);
          await p.keyboard.press("/");
          assert(await input.evaluate((el) => el === document.activeElement));
          await input.fill("nonexistent");
          await button("Clear search").press("Enter");
          assert.equal(await rows.count(), count);
          await input.fill("strategy");
          assert.equal(
            await rows.count(),
            parts.filter((s) => s.department === "Strategy").length,
          );
          await input.fill("visual hierarchy");
          await button("Locate " + last + " on canvas").waitFor();
          await noOverflow();
          if (count === 50) {
            await input.fill("Person 5");
            await input.press("Enter");
            await org.locator('.orgCard[data-name="Person 5"]:focus').waitFor();
          }
          await input.fill(last);
          await input.press("Enter");
          const selected = org.locator(".orgCard:focus");
          await selected.waitFor();
          assert.equal(await selected.getAttribute("data-name"), last);
          assert(
            await selected.evaluate((el) => {
              const a = el.getBoundingClientRect(),
                b = el.closest(".orgStage")!.getBoundingClientRect();
              return (
                a.left >= b.left &&
                a.right <= b.right &&
                a.top >= b.top &&
                a.bottom <= b.bottom &&
                a.width >= 200
              );
            }),
          );
          await selected.press("Enter");
          await button("Close profile").waitFor();
          await p.keyboard.press("Escape");
          await selected.waitFor();
          await button("List").press("Enter");
          await button("Open profile for " + last).press("Enter");
          await org.locator("input[name=dept]").fill("Studio quality");
          await button("Preview changes").click();
          await org.getByText("Pending approval", { exact: true }).waitFor();
          await input.fill("studio quality");
          assert.equal(await rows.count(), 1);
          await noOverflow();
          await org
            .locator(".rosterTools")
            .evaluate((el) => el.scrollIntoView({ block: "start" }));
          await p.screenshot({
            path: ".data/list-" + count + "-" + width + ".png",
          });
          await button("Locate " + last + " on canvas").press("Enter");
          await selected.waitFor();
          await fit();
          await button("Discard changes").click();
          assert.deepEqual(chart(chat, office), parts);
          await input.fill(last);
          await p.getByLabel("Company", { exact: true }).selectOption("cloud");
          await input.waitFor();
          await p.waitForFunction(
            () =>
              document.querySelector<HTMLInputElement>(".rosterTools input")
                ?.value === "",
          );
          assert(!(await org.getByText(last, { exact: true }).count()));
          assert.deepEqual(errors, []);
          console.log(
            count,
            width,
            "fit, search, locate, pending edit, focus, isolation passed",
          );
        } catch (e) {
          console.error(count, width, errors);
          await p.screenshot({ path: ".data/map-error.png" });
          throw e;
        } finally {
          await p.close();
        }
      }
      if (count === 50) {
        organize(
          chat,
          office,
          flat.map((s, i) => ({ ...s, lead: i ? flat[i - 1].name : root })),
          true,
        );
        const p = await browser.newPage({
          viewport: { width: 375, height: 900 },
        });
        await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
        await p.goto(base);
        await p.getByRole("button", { name: "Fit team", exact: true }).click();
        await p.locator(".teamMap").waitFor();
        assert.equal(await p.locator(".teamMap circle").count(), 50);
        await p.getByLabel("Find a teammate").fill(last);
        await p.keyboard.press("Enter");
        await p.locator(".orgCard:focus").waitFor();
        assert(
          await p.locator(".orgStage").evaluate((el) => {
            const card = el.querySelector<HTMLElement>(".orgCard:focus")!;
            const bounds = el.getBoundingClientRect();
            const box = card.getBoundingClientRect();
            return card.dataset.name === "Person 50" &&
              el.scrollHeight - el.scrollTop <= el.clientHeight + 1 &&
              box.top >= Math.max(0,bounds.top) && box.bottom <= Math.min(innerHeight,bounds.bottom);
          }),
        );
        organize(
          chat,
          office,
          flat.map((s, i) => ({
            ...s,
            lead: i < 6 ? root : i < 30 ? flat[0].name : flat[i % 6].name,
          })),
          true,
        );
        for (const width of [375, 768, 1440]) {
          await p.setViewportSize({ width, height: 920 });
          await p.reload();
          await p
            .getByRole("button", { name: "Fit team", exact: true })
            .click();
          const map = p.locator(".teamMap");
          await map.waitFor();
          assert.equal(await map.locator("circle").count(), 50);
          assert(
            await p
              .locator(".orgStage")
              .evaluate(
                (el) =>
                  el.scrollWidth <= el.clientWidth + 1 &&
                  el.scrollHeight <= el.clientHeight + 1,
              ),
          );
          await p.getByLabel("Person on reporting map").selectOption(last);
          await p
            .getByRole("button", { name: "Locate", exact: true })
            .press("Enter");
          await p.locator('.orgCard[data-name="Person 50"]:focus').waitFor();
          await p.setViewportSize({ width: width - 32, height: 900 });
          await p.waitForFunction(() => {
            const box = document.activeElement!.getBoundingClientRect();
            return box.left >= 0 && box.right <= innerWidth;
          });
        }
        console.log(
          "Deep and uneven 50-person maps, keyboard selection and resize passed",
        );
        await p.close();
      }
      assert.equal(calls, 0);
    } finally {
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
