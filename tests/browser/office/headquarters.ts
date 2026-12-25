import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
const b = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1920, 1440, 1060, 390]) {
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
        if (calls === 2) {
          await new Promise((r) => setTimeout(r, 600));
          return { status: "ok", text: "Fixture manager reply", tokens: 10 };
        }
        return {
          status: "ok",
          text: "Fixture reply from the desk.",
          tokens: 10,
        };
      },
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const address = server.address();
      assert(address && typeof address !== "string");
      const p = await b.newPage({ viewport: { width, height: 900 } });
      const errors: string[] = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.setDefaultTimeout(4000);
      await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
      await p.goto("http://127.0.0.1:" + address.port + "/#office");
      const btn = (name: string) =>
        p.getByRole("button", { name, exact: !name.startsWith("Talk to ") });
      const map = p.locator(".mapFrame");
      await map.waitFor();
      await p.locator(".officeWorld").waitFor();
      const check = async () =>
        assert(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          "overflow at " + width,
        );
      await check();
      assert(
        await p
          .locator(".panOffice")
          .evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth + 2 &&
              el.scrollHeight <= el.clientHeight + 2,
          ),
        "map cropped at " + width,
      );
      const divider = p.getByRole("separator", {
        name: "Resize office and chat",
      });
      if (width >= 1440) {
        const size = async () => (await map.boundingBox())!.width;
        const before = await size();
        const r = (await divider.boundingBox())!;
        await p.mouse.move(r.x + 9, r.y + 80);
        await p.mouse.down();
        await p.mouse.move(r.x + 69, r.y + 80, { steps: 6 });
        await p.mouse.up();
        const after = await size();
        assert(after > before + 35);
        await p.reload();
        await map.waitFor();
        assert.equal(await size(), after);
        await divider.press("ArrowLeft");
        assert((await size()) < after);
        await divider.dblclick();
        assert.equal(await size(), before);
        if (width === 1920)
          assert((await p.locator(".inner").boundingBox())!.width > 1550);
      }
      if (width === 1060) {
        const before = (await map.boundingBox())!.width;
        await divider.press("ArrowLeft");
        assert((await map.boundingBox())!.width < before);
        await divider.dblclick();
      }
      await p.locator(".sharedStudio").waitFor();
      const toolsFit = await p.locator(".mapTools").evaluate(el => el.scrollWidth <= el.clientWidth + 1);
      assert(toolsFit, "clipped office tools " + width);
      const actors = await p.locator(".sharedStudio .colleague").evaluateAll(list =>
        list.map(el => el.getBoundingClientRect()).sort((a, b) => a.x - b.x)
      );
      assert(actors.length && actors.length <= 4);
      for (const [i, actor] of actors.entries()) {
        if (i) assert(actors[i-1].right <= actor.x, "employee hit areas overlap");
      }
      const maya = btn("Inspect Maya Chen");
      await maya.press("Enter");
      await btn("Message Maya Chen").waitFor();
      await p.keyboard.press("Escape");
      assert(await maya.evaluate(el => el === document.activeElement));
      await maya.click();
      await btn("Message Maya Chen").click();
      const field = p.getByLabel("Message Maya Chen", { exact: true });
      await field.fill("What is the next step?");
      await btn("All rooms").press("Enter");
      assert.equal(await p.locator(".roomZone").count(), 10);
      assert.equal(await field.inputValue(), "What is the next step?");
      await btn("Studio").press("Enter");
      await p.locator(".sharedStudio").waitFor();
      assert.equal(await field.inputValue(), "What is the next step?");
      await btn("Talk to Office manager").click();
      await btn("Talk to Maya Chen").click();
      assert.equal(await field.inputValue(), "What is the next step?");
      assert.equal(calls, 0);
      await btn("Send").click();
      await p
        .getByText("Fixture reply from the desk.", { exact: true })
        .waitFor();
      assert.equal(calls, 1);
      await btn("Tasks").click();
      await p.getByText("Maya Chen · Tasks").waitFor();
      await check();
      await btn("Activity").click();
      await p.getByText("Maya Chen · Activity").waitFor();
      await check();
      await btn("CEO").click();
      await checkManagerChat(p);
      lab.db.prepare("INSERT INTO prior_usage VALUES(?,46288)").run(Date.now());
      await btn("Inbox").click();
      await btn("CEO").click();
      await checkBlockedManagerChat(p);
      await btn("Headquarters").click();
      const draft = p.getByLabel("Message Office manager", { exact: true });
      await draft.waitFor();
      assert.equal(await draft.inputValue(), "Status update + blockers?");
      assert.equal(calls, 2);
      await check();
      assert.deepEqual(errors, []);
      await p.close();
      console.log(width, "passed");
    } finally {
      server.close();
      lab.db.close();
    }
  }
} finally {
  await b.close();
}

async function checkManagerChat(p: import("playwright-core").Page) {
  const startUrl = p.url();
  const input = p.getByRole("textbox", { name: "Message", exact: true });
  const thread = p.getByRole("log");
  await input.waitFor();
  const actions: string[] = [];
  const collect = (r: import("playwright-core").Request) => {
    if (r.method() === "POST" && r.url().endsWith("/desk"))
      actions.push(r.postDataJSON().kind);
  };
  p.on("request", collect);
  try {
    await input.fill("First line?");
    await input.press("Shift+Enter");
    await p.keyboard.insertText("Second line?");
    assert.equal(await input.inputValue(), "First line?\nSecond line?");
    assert.equal(actions.length, 0);
    await input.press("Enter");
    await thread.getByRole("status").waitFor();
    assert(
      await p.getByRole("button", { name: "Send", exact: true }).isDisabled(),
    );
    await thread.getByText("Fixture manager reply", { exact: true }).waitFor();
    assert.deepEqual(actions, ["ask"]);
    assert.equal(p.url(), startUrl);
    assert.equal(await p.locator("[name=model]").count(), 0);
    await p.reload();
    await p.getByRole("button", { name: "CEO", exact: true }).click();
    await thread.getByText("Fixture manager reply", { exact: true }).waitFor();
  } finally {
    p.off("request", collect);
  }
}

async function checkBlockedManagerChat(p: import("playwright-core").Page) {
  const startUrl = p.url();
  const input = p.getByRole("textbox", { name: "Message", exact: true });
  const send = p.getByRole("button", { name: "Send", exact: true });
  const actions: string[] = [];
  const collect = (r: import("playwright-core").Request) => {
    if (r.method() === "POST" && r.url().endsWith("/desk"))
      actions.push(String(r.postDataJSON()?.kind));
  };
  p.on("request", collect);
  try {
    await p.locator(".chatLimit").waitFor();
    await input.fill("Status update?");
    assert(await send.isDisabled());
    await input.press("Enter");
    await input.fill("Status update + blockers?");
    assert.equal(await input.inputValue(), "Status update + blockers?");
    assert(await send.isDisabled());
    assert.deepEqual(actions, []);
    assert.equal(p.url(), startUrl);
  } finally {
    p.off("request", collect);
  }
}
