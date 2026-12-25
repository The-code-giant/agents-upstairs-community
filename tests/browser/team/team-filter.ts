import { chromium, type Request } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { serve } from "../../../server/http";
import { Conversations } from "../../../server/conversation/conversations";
import { chart, organize } from "../../../server/team/organization";
import { once } from "node:events";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const count of [7]) {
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

    const parts = flat.map((s, i) => ({
      ...s,
      department: ["Research", "Engineering", "Design"][i % 3],
      lead: i >= 3 ? flat[(i + 1) % 3].name : root,
    }));
    organize(chat, office, parts, true);
    const otherOffice = "cloud";
    for (let i = chat.people(otherOffice).length + 1; i <= 4; i++)
      runner.team.apply(otherOffice, {
        kind: "ownerHire",
        name: "Cloud " + i,
        role: "Researcher",
        specialty: "Design",
      });
    const cloudRoot = chat
      .people(otherOffice)
      .find((p) => p.role === "Manager")!.name;
    organize(
      chat,
      otherOffice,
      chart(chat, otherOffice).map((s, i) => ({
        ...s,
        department: ["Research", "Engineering", "Design"][i % 3],
        lead: cloudRoot,
      })),
      true,
    );
    lab.db
      .prepare("INSERT OR IGNORE INTO named_departments VALUES(?,?)")
      .run(otherOffice, "Support");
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
        await p.goto(base);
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
        await button("Canvas").waitFor();
        if (width === 1440) {
          await button("Add department").click();
          await p.getByLabel("Department name").fill("Support");
          await p.getByLabel("Department name").press("Enter");
        }
        await org.locator(".departmentList").getByText("Support · 0").waitFor();
        assert.equal(await button("Departments").getAttribute("aria-pressed"),"true");
        await button("Hire in Support").press("Enter");
        const draft = p.locator(".teamHire");
        assert.equal(await draft.getByLabel("Department",{exact:true}).last().inputValue(),"Support");
        assert.equal(await draft.getByLabel("Reports to",{exact:true}).last().inputValue(),root);
        await draft.getByLabel("Employee",{exact:true}).last().fill("Morgan");
        const review = draft.getByRole("button",{name:"Review hire",exact:true});
        assert(await review.isEnabled());
        assert(await review.evaluate(el=>{
          const rect=el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
        }),"Review must be visible above navigation at "+width);
        await noOverflow();
        await p.screenshot({path:".data/hire-in-unit-"+width+".png"});
        await draft.getByRole("button",{name:"Discard",exact:true}).press("Enter");
        assert.equal(calls,0);
        await button("Departments").press("Enter");
        const board = org.locator(".unitBoard");
        await board.getByText("No members yet").waitFor();
        const example = parts[3];
        assert.notEqual(example.department, parts.find(s=>s.name===example.lead)?.department);
        const tile = board.getByRole("button",{name:"Inspect "+example.name+" · Reports to "+example.lead,exact:true});
        await tile.waitFor();
        await board.getByRole("button",{name:"Research · 2"}).press("Enter");
        assert.equal(await tile.count(),0);
        await board.getByRole("button",{name:"Research · 2"}).press("Enter");
        await noOverflow();
        await p.screenshot({path:".data/department-view-"+width+".png"});
        await tile.press("Enter");
        await org.locator(".orgInspector[open]").waitFor();
        await p.keyboard.press("Escape");
        await org.locator(".orgInspector[open]").waitFor({state:"hidden"});
        if (width === 1440 || width === 375) {
          const columnOrder = () =>
            board
              .locator(".unitColumn")
              .evaluateAll((els) =>
                els.map((el) => el.getAttribute("data-department") ?? ""),
              );
          const activeMove = () =>
            p.evaluate(() => {
              const el = document.activeElement;
              return el instanceof HTMLButtonElement
                ? {
                    label: el.getAttribute("aria-label"),
                    disabled: el.disabled,
                  }
                : null;
            });
          assert.equal(await board.locator("button button").count(), 0);
          assert.deepEqual(await columnOrder(), [
            "Design",
            "Engineering",
            "Research",
            "Support",
          ]);
          assert.equal(
            await board
              .getByRole("button", { name: "Move Design earlier", exact: true })
              .isDisabled(),
            true,
          );
          assert.equal(
            await board
              .getByRole("button", { name: "Move Support later", exact: true })
              .isDisabled(),
            true,
          );

          const seatsBefore = JSON.stringify(chart(chat, office));
          const storageBefore = await p.evaluate(() => ({
            local: Object.entries(localStorage),
            session: Object.entries(sessionStorage),
          }));
          const writes: string[] = [];
          const trackWrites = (req: Request) => {
            if (req.method() !== "GET" && req.method() !== "HEAD")
              writes.push(req.method() + " " + req.url());
          };
          p.on("request", trackWrites);
          try {
            const moveSupportEarlier = board.getByRole("button", {
              name: "Move Support earlier",
              exact: true,
            });
            await moveSupportEarlier.focus();
            await p.keyboard.press("Enter");
            assert.deepEqual(await columnOrder(), [
              "Design",
              "Engineering",
              "Support",
              "Research",
            ]);
            assert.equal(
              await org.locator(".rosterNotice").innerText(),
              "Moved Support to position 3 of 4. View only until reload. Reporting lines unchanged.",
            );
            assert.deepEqual(await activeMove(), {
              label: "Move Support earlier",
              disabled: false,
            });

            await p.keyboard.press("Enter");
            assert.deepEqual(await columnOrder(), [
              "Design",
              "Support",
              "Engineering",
              "Research",
            ]);
            assert.equal(
              await org.locator(".rosterNotice").innerText(),
              "Moved Support to position 2 of 4. View only until reload. Reporting lines unchanged.",
            );
            assert.deepEqual(await activeMove(), {
              label: "Move Support earlier",
              disabled: false,
            });

            await p.keyboard.press("Enter");
            assert.deepEqual(await columnOrder(), [
              "Support",
              "Design",
              "Engineering",
              "Research",
            ]);
            assert.equal(
              await org.locator(".rosterNotice").innerText(),
              "Moved Support to position 1 of 4. View only until reload. Reporting lines unchanged.",
            );
            assert.equal(await moveSupportEarlier.isDisabled(), true);
            assert.deepEqual(await activeMove(), {
              label: "Move Support later",
              disabled: false,
            });

            await p.keyboard.press("Escape");
            assert.deepEqual(await columnOrder(), [
              "Support",
              "Design",
              "Engineering",
              "Research",
            ]);
            await noOverflow();
            await p.screenshot({
              path: ".data/department-reorder-" + width + ".png",
            });

            const moveDesignLater = board.getByRole("button", {
              name: "Move Design later",
              exact: true,
            });
            await moveDesignLater.click();
            assert.deepEqual(await columnOrder(), [
              "Support",
              "Engineering",
              "Design",
              "Research",
            ]);
            assert.equal(
              await org.locator(".rosterNotice").innerText(),
              "Moved Design to position 3 of 4. View only until reload. Reporting lines unchanged.",
            );

            await moveDesignLater.click();
            assert.deepEqual(await columnOrder(), [
              "Support",
              "Engineering",
              "Research",
              "Design",
            ]);
            assert.equal(
              await org.locator(".rosterNotice").innerText(),
              "Moved Design to position 4 of 4. View only until reload. Reporting lines unchanged.",
            );
            assert.equal(await moveDesignLater.isDisabled(), true);
            assert.deepEqual(await activeMove(), {
              label: "Move Design earlier",
              disabled: false,
            });

            await board
              .locator('.unitColumn[data-department="Research"]')
              .getByRole("button", {
                name: "Inspect " + example.name + " · Reports to " + example.lead,
                exact: true,
              })
              .waitFor();
            await board
              .locator('.unitColumn[data-department="Support"]')
              .getByRole("button", { name: "Hire in Support", exact: true })
              .waitFor();
            assert.equal(await org.locator(".orgReview").count(), 0);
            assert.equal(JSON.stringify(chart(chat, office)), seatsBefore);
            assert.deepEqual(writes, []);

            const storageAfter = await p.evaluate(() => ({
              local: Object.entries(localStorage),
              session: Object.entries(sessionStorage),
            }));
            assert.deepEqual(storageAfter, storageBefore);
            const serializedStorage = JSON.stringify(storageAfter);
            for (const name of [
              "Design",
              "Engineering",
              "Research",
              "Support",
              example.name,
            ]) {
              assert.equal(serializedStorage.includes(name), false);
            }

            await org.locator(".filterTeam").press("Enter");
            await p.getByRole("dialog", { name: "Filter team" }).waitFor();
            await p.keyboard.press("Escape");
            await p
              .getByRole("dialog", { name: "Filter team" })
              .waitFor({ state: "hidden" });
            assert.deepEqual(await columnOrder(), [
              "Support",
              "Engineering",
              "Research",
              "Design",
            ]);

            await org.locator(".filterTeam").press("Enter");
            const filterDialog = p.getByRole("dialog", { name: "Filter team" });
            await filterDialog
              .getByRole("button", { name: "Clear", exact: true })
              .press("Enter");
            await filterDialog
              .getByRole("checkbox", { name: /Engineering/ })
              .press("Space");
            await filterDialog
              .getByRole("checkbox", { name: /Design/ })
              .press("Space");
            await filterDialog
              .getByRole("button", { name: "Apply filters" })
              .press("Enter");
            await filterDialog.waitFor({ state: "hidden" });
            await org.locator(".filterScope").waitFor();
            assert.deepEqual(await columnOrder(), ["Engineering", "Design"]);
            assert.equal(await board.locator(".unitMove").count(), 0);
            await button("Show everyone").click();
            await org.locator(".filterScope").waitFor({ state: "hidden" });
            assert.deepEqual(await columnOrder(), [
              "Support",
              "Engineering",
              "Research",
              "Design",
            ]);

            await p.getByLabel("Company", { exact: true }).selectOption(otherOffice);
            await p.waitForURL("**/workspace/" + otherOffice + "/team");
            await org.getByText("4 people", { exact: true }).waitFor();
            await board.getByText("Noah Reed", { exact: true }).waitFor();
            await org.locator(".departmentList").getByText("Support · 0").waitFor();
            assert.deepEqual(await columnOrder(), [
              "Design",
              "Engineering",
              "Research",
              "Support",
            ]);
            assert.equal(
              await org.locator(".rosterNotice").innerText(),
              "Department membership · Each card shows the reporting line.",
            );
            assert.deepEqual(writes, []);

            await p.getByLabel("Company", { exact: true }).selectOption(office);
            await p.waitForURL("**/workspace/" + office + "/team");
            await org.getByText("7 people", { exact: true }).waitFor();
            await org.locator(".departmentList").getByText("Support · 0").waitFor();
            assert.deepEqual(await columnOrder(), [
              "Design",
              "Engineering",
              "Research",
              "Support",
            ]);

            await p.reload();
            await button("Canvas").waitFor();
            await org.locator(".departmentList").getByText("Support · 0").waitFor();
            await board.getByText("No members yet").waitFor();
            assert.deepEqual(await columnOrder(), [
              "Design",
              "Engineering",
              "Research",
              "Support",
            ]);
            assert.deepEqual(writes, []);
            await noOverflow();
          } finally {
            p.off("request", trackWrites);
          }
        }
        const dialog = p.getByRole("dialog", { name: "Filter team" });
        const choose = async (...groups: string[]) => {
          await org.locator(".filterTeam").press("Enter");
          await dialog
            .getByRole("button", { name: "Clear", exact: true })
            .press("Enter");
          for (const name of groups)
            await dialog
              .getByRole("checkbox", { name: new RegExp(name) })
              .press("Space");
          await dialog
            .getByRole("button", { name: "Apply filters" })
            .press("Enter");
        };
        await choose("Support");
        await button("Fit team").press("Enter");
        await org.getByText(/No members yet/).waitFor();
        assert.equal(await map.locator(".orgCard").count(), 1);
        await choose("Engineering", "Design");
        await button("Canvas").click();
        await map.getByText("Supervisor · Research").waitFor();
        assert.equal(await map.locator(".orgCard").count(), 6);
        await p.screenshot({ path: ".data/team-filter-" + width + ".png" });
        await noOverflow();
        await button("List").press("Enter");
        assert.equal(await rows.count(), 4);
        await input.fill(flat[5].name);
        assert.equal(await rows.count(), 1);
        await button("Open profile for " + flat[5].name).click();
        await button("Move to").press("Enter");
        await org.locator('select[name="lead"]:focus').waitFor();
        await org
          .getByLabel("Reports to", { exact: true })
          .selectOption(flat[1].name);
        await button("Preview changes").press("Enter");
        await button("Fit team").click();
        await org
          .locator(".orgReview")
          .getByText(/Person 7/)
          .waitFor();
        assert.equal(
          await map.locator(".orgCard,.teamMap circle,.flatMap button").count(),
          5,
        );
        await button("Discard changes").press("Enter");
        assert.equal(
          await map.locator(".orgCard,.teamMap circle,.flatMap button").count(),
          6,
        );
        await button("Show everyone").click();
        assert.equal(
          await map.locator(".orgCard,.teamMap circle,.flatMap button").count(),
          7,
        );
        await noOverflow();
        await button("Add team member").press("Enter");
        await p.getByLabel("Employee",{exact:true}).last().fill("Nora Ellis");
        await p.getByLabel("Department",{exact:true}).last().fill("Support");
        const supervisor=p.getByLabel("Reports to",{exact:true}).last();
        assert.equal(await p.locator(".teamHire .unitMove").count(), 0);
        if(width>=1200){
          await p.locator(".teamHire .unitPerson").filter({has:p.getByText(flat[0].name,{exact:true})}).press("Enter");
        }else await supervisor.selectOption(flat[0].name);
        assert.equal(await supervisor.inputValue(),flat[0].name);
        await p.getByRole("button",{name:"Review hire",exact:true}).press("Enter");
        await p.getByRole("button",{name:"Approve hire",exact:true}).waitFor();
        if(width<1100)await p.getByRole("button",{name:"Compare teams"}).press("Enter");
        const preview=p.locator(".reviewCanvas");
        await preview.getByText("Support · 1",{exact:true}).waitFor();
        assert.equal(await preview.locator(".unitColumn").count(),4);
        assert.equal(await preview.locator(".unitMove").count(), 0);
        assert.equal(await preview.locator(".pendingHire small").innerText(),"Reports to "+flat[0].name);
        assert.equal(chart(chat,office).length,6);
        await noOverflow();
        await p.screenshot({path:".data/team-comparison-"+width+".png"});
        assert.deepEqual(errors, []);
        assert.equal(calls, 0);
        console.log(
          width,
          "empty, two departments, external supervisor, list, fit, preview and discard passed",
        );
        await p.close();
      }
    } finally {
      await server.drain();
      lab.db.close();
    }
  }
  for (const width of [1440, 375]) {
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
    runner.team.apply(office, {
      kind: "ownerHire",
      name: "Dev One",
      role: "Researcher",
      specialty: "Engineering",
    });
    runner.team.apply(office, {
      kind: "ownerHire",
      name: "Solo Lead",
      role: "Researcher",
      specialty: "Operations",
    });
    const root = chat.people(office).find((p) => p.role === "Manager")!.name;
    const seats = chart(chat, office).map((s) => ({
      ...s,
      department:
        s.name === "Solo Lead"
          ? "Ops"
          : s.name === "Dev One"
            ? "Engineering"
            : "Design",
      lead: root,
    }));
    organize(chat, office, seats, true);
    lab.db
      .prepare("INSERT OR IGNORE INTO named_departments VALUES(?,?)")
      .run(office, "Ops");
    assert.ok(
      lab.db
        .prepare("SELECT id FROM department_keys WHERE office=? AND name=?")
        .get(office, "Ops"),
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr === "object");
    const base = "http://127.0.0.1:" + addr.port + "/workspace/studio/team";
    try {
      const p = await browser.newPage({
        viewport: { width, height: 910 },
        reducedMotion: "reduce",
      });
      const errors: string[] = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.setDefaultTimeout(5000);
      await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
      await p.goto(base);
      const org = p.locator(".org").first();
      const board = org.locator(".unitBoard");
      const columnOrder = () =>
        board
          .locator(".unitColumn")
          .evaluateAll((els) =>
            els.map((el) => el.getAttribute("data-department") ?? ""),
          );
      const noOverflow = async () =>
        assert(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
          "overflow last-departure " + width,
        );
      await board.waitFor();
      assert.deepEqual(await columnOrder(), ["Design", "Engineering", "Ops"]);
      const opsCol = board.locator('.unitColumn[data-department="Ops"]');
      await opsCol.getByRole("button", { name: "Move Ops earlier" }).click();
      await opsCol.getByRole("button", { name: "Move Ops later" }).click();
      assert.match(await org.locator(".rosterNotice").innerText(), /Moved Ops/);
      await opsCol
        .getByRole("button", {
          name: "Inspect Solo Lead · Reports to " + root,
          exact: true,
        })
        .press("Enter");
      const inspector = org.locator(".orgInspector[open]");
      await inspector.waitFor();
      await inspector.getByRole("button", { name: "Retire", exact: true }).click();
      await inspector
        .getByRole("button", { name: "Confirm retirement", exact: true })
        .click();
      await inspector.waitFor({ state: "hidden" });
      await org.locator(".departmentList").getByText("Ops · 0").waitFor();
      await opsCol.getByText("No members yet").waitFor();
      assert.doesNotMatch(await org.locator(".rosterNotice").innerText(), /Moved Ops/);
      assert.equal(
        lab.db
          .prepare("SELECT id FROM department_keys WHERE office=? AND name=?")
          .get(office, "Ops"),
        undefined,
      );

      const seatsAfterDeparture = JSON.stringify(chart(chat, office));
      const writes: string[] = [];
      const trackWrites = (req: Request) => {
        if (req.method() !== "GET" && req.method() !== "HEAD")
          writes.push(req.method() + " " + req.url());
      };
      p.on("request", trackWrites);
      try {
        const moveOpsEarlier = board.getByRole("button", {
          name: "Move Ops earlier",
          exact: true,
        });
        await moveOpsEarlier.focus();
        await p.keyboard.press("Enter");
        assert.deepEqual(await columnOrder(), ["Design", "Ops", "Engineering"]);
        assert.equal(
          await org.locator(".rosterNotice").innerText(),
          "Moved Ops to position 2 of 3. View only until reload. Reporting lines unchanged.",
        );
        await p.keyboard.press("Enter");
        assert.deepEqual(await columnOrder(), ["Ops", "Design", "Engineering"]);
        assert.equal(
          await org.locator(".rosterNotice").innerText(),
          "Moved Ops to position 1 of 3. View only until reload. Reporting lines unchanged.",
        );
        assert.equal(await moveOpsEarlier.isDisabled(), true);
        assert.deepEqual(
          await p.evaluate(() => {
            const el = document.activeElement;
            return el instanceof HTMLButtonElement
              ? {
                  label: el.getAttribute("aria-label"),
                  disabled: el.disabled,
                }
              : null;
          }),
          { label: "Move Ops later", disabled: false },
        );
        assert.equal(
          JSON.stringify(chart(chat, office)),
          seatsAfterDeparture,
        );
        await noOverflow();
        await p.screenshot({
          path: ".data/department-last-departure-" + width + ".png",
        });

        await p.reload();
        await board.waitFor();
        await org.locator(".departmentList").getByText("Ops · 0").waitFor();
        await opsCol.getByText("No members yet").waitFor();
        assert.deepEqual(await columnOrder(), ["Design", "Engineering", "Ops"]);
        assert.deepEqual(writes, []);
        await noOverflow();
      } finally {
        p.off("request", trackWrites);
      }
      assert.deepEqual(errors, []);
      assert.equal(calls, 0);
      console.log(width, "named department last departure and reload passed");
      await p.close();
    } finally {
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
