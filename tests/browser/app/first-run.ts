import { chromium } from "playwright-core";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
import assert from "node:assert/strict";
const goal =
  "Review customer interviews for launch risks, compare feedback across customer segments and summarize the top three findings.";
for (const width of [1360, 390]) {
  const lab = new Lab(":memory:", false);
  const server = serve(
    lab,
    "test-key",
    undefined,
    undefined,
    undefined,
    undefined,
    async () => {
      throw Error("No inference allowed");
    },
  );
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error();
  const url = "http://127.0.0.1:" + addr.port;
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const film = width > 500 && !!process.env.FILM;
    const page = await browser.newPage({
      viewport: { width, height: 850 },
      recordVideo: film
        ? { dir: ".data", size: { width, height: 850 } }
        : undefined,
    });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (!r.url().startsWith(url + "/")) errors.push(r.url());
    });
    page.setDefaultTimeout(4000);
    const click = async (name: string) =>
      page.getByRole("button", { name, exact: true }).click();
    const fill = async (name: string, value: string) =>
      page.getByLabel(name, { exact: true }).fill(value);
    const shot = async (n: number) => {
      await page.waitForTimeout(500);
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      assert(
        await page.evaluate(() =>
          Array.from(document.images).every((i) => i.naturalWidth > 0),
        ),
      );
      if (process.env.SHOTS)
        await page.screenshot({
          path: ".data/on-" + width + "-" + n + ".jpg",
          quality: 70,
        });
    };
    await page.goto(url);
    await page.getByRole("heading", { name: "Welcome to Agents Upstairs" }).waitFor();
    await fill("Owner key", "test-key");
    await click("Unlock");
    await page.getByText("Set up on this device").waitFor();
    await shot(0);
    await click("Set up on this device");
    await click("Continue");
    await fill("Your name", "Taylor");
    await fill("Local password", "local-demo-test");
    await fill("Confirm password", "local-demo-test");
    await shot(2);
    await click("Create local profile");
    await click("Continue locally");
    const signIn = page.getByRole("button", {
      name: "Check sign-in",
      exact: true,
    });
    const positions = () =>
      page.evaluate(() =>
        [".firstRun h1", ".firstRun .outline", ".firstRun .go", "footer"].map(
          (selector) =>
            document.querySelector(selector)!.getBoundingClientRect().top +
            scrollY,
        ),
      );
    const initial = await positions();
    for (const result of [
      "needed",
      "success",
      "error",
      "incompatible",
      "unsafe",
      "needed",
    ]) {
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(
        "**/api/setup",
        async (route) => {
          await pending;
          await route.fulfill({
            status: result === "error" ? 503 : 200,
            json: {
              connected: result === "success",
              result:
                result === "needed"
                  ? "auth"
                  : result === "success"
                    ? "ok"
                    : result,
            },
          });
        },
        { times: 1 },
      );
      await signIn.click();
      const during = await positions();
      release();
      await page.waitForFunction(
        () =>
          !document.querySelector<HTMLButtonElement>(".firstRun .outline")!
            .disabled,
      );
      const after = await positions();
      await page
        .getByText(
          result === "error"
            ? "Check failed"
            : result === "success"
              ? "Signed in"
              : result === "incompatible"
                ? "Check version"
                : result === "unsafe"
                  ? "API key found"
                  : "Sign-in needed",
          { exact: true },
        )
        .waitFor();
      if (result === "incompatible")
        await page
          .locator(".signInHint")
          .screenshot({ path: ".data/check-version-" + width + ".png" });
      console.log(width, result, "shift", after[1] - initial[1]);
      assert.deepEqual(during, initial);
      assert.deepEqual(after, initial);
    }
    await click("Set up later");
    const posts: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST") posts.push(r.url());
    });
    await page.getByLabel(/Try a sample company/).check();
    const help=page.getByRole("button",{name:"Help",exact:true});
    await help.press("Enter");
    const guide=page.getByRole("dialog",{name:"Workspace"});
    await guide.getByText(/fictional data/).waitFor();
    await page.keyboard.press("Escape");
    await guide.waitFor({state:"hidden"});
    assert(await help.evaluate(el=>el===document.activeElement));
    assert(await page.getByLabel(/Try a sample company/).isChecked());
    await page.locator(".juniperScene").evaluate(el=>(el as HTMLImageElement).decode());
    await shot(5);
    await page.screenshot({ path: ".data/workspace-choice-" + width + ".png" });
    await click("Continue");
    await click("Accept draft");
    await page.getByText(/compares three days/).waitFor();
    await click("Ask for a revision");
    await page.getByRole("status").getByText(/Maya reviewed Jon’s revision/).waitFor();
    await page.getByText(/Weekly comparison pending/).waitFor();
    await click("Accept revised draft");
    await page.getByText(/Practice review complete/).waitFor();
    await click("Back");
    assert(await page.getByLabel(/Try a sample company/).isChecked());
    await click("Continue");
    await click("Return to workspace choices");
    assert(await page.getByLabel(/Create an empty office/).isChecked());
    assert.deepEqual(posts, []);
    await click("Continue");
    await click("Start with an empty office");
    await click("Open setup wizard");
    await page.getByLabel(/Create an empty office/).check();
    await click("Continue");
    await fill("Organization name", "Demo studio");
    await click("Back");
    await click("Continue");
    assert.equal(
      await page.getByLabel("Organization name").inputValue(),
      "Demo studio",
    );
    assert.deepEqual(posts, []);
    await click("Continue with a team");
    await click("Continue with CEO");
    await page.getByLabel(/Review team manually/).check();
    await page.locator("textarea").fill(goal);
    await page.getByRole("checkbox").check();
    await click("Propose a team");
    for (const [index, level] of ["medium", "high"].entries()) {
      const hire = page.locator(".hireSettings").nth(index);
      await hire.locator("summary").click();
      await hire.getByLabel("Reasoning effort").selectOption(level);
      await hire.locator("summary").click();
    }
    await fill("Employee 1", " maya chen ");
    await click("Review permissions");
    await page.getByRole("alert").filter({ hasText: "same name" }).waitFor();
    await fill("Employee 1", "Nina");
    await shot(9);
    if (width > 500) {
      for (const [i, n] of ["Tom", "Liz"].entries()) {
        await click("+ Add specialist");
        await fill("Employee " + (3 + i), n);
      }
      await page.getByLabel("Specialty 4").selectOption("Engineering");
      await page.getByText(/Trace defects/).waitFor();
    }
    await click("Review permissions");
    if (width > 500) await page.getByRole("checkbox").check();
    await shot(10);
    await click("Review first assignment");
    await page.getByText(goal, { exact: true }).waitFor();
    await shot(11);
    await click("Back");
    assert.equal(await page.getByRole("checkbox").isChecked(), width > 500);
    await click("Review first assignment");
    assert.deepEqual(posts, []);
    await click("Approve team & enter");
    await page.getByText("Demo studio", { exact: true }).first().waitFor();
    assert.deepEqual(
      lab.db
        .prepare(
          "SELECT json_extract(body,'$.effort') AS effort FROM run_defaults ORDER BY person",
        )
        .all()
        .map((r) => r.effort),
      ["medium", "high"],
    );
    if (width > 500) {
      await click("All rooms");
      await click("Zoom in");
      await page.getByRole("button", { name: "Reset zoom · 125%" }).click();
      await click("Inspect Liz");
      const liz = page.getByRole("dialog", { name: "Liz", exact: true });
      await liz.getByText("Skills and permissions", { exact: true }).click();
      await liz.getByText(/Trace defects/).waitFor();
      await liz.getByRole("button", { name: "Close", exact: true }).click();
    }
    if (width > 500) {
      assert.equal(await page.getByRole("button",{name:"Departments",exact:true}).count(), 1);
    } else {
      await page.locator(".sharedStudio").waitFor();
      await click("All rooms");
    }
    for (const name of [
      "Manager’s Office",
      "Meeting Room",
      "Library",
      "Archive",
      "Recruitment",
      "Main Office",
      "Operations",
      "Coffee Lounge",
      "Innovation Lab",
      "Workshop",
    ]) {
      assert.equal(
        await page.getByRole("button", { name, exact: true }).innerText(),
        "",
      );
      // Use open floor away from interactive teammates in the middle of the room.
      await page
        .getByRole("button", { name, exact: true })
        .click(name === "Main Office" ? { position: { x: 12, y: 10 } } : {});
      await page.getByRole("dialog", { name }).waitFor();
      await click("Close");
    }
    await click("Office artwork");
    await page
      .locator("dialog input[type=file]")
      .setInputFiles("src/headquarters.png");
    await click("Apply artwork");
    await page.locator(".officeWorld canvas").waitFor();
    await click("Office artwork");
    await click("Restore original artwork");
    await page.locator(".officeWorld canvas").waitFor({ state: "detached" });
    await click("Inspect Maya Chen");
    const maya = page.getByRole("dialog", { name: "Maya Chen", exact: true });
    await maya.getByText("Skills and permissions", { exact: true }).click();
    await maya
      .getByText(
        width > 500
          ? "Specialist hiring enabled within seat limit"
          : "Hiring requires your approval",
      )
      .waitFor();
    await maya.getByRole("button", { name: "Close", exact: true }).click();
    await shot(11);
    assert(
      await page
        .locator(".colleague")
        .evaluateAll((nodes) =>
          nodes.every(
            (n) =>
              n.clientWidth > 25 &&
              n.clientHeight > 50 &&
              Array.from(n.querySelectorAll(".restPose,.upper")).some(
                (p) =>
                  p.getClientRects().length &&
                  getComputedStyle(p).backgroundImage !== "none",
              ),
          ),
        ),
    );
    if (width > 500) {
      if (film) {
        console.log("recording", await page.video()!.path());
        await page
          .locator(".officeWorld")
          .evaluate((el) => el.scrollIntoView({ block: "center" }));
        console.log("map", await page.locator(".officeWorld").boundingBox());
      }
      assert.equal(await page.locator(".pose-lunch .upper:visible").count(), 1);
      await click("Pet the office cat");
      if (film) await page.waitForTimeout(4200);
      await page.route("**/workflows", async (route) => {
        const res = await route.fetch();
        const state = await res.json();
        const ids = state.roster.slice(1, 3).map((x: { id: string }) => x.id);
        state.missions = [
          {
            id: "sample",
            objective: "Summarize trends",
            state: "Running",
            grant: {
              employees: ids,
              spec: {
                title: "Test handoff",
                steps: [{ title: "Plan" }, { title: "Verify sources" }],
              },
            },
            artifacts: [{ employee: ids[0], event: "test" }],
          },
        ];
        await route.fulfill({ response: res, json: state });
      });
      await page.getByText(/handed the work to Jon/).waitFor({ timeout: 7000 });
      assert.equal(await page.locator(".passing").count(), 1);
      assert.equal(
        (await page.locator(".colleague.walking").count()) > 0,
        true,
      );
      assert.equal(
        await page.getByLabel("Inspect Jon").getAttribute("data-room"),
        "Library",
      );
      const actor = page.getByLabel("Inspect Jon");
      const start = await actor.boundingBox();
      await page.waitForTimeout(820);
      if (process.env.SHOTS)
        await page
          .locator(".officeWorld")
          .screenshot({ path: ".data/walk.png" });
      const during = await actor.boundingBox();
      assert(
        start &&
          during &&
          Math.abs(start.height - during.height) < 1 &&
          Math.hypot(start.x - during.x, start.y - during.y) > 3,
      );
      assert.equal(
        await actor.evaluate((el) => getComputedStyle(el).opacity),
        "1",
      );
      assert.equal(await actor.locator(".limb").count(), 2);
      await page
        .locator(".colleague.walking")
        .first()
        .waitFor({ state: "hidden", timeout: 18000 });
      await page
        .locator(".pose-work .upper:visible")
        .first()
        .waitFor({ timeout: 8500 });
      if (film) {
        await page.waitForTimeout(12500);
        await page
          .locator(".pose-nap .upper:visible")
          .first()
          .waitFor({ timeout: 18500 });
        await page.waitForTimeout(3000);
        await page
          .locator(".officeWorld")
          .screenshot({ path: ".data/working.png" });
      }

      if (film)
        console.log(
          "end frame",
          await page.locator(".officeWorld").boundingBox(),
        );
      await page.unroute("**/workflows");
      await page
        .getByText(/handed the work to Jon/)
        .waitFor({ state: "detached", timeout: 7000 });
    }
    await click("Tasks");
    await click("Plan this goal");
    assert.equal(await page.getByLabel("Manager goal").inputValue(), goal);
    await click("Preview plan");
    await page.getByText("Authorize and start").waitFor();
    await click("Team");
    await click("Add team member");
    await fill("Employee", "Olive");
    await page.getByLabel("Role template").selectOption("Sales");
    await click("Review hire");
    await click("Approve hire");
    await page.getByRole("button", { name: /^Inspect .*Olive / }).waitFor();
    await page
      .locator(".workspace")
      .getByText("Olive", { exact: true })
      .waitFor();
    await click("List");
    await page
      .locator(".rosterRows [role=listitem]")
      .filter({
        has: page.getByRole("button", {
          name: "Open profile for Olive",
          exact: true,
        }),
      })
      .getByText(/Qualify leads/)
      .waitFor();
    await click("Company memory");
    await click("Files");
    await page.getByText("Founding goal").first().waitFor();
    await click("Extensions");
    await click("Enable research");
    await page.getByText("Assess a prospect").click();
    await fill("Business domain", "sample.example");
    await fill("Ideal customer profile", "Studio");
    await fill("Recent signal", "Launch");
    await fill("Contact role", "Director");
    await fill("Public HTTPS source", "https://sample.example/news");
    await fill("Signal date", new Date().toISOString().slice(0, 10));
    await click("Save assessment");
    await page.getByText("sample.example · Hold · unknown").waitFor();
    await click("Disable research");
    const savedPage = page.url();
    assert.match(savedPage, /\/extensions$/);
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await page
      .locator("nav [aria-current=page]")
      .filter({ hasText: "Extensions" })
      .waitFor();
    assert.equal(page.url(), savedPage);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          sessionStorage.clear();
          const req = indexedDB.deleteDatabase("agents-upstairs-browser");
          req.onsuccess = req.onerror = req.onblocked = () => resolve();
        }),
    );
    await page.reload();
    await page.getByRole("heading", { name: "Welcome back" }).waitFor();
    await fill("Local password", "local-demo-test");
    await click("Unlock");
    await page
      .locator("nav [aria-current=page]")
      .filter({ hasText: "Extensions" })
      .waitFor();
    assert.equal(page.url(), savedPage);
    await page.getByText("Demo studio", { exact: true }).first().waitFor();
    assert.deepEqual(
      lab.db
        .prepare(
          "SELECT json_extract(body,'$.effort') AS effort FROM run_defaults ORDER BY person",
        )
        .all()
        .map((r) => r.effort),
      ["medium", "high"],
    );
    assert.equal(lab.db.prepare("select count(*) n from work").get()?.n, 0);
    assert.deepEqual(errors, []);
    console.log(width, "setup, login, empty state and approval passed");
  } finally {
    await browser.close();
    server.close();
    lab.db.close();
  }
}
