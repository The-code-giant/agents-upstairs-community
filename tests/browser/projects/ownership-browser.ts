import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { chart, organize } from "../../../server/team/organization";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { OfficeService } from "../../../server/operations/officeService";
import { Conversations } from "../../../server/conversation/conversations";
import { Runner } from "../../../server/runtime/runner";
import { randomUUID } from "node:crypto";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:"),
      calls: string[] = [],
      errors: string[] = [];
    const invoke = async (_: unknown, p: string) => {
      calls.push(p);
      return { status: "ok" as const, tokens: 1, text: "Unexpected" };
    };
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      invoke,
    );
    const runner = new Runner(lab, invoke),
      desk = new OfficeService(new Conversations(runner));
    const [seat] = chart(desk.c, "studio");
    organize(
      desk.c,
      "studio",
      [
        { ...seat, lead: "Jo" },
        { ...seat, name: "Jo" },
      ],
      true,
    );
    for (const goal of ["Launch", "Q4 Alpha", "Q4 Beta"]) {
      desk.start("studio", {
        id: randomUUID(),
        goal,
        due: "",
        employee: goal === "Q4 Beta" ? "" : "studio-researcher",
        limit: 5,
        recall: false,
      });
    }
    const project = desk.list("studio").find((x) => x.goal === "Q4 Beta")!;
    desk.decide(
      "studio",
      project,
      JSON.stringify({
        action: "delegate",
        employee: "Jo",
        task: "Plan beta",
        criteria: "Include dates",
        reason: "Jo leads launches",
      }),
    );
    desk.save("studio", project);
    const launch = desk.list("studio").find((p) => p.goal === "Launch")!;
    desk.askOwner("studio", launch, "PRIVATE_BODY");
    desk.save("studio", launch);
    runner.holds.change("studio", true, 0);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const p = await browser.newPage({ viewport: { width, height: 890 } });
    try {
      p.setDefaultTimeout(6000);
      p.on("pageerror", (e) => errors.push(e.message));
      await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
      await p.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/manager",
      );
      const input = p.getByLabel("Message", { exact: true });
      async function ask(question: string) {
        await input.fill(question);
        await p.getByText(/No AI runs or saved notes/).waitFor();
        await input.press("Enter");
        await p
          .locator(".thread .exchange")
          .filter({ hasText: question })
          .locator(".workSnapshot, .currentHandoff")
          .waitFor();
      }
      await ask("What is blocked?");
      await p.locator(".answer").filter({hasText:"2 on hold"}).waitFor();
      await ask("Why is Q4 Alpha stuck?");
      await p.locator(".currentHandoff").getByText(/Check Run controls/).waitFor();
      await ask("Why is it waiting?");
      await p.reload();
      const blockedCard = p.locator(".currentHandoff");
      await blockedCard.getByText(/Check Run controls/).waitFor();
      assert(await blockedCard.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      const openControls = blockedCard.getByRole("button", { name: /Open Run controls/ });
      await openControls.press("Enter");
      const dialog = p.getByRole("dialog",{name:"Run controls"});
      await dialog.waitFor();
      await p.keyboard.press("Escape");
      await dialog.waitFor({ state:"hidden" });
      assert(runner.holds.state("studio").held);
      await blockedCard.screenshot({path:".data/blocked-card-"+width+".png"});
      assert.equal(calls.length,0);
      await ask("What needs my attention?");
      const attention = p.locator(".exchange").filter({hasText:"What needs my attention?"});
      await attention
        .locator(".answer")
        .getByText(/Answer a question/)
        .waitFor();
      assert(
        !(await p.locator(".thread").innerText()).includes("PRIVATE_BODY"),
      );
      await ask("What’s next for Launch?");
      const card = p.locator(".currentHandoff");
      await card.getByText(/Office paused/).waitFor();
      await card.getByText(/No draft yet/).waitFor();
      await card.getByText(/Answer a question/).waitFor();
      assert(
        !(await p.locator(".thread").innerText()).includes("PRIVATE_BODY"),
      );
      assert(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await p.waitForTimeout(220);
      await p.screenshot({ path: ".data/next-window-" + width + ".png" });

      assert(
        await card.getByRole("button").evaluate((el) => {
          const b = el.getBoundingClientRect();
          return el.contains(
            document.elementFromPoint(b.left + b.width / 2, b.bottom - 2),
          );
        }),
      );
      await card.screenshot({ path: ".data/next-step-" + width + ".png" });
      await p.reload();
      await card.getByText(/Office paused/).waitFor();
      await input.fill("Who’s working on it?");
      await p.getByText(/Project · Launch · No AI/).waitFor();
      await ask("Who’s working on it?");
      await card.getByText(/Answer a question/).waitFor();
      await ask("How many tokens did it use?");
      await p
        .locator(".answer")
        .filter({ hasText: /No model attempts recorded/ })
        .waitFor();
      await p.waitForTimeout(250);
      await p.screenshot({ path: ".data/usage-follow-" + width + ".png" });
      const direct = p.locator(".inlineRequests");
      const inspect = direct.getByRole("button", {
        name: /Launch.*Review question/,
      });
      await inspect.waitFor();
      await input.fill("Keep this draft");
      await inspect.press("Enter");
      const panel = p.locator(".requestPanel");
      await panel.getByText("PRIVATE_BODY").waitFor();
      assert(new URL(p.url()).pathname.endsWith("/manager"));
      await panel.getByRole("button", { name: "Back to chat" }).press("Escape");
      await p.locator(".inlineRequests button:focus").waitFor();
      assert.equal(await input.inputValue(), "Keep this draft");
      await input.fill("");
      await direct.screenshot({
        path: ".data/inline-review-" + width + ".png",
      });
      assert(await direct.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await p.route(
        "**/api/studio/desk",
        (route) => route.fulfill({ status: 503, body: "Offline" }),
        { times: 1 },
      );
      await inspect.press("Enter");
      await direct
        .getByRole("alert")
        .filter({ hasText: /Couldn’t check/ })
        .waitFor();
      assert.equal(await panel.count(), 0);
      assert(await inspect.isDisabled());
      await p.getByRole("button", {name:"Retry connection"}).press("Enter");
      await p.locator(".workRecovery").waitFor({state:"detached"});
      assert(await inspect.isEnabled());
      desk.change("studio", {
        id: launch.id,
        revision: desk.list("studio").find((a) => a.id === launch.id)!.revision,
        op: "cancel",
      });
      await inspect.press("Enter");
      await direct.getByText(/changed or closed/).waitFor();
      assert.equal(await panel.count(), 0);
      assert.equal(await inspect.count(), 0);
      await p.reload();
      await attention.locator(".workSnapshot summary").press("Enter");
      await p.getByText(/No current matches/).waitFor();
      await card.getByText(/Canceled/).waitFor();
      await input.fill("Who owns it?");
      await p.getByText(/Project · Launch · No AI/).waitFor();
      const other = await browser.newPage({ viewport: { width, height: 890 } });
      try {
        await other.addInitScript(() =>
          sessionStorage.setItem("owner", "fixture"),
        );
        await other.goto(p.url());
        const composer = other.getByLabel("Message", { exact: true });
        await composer.fill("Who owns Q4 Alpha?");
        await composer.press("Enter");
        await other
          .locator(".currentHandoff")
          .getByText(/Q4 Alpha/)
          .waitFor({ timeout: 6000 });
      } finally {
        await other.close();
      }
      await input.press("Enter");
      await p
        .locator(".answer")
        .filter({ hasText: /Which project do you mean/ })
        .waitFor();
      assert.equal(await card.count(), 0);
      await ask("Who owns Q4?");
      assert.equal(await card.count(), 0);
      const details = p.locator(".workSnapshot").last();
      await details.locator("summary").press("Enter");
      const beta = details.getByRole("button", { name: /Q4 Beta/ });
      await beta.waitFor();
      assert.equal(await details.locator("button").count(), 2);
      await beta.focus();
      await p
        .locator(".conversation")
        .screenshot({ path: ".data/ownership-" + width + ".png" });
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      await beta.press("Enter");
      await p.waitForURL(
        (url) =>
          url.pathname === "/workspace/studio/work" &&
          url.searchParams.get("project") ===
            desk.list("studio").find((x) => x.goal === "Q4 Beta")!.id,
      );
      await p
        .locator('.wsList [aria-pressed="true"]')
        .filter({ hasText: "Q4 Beta" })
        .waitFor();
      await p.locator("#goalProject:focus").waitFor();
      assert(
        await p
          .locator("#goalProject")
          .evaluate((el) => el.getBoundingClientRect().top < innerHeight / 2),
      );
      const path = p.locator(".assignmentPath");
      await path.locator("summary").press("Enter");
      assert((await path.innerText()).includes("No writer assigned yet"));
      assert((await path.innerText()).includes("Plan beta"));
      desk.decide(
        "studio",
        project,
        JSON.stringify({
          action: "assign",
          employee: seat.name,
          task: "List milestones",
          criteria: "Give dates for the beta",
          reason: "Specialist",
        }),
      );
      desk.save("studio", project);
      await p.reload();
      await path.locator("summary").press("Enter");
      for (const expected of [
        "Plan beta",
        "Include dates",
        "Jo → Maya Chen",
        "Jo → Office manager",
        "Give dates for the beta",
        "Q4 Beta",
      ])
        assert((await path.innerText()).includes(expected), expected);
      assert(await path.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await path.screenshot({ path: ".data/path-" + width + ".png" });
      await p.reload();
      await path.locator("summary").press("Enter");
      assert((await path.innerText()).includes("Plan beta"));
      assert.deepEqual(calls, []);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "held office, snapshot, cancellation, ambiguity, keyboard, selected project, zero calls passed",
      );
    } finally {
      await p.close();
      server.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
