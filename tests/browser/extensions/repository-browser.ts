import { pack, signCatalog } from "../../../server/extensions/publish.ts";
import { generateKeyPairSync } from "node:crypto";
import { RepositorySkills, sampleRepository } from "../../../server/extensions/repository";
import { SkillDirectory } from "../../../server/extensions/directory";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { serve } from "../../../server/http";
import { Lab } from "../../../server/lab";
import { Registry } from "../../../server/extensions/extensions";
import { Staff } from "../../../server/team/staff";

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let submissions = 0;
    const directory = new SkillDirectory(
      () => "synthetic",
      async (url) => {
        submissions++;
        if (submissions === 1)
          return new Response(null, {
            status: 429,
            headers: { "Retry-After": "2" },
          });
        if (!String(url).endsWith("/curated"))
          return new Response(null, { status: 401 });
        return Response.json(
          {
            data: [
              {
                skills: [
                  {
                    sourceType: "github",
                    name: "Test result",
                    slug: "safe-example",
                    source: "demo/repo",
                  },
                ],
              },
            ],
          },
          { headers: { "Cache-Control": "public, max-age=60" } },
        );
      },
    );
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      undefined,
      directory,
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw Error();
      const origin = "http://127.0.0.1:" + address.port;
      const page = await browser.newPage({ viewport: { width, height: 950 } });
      const errors: string[] = [];
      page.setDefaultTimeout(5000);
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("request", (r) => {
        if (!r.url().startsWith(origin + "/")) errors.push(r.url());
      });
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      const staff = new Staff(lab.db),
        registry = new Registry(lab.db, staff);
      const id = staff
        .apply("studio", {
          kind: "ownerHire",
          role: "Researcher",
          name: "Tess",
        })
        .employees.at(-1)!.id;
      const picker = page.locator(".repoPicker");
      const button = (name: string) =>
        picker.getByRole("button", { name, exact: true });
      const choose = async () => {
        await picker.getByText("Import from a repository").press("Enter");
        await button("List skills").click();
        await button("skills/source-check/SKILL.md").click();
      };
      await page.goto(origin + "/workspace/studio/extensions");
      await choose();
      await button("Install checklist for Maya Chen").waitFor();
      await page.getByLabel("Grant access to").selectOption(id);
      assert.equal(await button("Install checklist for Maya Chen").count(), 0);
      let requests = 0;
      page.on("request", (r) => {
        if (r.url().endsWith("/extensions") && r.method() === "POST")
          requests++;
      });
      await page.goto(origin + "/workspace/studio/team");
      await page.getByRole("button", { name: /^Inspect .*Tess / }).click();
      const profile = page.locator(".orgInspector");
      await profile.getByText("Choose additional skills").click();
      await profile.getByLabel("Filter built-in skills").fill("Trace defects");
      assert.equal(
        await profile.locator(".skillChoice input[type=checkbox]").count(),
        1,
      );
      await profile.getByText("Choose additional skills").click();
      await profile.getByText("Find skills for Tess").press("Enter");
      const discovery = profile.locator(".discoverSkills");
      await discovery.getByRole("searchbox").pressSequentially("source");
      assert.equal(await discovery.locator(":scope > button").count(), 1);
      assert.equal(await discovery.getByText("Search skills.sh").count(), 0);
      assert(
        await discovery.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      await discovery.screenshot({ path: ".data/discovery-" + width + ".png" });
      await discovery.getByRole("button", { name: /Check a source/ }).click();
      await picker.getByText("Check a source for Tess").waitFor();
      assert.equal(await page.getByLabel("Grant access to").inputValue(), id);
      assert.equal(requests, 0);
      await button("List skills").click();
      await button("skills/source-check/SKILL.md").click();
      const approve = button("Install checklist for Tess");
      await approve.waitFor();
      await picker.getByText("Offline example", { exact: true }).waitFor();
      await picker.getByText("Read", { exact: true }).waitFor();
      await picker.getByText(/Reference · skills/).waitFor();
      assert(await approve.isDisabled());
      const consent = picker.getByRole("checkbox");
      const trial = async () => {
        await button("Test offline").click();
        await picker.getByText("Checklist text matched the package").waitFor();
      };
      await trial();
      assert(await approve.isDisabled());
      await consent.check();
      await picker
        .locator("textarea")
        .fill("Check the date and quote the source.");
      assert(await approve.isDisabled());
      await consent.check();
      assert(await approve.isDisabled());
      await trial();
      assert.equal(registry.list("studio").installed.length, 0);
      await picker.screenshot({ path: ".data/repository-" + width + ".png" });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await picker
        .locator(".extensionTest")
        .screenshot({ path: ".data/repository-trial-" + width + ".png" });
      await approve.press("Enter");
      await page.getByText("Repository checklist saved for Tess").waitFor();
      const installed = registry.list("studio").installed;
      assert.equal(installed.length, 1);
      assert.equal(installed[0].employee, id);
      assert.equal(installed[0].source?.files.length, 2);
      assert.equal(
        installed[0].spec.skill,
        "Check the date and quote the source.",
      );
      assert.throws(() =>
        registry.check("studio", "source-check", "studio-researcher"),
      );
      await page.reload();
      await page.getByText(/Pinned repository/).click();
      await page.getByText(/View fingerprints/).click();
      await page.getByText(/Folder SHA-256/).waitFor();
      assert.equal(registry.list("cloud").installed.length, 0);
      const checkUpdates = page.getByRole("button", {
        name: "Check for updates",
      });
      await checkUpdates.click();
      await picker.getByText(/already installed/).waitFor();
      const upstream = new RepositorySkills(
        registry,
        true,
        sampleRepository(2),
      );
      const source = installed[0].source!;
      const listed = await upstream.scan("studio", source.repository);
      const revision = await upstream.preview(
        "studio",
        listed.token,
        source.path,
        id,
      );
      upstream.approve("studio", revision.token, id, installed[0].spec.skill);
      const previous = registry.list("studio").installed[0];
      registry.apply("studio", {
        kind: "share",
        id: "source-check",
        employee: "studio-researcher",
        hash: previous.hash,
        confirm: true,
      });
      await page.reload();
      await page.getByText(/Pinned repository/).click();
      await checkUpdates.press("Enter");
      await picker.getByText(/Only supporting files changed/).waitFor();
      await picker
        .getByText(/Updating removes 1 additional assignment/)
        .waitFor();
      await picker.getByText(/Maya Chen will need access again/).waitFor();
      const summaries = picker.locator(
        ".skillSource details:not(.repoHashes) summary",
      );
      assert.match(await summaries.first().innerText(), /Changed · Reference/);
      assert.match(
        await summaries.last().innerText(),
        /Unchanged · Instructions/,
      );
      const update = button("Update checklist for Tess");
      assert(await update.isDisabled());
      const editor = picker.locator("textarea");
      assert.equal(await editor.inputValue(), previous.spec.skill);
      await trial();
      await consent.check();
      assert(await update.isEnabled());
      await button("Use publisher text").click();
      assert.equal(await editor.inputValue(), revision.body);
      assert(await update.isDisabled());
      await consent.check();
      await button("Restore approved text").click();
      assert.equal(await editor.inputValue(), previous.spec.skill);
      assert(await update.isDisabled());
      await consent.check();
      assert(await update.isDisabled());
      await editor.fill("Unfinished local edit");
      page.once("dialog", (d) => d.dismiss());
      await button("Restore approved text").click();
      assert.equal(await editor.inputValue(), "Unfinished local edit");
      page.once("dialog", (d) => d.accept());
      await button("Restore approved text").click();
      await picker.screenshot({ path: ".data/update-" + width + ".png" });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      assert.equal(registry.list("studio").installed[0].shares.length, 1);
      await consent.check();
      await trial();
      await update.click();
      await page.getByText("Repository checklist saved for Tess").waitFor();
      const committed = registry.list("studio").installed[0];
      assert.deepEqual(committed.source, source);
      assert.equal(committed.spec.skill, previous.spec.skill);
      assert.equal(committed.shares.length, 0);
      await page
        .getByRole("button", { name: "Roll back to " + previous.spec.version })
        .click();
      await page.getByText(/Previous version restored/).waitFor();
      assert.deepEqual(
        registry.list("studio").installed[0].source,
        previous.source,
      );
      await page.evaluate(() =>
        sessionStorage.setItem("extension-person-studio", "retired"),
      );
      await page.reload();
      await page.getByLabel("Grant access to").waitFor();
      assert.equal(await page.getByLabel("Grant access to").inputValue(), "");
      assert.equal(await picker.count(), 0);
      const danaId = staff
        .apply("cloud", {
          kind: "ownerHire",
          role: "Researcher",
          name: "Dana",
        })
        .employees.at(-1)!.id;
      await page.goto(origin + "/workspace/cloud/extensions");
      assert.equal(
        await page.getByLabel("Grant access to").inputValue(),
        "cloud-researcher",
      );
      assert.equal(lab.db.prepare("select * from work").all().length, 0);
      const file = page.getByLabel(/Preview a checklist, signed package/);
      const catalog = signCatalog(["source-a", "source-b"].map(id => ({
        id, title:"Review sources", version:"1.0.0", permission:"sample.read" as const,
        tool:"local_checklist" as const, skill:"Report missing evidence."
      })), generateKeyPairSync("ed25519").privateKey);
      const saved = registry.list("cloud").installed;
      await file.setInputFiles({name:"catalog.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(catalog))});
      const shelf = page.getByRole("region",{name:"Private catalog"});
      await shelf.locator("summary").click();
      assert(await shelf.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await shelf.screenshot({path:".data/private-catalog-"+width+".png"});
      await shelf.getByRole("button",{name:"Review source-b"}).click();
      await page.locator("#draft-source-b").waitFor();
      await shelf.getByRole("button",{name:"Close catalog"}).click();
      assert.equal(await page.locator("#draft-source-b").count(),0);
      assert.deepEqual(registry.list("cloud").installed,saved);
      const upload = async (text: string) =>
        file.setInputFiles({
          name: "SKILL.md",
          mimeType: "text/markdown",
          buffer: Buffer.from(text),
        });
      await upload(
        "---\nname: local-proof\ndescription: Check sources\ndescription: Duplicate\n---\nCheck.",
      );
      await page.getByText(/SKILL.md:4.*duplicate/).waitFor();
      assert.equal(await page.locator(".skillRequirements").count(), 0);
      await upload(
        "---\nname: local-proof\ndescription: Check sources for pumpkin prices and verify harvest dates against published reports.\nlicense: MIT\nallowed-tools: Bash Read\nmetadata:\n  author: Test team\n---\nCheck facts.",
      );
      const requirements = page.locator(".skillRequirements");
      await requirements.getByText("Bash Read").waitFor();
      await requirements.getByText("Publisher details").click();
      await requirements.getByText("Test team").waitFor();
      assert(
        await requirements.evaluate(
          (el) => el.scrollWidth <= el.clientWidth + 1,
        ),
      );
      await requirements.screenshot({
        path: ".data/requirements-" + width + ".png",
      });
      assert.equal(registry.list("cloud").installed.length, 0);
      await requirements
        .locator("xpath=ancestor::section[1]")
        .getByRole("button", { name: "Test offline" })
        .click();
      await requirements
        .locator("xpath=ancestor::section[1]")
        .getByRole("button", { name: "Install for Noah Reed", exact: true })
        .click();
      await page.getByText("Extension installed", { exact: true }).waitFor();
      const [approved] = registry.checklists("cloud");
      assert.match(approved.description, /pumpkin prices/);
      assert.equal(approved.title, "local-proof");
      assert.equal(
        registry.check("cloud", approved.id, approved.employee).tool,
        "local_checklist",
      );
      await file.setInputFiles({name:"catalog.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(catalog))});
      const publisher = shelf.getByLabel("Catalog publisher fingerprint");
      const testAll = shelf.getByRole("button",{name:"Test all offline"});
      await publisher.fill("invalid");
      assert(await testAll.isDisabled());
      await publisher.fill(catalog.items[0].publisher);
      await testAll.click();
      await shelf.getByText("All 2 checklists passed").waitFor();
      assert.equal(registry.list("cloud").installed.length,1);
      assert(await shelf.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      assert(await publisher.evaluate(el => el.scrollHeight <= el.clientHeight+1));
      await shelf.locator(".catalogInstall").evaluate(el => el.scrollIntoView({block:"center",behavior:"instant"}));
      await shelf.locator(".catalogInstall").screenshot({path:".data/compound-"+width+".png"});
      await shelf.getByRole("button",{name:"Install all 2 with access off"}).press("Enter");
      await page.getByText(/2 checklists installed with access off for Noah Reed/).waitFor();
      const installedSet = registry.list("cloud").installed.filter(a=>a.spec.id.startsWith("source-"));
      assert.equal(installedSet.length,2);
      assert(installedSet.every(a=>a.suspended && !a.enabled && !a.shares.length));
      assert.equal(registry.list("studio").installed.some(a=>a.spec.id==="source-a"),false);
      assert.equal(lab.db.prepare("select * from work").all().length,0);
      const recoveryKey = generateKeyPairSync("ed25519").privateKey;
      const recoverSpecs = ["recover-a", "recover-b"].map((id) => ({
        id,
        title: "Check recovery " + id,
        version: "1.0.0",
        permission: "sample.read" as const,
        tool: "local_checklist" as const,
        skill: "Verify evidence before acting.",
      }));
      const recoveryCatalog = signCatalog(recoverSpecs, recoveryKey);
      const studioBefore = registry.list("studio").installed;
      let installMode: "abortBeforeSend" | "abortAfterCommit" | "normal" =
        "abortBeforeSend";
      let getMode: "fail" | "normal" = "normal";
      let catalogInstallPosts = 0;
      let totalExtPosts = 0;
      let totalExtGets = 0;
      await page.route("**/api/cloud/extensions", async (route) => {
        const req = route.request();
        if (req.method() === "GET") {
          assert.equal(req.headers()["authorization"], "Bearer fixture");
          totalExtGets++;
          if (getMode === "fail") {
            return route.fulfill({
              status: 503,
              contentType: "text/plain",
              body: "Office temporarily unavailable",
            });
          }
          return route.continue();
        }
        if (req.method() === "POST") {
          totalExtPosts++;
          const payload = req.postDataJSON();
          if (payload?.kind === "installCatalog") {
            catalogInstallPosts++;
            if (installMode === "abortBeforeSend") {
              return route.abort("failed");
            }
            if (installMode === "abortAfterCommit") {
              const response = await route.fetch();
              assert.equal(response.status(), 200);
              return route.abort("failed");
            }
          }
        }
        return route.continue();
      });
      await file.setInputFiles({
        name: "recovery-catalog.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(recoveryCatalog)),
      });
      await publisher.fill(recoveryCatalog.items[0].publisher);
      await testAll.click();
      await shelf.getByText("All 2 checklists passed").waitFor();
      const installAll = shelf.getByRole("button", {
        name: "Install all 2 with access off",
      });
      const checkInstalled = shelf.getByRole("button", {
        name: "Check installed checklists",
      });
      await installAll.click();
      await shelf
        .getByRole("alert")
        .filter({ hasText: /Could not confirm whether installation finished/ })
        .waitFor();
      assert.equal(catalogInstallPosts, 1);
      assert.equal(await installAll.count(), 0);
      assert(await testAll.isDisabled());
      assert(await checkInstalled.isEnabled());
      assert.equal(
        registry
          .list("cloud")
          .installed.some((a) => a.spec.id.startsWith("recover-")),
        false,
      );
      await page.getByLabel("Grant access to").selectOption(danaId);
      await shelf.getByText("Install together for Dana").waitFor();
      assert.equal(await publisher.inputValue(), "");
      assert.equal(
        await shelf
          .getByRole("alert")
          .filter({ hasText: /Could not confirm whether installation finished/ })
          .count(),
        1,
      );
      await publisher.fill(recoveryCatalog.items[0].publisher);
      assert(await testAll.isDisabled());
      await page.getByLabel("Grant access to").selectOption("cloud-researcher");
      await shelf.getByText("Install together for Noah Reed").waitFor();
      await publisher.fill(recoveryCatalog.items[0].publisher);
      assert(await testAll.isDisabled());
      getMode = "fail";
      let postsBefore = totalExtPosts;
      let getsBefore = totalExtGets;
      await checkInstalled.click();
      await shelf
        .getByRole("alert")
        .filter({ hasText: /Office temporarily unavailable/ })
        .waitFor();
      const failedCheckText = await shelf
        .locator(".catalogRecovery [role=alert]")
        .innerText();
      assert.match(failedCheckText, /Checking never installs/);
      assert.doesNotMatch(failedCheckText, /no changes were made/i);
      assert.equal(totalExtGets, getsBefore + 1);
      assert.equal(totalExtPosts, postsBefore);
      assert.equal(await installAll.count(), 0);
      assert(await testAll.isDisabled());
      assert.equal(await shelf.getByText(/Missing · not installed/).count(), 0);
      getMode = "normal";
      postsBefore = totalExtPosts;
      getsBefore = totalExtGets;
      await checkInstalled.click();
      await shelf
        .getByText(/None of these 2 checklists are currently installed/)
        .waitFor();
      assert.equal(totalExtGets, getsBefore + 1);
      assert.equal(totalExtPosts, postsBefore);
      assert.equal(
        await shelf.getByText("recover-a · Missing · not installed").count(),
        1,
      );
      assert.equal(
        await shelf.getByText("recover-b · Missing · not installed").count(),
        1,
      );
      assert.equal(await installAll.count(), 0);
      assert(await testAll.isEnabled());
      await testAll.click();
      await shelf.getByText("All 2 checklists passed").waitFor();
      assert(await installAll.isEnabled());
      assert.equal(
        registry
          .list("cloud")
          .installed.some((a) => a.spec.id.startsWith("recover-")),
        false,
      );
      installMode = "abortAfterCommit";
      await installAll.click();
      await shelf
        .getByRole("alert")
        .filter({ hasText: /Could not confirm whether installation finished/ })
        .waitFor();
      assert.equal(catalogInstallPosts, 2);
      assert.equal(await installAll.count(), 0);
      postsBefore = totalExtPosts;
      getsBefore = totalExtGets;
      await checkInstalled.focus();
      await checkInstalled.press("Enter");
      const recoveryStatus = shelf.locator(".catalogRecovery [role=status]");
      await recoveryStatus.waitFor();
      const statusText = await recoveryStatus.innerText();
      assert.match(
        statusText,
        /Checked current office library for Noah Reed.*All 2 matching packages are currently installed with access off/,
      );
      assert.doesNotMatch(
        statusText,
        /succeeded|completed|your installation/i,
      );
      assert.equal(totalExtGets, getsBefore + 1);
      assert.equal(totalExtPosts, postsBefore);
      assert.equal(catalogInstallPosts, 2);
      assert.equal(await shelf.locator(".catalogInstall").count(), 0);
      assert.equal(await installAll.count(), 0);
      assert.equal(
        await shelf
          .getByText("recover-a · Installed · access off for Noah Reed")
          .count(),
        1,
      );
      assert.equal(
        await shelf
          .getByText("recover-b · Installed · access off for Noah Reed")
          .count(),
        1,
      );
      await page.locator("#item-recover-a").waitFor();
      await page.locator("#item-recover-b").waitFor();
      const recoveredSet = registry
        .list("cloud")
        .installed.filter((a) => a.spec.id.startsWith("recover-"));
      assert.equal(recoveredSet.length, 2);
      assert(
        recoveredSet.every(
          (a) =>
            a.suspended &&
            !a.enabled &&
            !a.shares.length &&
            a.employee === "cloud-researcher",
        ),
      );
      assert.deepEqual(registry.list("studio").installed, studioBefore);
      assert.equal(lab.db.prepare("select * from work").all().length, 0);
      assert(await shelf.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await shelf.evaluate((el) =>
        el.scrollIntoView({ block: "nearest", behavior: "instant" }),
      );
      await shelf.screenshot({
        path: ".data/catalog-recovery-" + width + ".png",
      });
      const recA = recoveredSet.find((a) => a.spec.id === "recover-a")!;
      const recB = recoveredSet.find((a) => a.spec.id === "recover-b")!;
      registry.apply("cloud", { kind: "resume", id: "recover-a", hash: recA.hash });
      const resumedB = registry
        .apply("cloud", { kind: "resume", id: "recover-b", hash: recB.hash })
        .installed.find((a) => a.spec.id === "recover-b")!;
      registry.apply("cloud", {
        kind: "upgrade",
        id: "recover-b",
        hash: resumedB.hash,
        bundle: pack({ ...recoverSpecs[1], version: "1.0.1" }, recoveryKey),
      });
      postsBefore = totalExtPosts;
      getsBefore = totalExtGets;
      await checkInstalled.press("Enter");
      await shelf
        .getByText("recover-a · Installed · access enabled for Noah Reed")
        .waitFor();
      await shelf
        .getByText("recover-b · Changed · different package (1.0.1)")
        .waitFor();
      await shelf.getByText(/Current state: 1 enabled, 1 changed/).waitFor();
      assert.equal(totalExtGets, getsBefore + 1);
      assert.equal(totalExtPosts, postsBefore);
      assert.deepEqual(registry.list("studio").installed, studioBefore);
      getMode = "fail";
      postsBefore = totalExtPosts;
      getsBefore = totalExtGets;
      await checkInstalled.click();
      const recheckAlert = shelf.locator(".catalogRecovery [role=alert]");
      await recheckAlert
        .filter({ hasText: /Office temporarily unavailable/ })
        .waitFor();
      const recheckAlertText = await recheckAlert.innerText();
      assert.match(recheckAlertText, /Current office state is still unconfirmed/);
      assert.match(recheckAlertText, /Checking never installs/);
      assert.doesNotMatch(recheckAlertText, /no changes were made/i);
      assert.equal(await recoveryStatus.count(), 0);
      assert.equal(await shelf.getByText(/Current state:/).count(), 0);
      assert.equal(
        await shelf.getByText(/Checked current office library/).count(),
        0,
      );
      assert.equal(await shelf.getByText(/Installed ·/).count(), 0);
      assert.equal(await shelf.getByText(/Changed ·/).count(), 0);
      assert.equal(await shelf.getByText(/Missing ·/).count(), 0);
      assert.equal(await shelf.locator(".catalogInstall").count(), 0);
      assert.equal(totalExtGets, getsBefore + 1);
      assert.equal(totalExtPosts, postsBefore);
      await page.getByLabel("Grant access to").selectOption(danaId);
      assert.equal(await recheckAlert.count(), 1);
      assert.equal(await recoveryStatus.count(), 0);
      assert.equal(await shelf.getByText(/Installed ·/).count(), 0);
      getMode = "normal";
      postsBefore = totalExtPosts;
      getsBefore = totalExtGets;
      await checkInstalled.click();
      await recoveryStatus.waitFor();
      assert.match(
        await recoveryStatus.innerText(),
        /Checked current office library for Dana.*Current state: 2 changed/,
      );
      assert.equal(
        await shelf
          .getByText("recover-a · Changed · assigned to Noah Reed")
          .count(),
        1,
      );
      assert.equal(
        await shelf
          .getByText(
            "recover-b · Changed · different package (1.0.1), assigned to Noah Reed",
          )
          .count(),
        1,
      );
      assert.equal(totalExtGets, getsBefore + 1);
      assert.equal(totalExtPosts, postsBefore);
      await page.getByLabel("Grant access to").selectOption("cloud-researcher");
      await shelf
        .getByText("recover-a · Installed · access enabled for Noah Reed")
        .waitFor();
      await shelf
        .getByText("recover-b · Changed · different package (1.0.1)")
        .waitFor();
      assert.match(
        await recoveryStatus.innerText(),
        /Checked current office library for Noah Reed.*Current state: 1 enabled, 1 changed/,
      );
      assert.deepEqual(registry.list("studio").installed, studioBefore);
      await page.unroute("**/api/cloud/extensions");
      await shelf.getByRole("button", { name: "Close catalog" }).click();
      // Simulate enabled metadata service without forwarding any requests off-host.

      await page.route("**/api/cloud/desk", async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        await route.fulfill({
          response,
          json: { ...body, discovery: { online: true, sample: false } },
        });
      });
      const replies: number[] = [];
      page.on("response", (r) => {
        const req = r.request();
        if (
          req.url().endsWith("/api/cloud/extensions") &&
          req.method() === "POST" &&
          req.postDataJSON().kind === "discoverSkills"
        ) {
          assert.equal(req.postDataJSON().employee, "cloud-researcher");
          replies.push(r.status());
        }
      });
      await page.goto(origin + "/workspace/cloud/team");
      await page.getByRole("button", { name: /^Inspect .*Noah Reed / }).click();
      await profile.getByText("Find skills for Noah Reed").click();
      await discovery.getByRole("searchbox").pressSequentially("brand");
      assert.equal(submissions, 0);
      await discovery.getByText("Search skills.sh", { exact: true }).click();
      await discovery.getByRole("alert").waitFor();
      await discovery.getByText("Apply brand guidelines").waitFor();
      const browse = discovery.getByText("Browse featured skills");
      await discovery.getByRole("searchbox").fill("brand writing");
      await discovery.getByText(/No automatic retries/).waitFor();
      assert(await browse.isDisabled());
      await discovery
        .locator("button:enabled")
        .filter({ hasText: "Browse featured skills" })
        .waitFor();
      assert.equal(submissions, 1);
      await browse.click();
      await discovery.getByText(/skills.sh · Checked/).waitFor();
      await browse.click();
      await discovery.getByText(/skills.sh · Cached/).waitFor();
      await discovery.getByText("Test result").waitFor();
      assert.equal(submissions, 2);
      await discovery.screenshot({
        path: ".data/discovery-online-" + width + ".png",
      });
      assert(
        await discovery.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      await discovery.getByText("Search skills.sh", { exact: true }).click();
      await discovery.getByText(/Reopen this profile/).waitFor();
      assert.deepEqual(replies, [429, 200, 200, 403]);
      assert.equal(
        await page.evaluate(() => sessionStorage.getItem("owner")),
        "fixture",
      );
      assert(await browse.isDisabled());
      await discovery.getByRole("searchbox").fill("brand");
      await discovery.getByText("Apply brand guidelines").waitFor();
      assert.equal(submissions, 3);
      await discovery.getByText("Local file", { exact: true }).press("Enter");
      await page.locator(".skillfile input:focus").waitFor();
      assert.equal(
        await page.getByLabel("Grant access to").inputValue(),
        "cloud-researcher",
      );
      await page.goto(origin + "/workspace/studio/team");
      await page.getByRole("button", { name: /^Inspect .*Tess / }).click();
      await profile.getByText("Find skills for Tess").click();
      await discovery.getByText("Sample repository").press("Enter");
      await picker.locator("input:focus").waitFor();
      assert.equal(await page.getByLabel("Grant access to").inputValue(), id);
      assert.equal(submissions, 3);
      let longUpdate = false;
      await page.route("**/api/studio/extensions", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const { kind } = route.request().postDataJSON();
        const path = "skills/brand-guidelines/SKILL.md";
        const commit = "c82f95bc9d46711013adb11f692bcd915f559ce0";
        if (kind === "repoScan")
          return route.fulfill({
            json: { paths: [path], commit, token: "fixture" },
          });
        assert.equal(kind, "repoPreview");
        const body = "Long instructions. ".repeat(60);
        await route.fulfill({
          json: {
            title: "Brand guidelines",
            ...(longUpdate
              ? {
                  before: { ...source, path },
                  priorText: "Approved short version",
                  shares: 0,
                  description: "New matching keywords",
                  priorDescription: "Previous keywords",
                }
              : {}),
            body,
            markdown: body,
            source: {
              repository: "anthropics/skills",
              path,
              commit: longUpdate ? "a".repeat(40) : commit,
              digest: "fixture",
              files: longUpdate
                ? [{ path, size: 1200, mode: "100644", hash: "a".repeat(64) }]
                : [],
            },
          },
        });
      });
      await page.goto(origin + "/workspace/studio/extensions");
      await page.getByLabel("Grant access to").selectOption(id);
      await picker.getByText("Import from a repository").press("Enter");
      await button("List skills").click();
      await button("skills/brand-guidelines/SKILL.md").click();
      await picker
        .getByText(/Agents Upstairs supplied an editable starter/)
        .waitFor();
      assert.match(
        await picker.locator("textarea").inputValue(),
        /^List the brand rules/,
      );
      await picker.getByText("Read original SKILL.md").click();
      await picker.getByText(/Long instructions/).waitFor();
      assert(
        await picker
          .getByRole("button", { name: /Install checklist/ })
          .isDisabled(),
      );
      longUpdate = true;
      await button("Back to skills").click();
      await button("skills/brand-guidelines/SKILL.md").click();
      await picker.getByText(/SKILL.md changed/).waitFor();
      await picker
        .getByText(
          "Task matching will use “New matching keywords”. Previous description was “Previous keywords”.",
          { exact: true },
        )
        .waitFor();
      assert.equal(await picker.locator(".revisionWarning").count(), 0);
      assert.equal(
        await picker.locator("textarea").inputValue(),
        "Approved short version",
      );
      assert(await button("Use publisher text").isDisabled());
      assert(await button("Update checklist for Tess").isDisabled());
      assert.deepEqual(errors, []);
      await page.close();
      console.log(
        width,
        "repository review, recipient reset and persisted source passed",
      );
    } finally {
      server.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
