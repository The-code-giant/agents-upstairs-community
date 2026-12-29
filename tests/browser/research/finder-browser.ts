import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { OfficeService } from "../../../server/operations/officeService";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { parseWork } from "../../../src/projects/workLinks";
const lab = new Lab(":memory:");
let calls = 0;
const invoke = async () => {
  calls++;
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
const runner = new Runner(lab, invoke);
const desk = new OfficeService(new Conversations(runner));
const employee = "studio-researcher";
for (const o of ["studio", "cloud"] as const) {
  runner.holds.change(o, true, 0);
  desk.start(o, {
    id: randomUUID(),
    goal: o === "studio" ? "Launch guide" : "Cloud confidential",
    employee: o + "-researcher",
    due: "",
    limit: 4,
    recall: false,
    attachment: "PRIVATE_REFERENCE",
  });
}
const [project] = desk.list("studio");
desk.askOwner("studio", project, "Which province should the guide cover?");
desk.save("studio", project);
const task = project.tickets[0].id,
  q = project.question!.id;
const query = "?project=" + project.id + "&question=" + q;
for (const bad of [
  query + "&ticket=" + task,
  query + "&question=" + q,
  query + "&other=a",
  query + "oops",
])
  assert(parseWork(bad)?.invalid);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const addr = server.address();
assert(addr && typeof addr !== "string");
const base = "http://127.0.0.1:" + addr.port;
const browser = await chromium.launch({ channel: "chrome" });
try {
  const headers = { Authorization: "Bearer fixture" };
  const endpoint = base + "/api/studio/finder";
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal(
    (await fetch(base + "/api/missing/finder", { headers })).status,
    404,
  );
  const response = await fetch(endpoint, { headers });
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.text();
  assert.doesNotMatch(body, /Cloud confidential|PRIVATE_REFERENCE/);
  assert.match(body, /Which province/);
  for (const width of [1440, 375]) {
    const p = await browser.newPage({
      viewport: { width, height: 880 },
      hasTouch: width < 400,
    });
    const errors: string[] = [],
      urls: string[] = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => urls.push(r.url()));
    p.setDefaultTimeout(5500);
    await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    const office = base + "/workspace/studio/office";
    const search = p.getByRole("button", {
      name: "Search company",
      exact: true,
    });
    const box = p.getByRole("dialog", { name: /Search ·/ });
    const input = box.getByRole("combobox");
    const active = box.locator('[aria-selected="true"]');
    await p.goto(office);
    await search.waitFor();
    assert(!urls.some((u) => u.endsWith("/finder")));
    await p.screenshot({ path: ".data/finder-shell-" + width + ".png" });
    const help = p.getByRole("dialog", { name: "Keyboard shortcuts" });
    await search.focus();
    for (const close of ["Escape", "Close"]) {
      await p.keyboard.press("?");
      await help.waitFor();
      assert(await help.evaluate((el) => el.scrollWidth <= el.clientWidth));
      if (close === "Escape") await p.keyboard.press("Escape");
      else await help.getByRole("button", { name: "Close" }).click();
      await help.waitFor({ state: "hidden" });
      assert(await search.evaluate((el) => el === document.activeElement));
    }
    await p.keyboard.press("Control+k");
    await active.waitFor();
    assert.match(await active.innerText(), /province/);
    await box.screenshot({ path: ".data/finder-" + width + ".png" });
    assert(await box.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await input.press("ArrowDown");
    assert(!/province/.test(await active.innerText()));
    await input.press("ArrowUp");
    await input.fill("NothingSensitiveXYZ");
    await box.getByText(/No matches/).waitFor();
    assert(!urls.join("").includes("NothingSensitiveXYZ"));
    assert(
      !(await p.evaluate(() =>
        JSON.stringify([sessionStorage, localStorage]).includes(
          "NothingSensitiveXYZ",
        ),
      )),
    );
    await input.fill("province");
    await input.press("Enter");
    await p.locator("#question-" + q + ":focus").waitFor();
    assert.equal(p.url(), base + "/workspace/studio/work" + query);
    await p.reload();
    await p.locator("#question-" + q + ":focus").waitFor();
    await p.goBack();
    await p.waitForURL(office);
    if (width === 375) await search.tap();
    else await search.click();
    await input.fill("Maya");
    await active.waitFor();
    await input.press("Enter");
    await p
      .locator(".orgInspector[open]")
      .getByRole("heading", { name: "Maya Chen", exact: true })
      .waitFor();
    assert.equal(p.url(), base + "/workspace/studio/team?person=" + employee);
    await p.reload();
    await p.locator(".orgInspector[open]").waitFor();
    await p.keyboard.press("Escape");
    await p.waitForURL(base + "/workspace/studio/team");
    await search.click();
    await input.press("Escape");
    await box.waitFor({ state: "hidden" });
    assert(await search.evaluate((el) => el === document.activeElement));
    await search.click();
    await box.getByRole("button", { name: "Tasks", exact: true }).click();
    await active.waitFor();
    await active.click();
    await p.locator("#ticket-" + task + ":focus").waitFor();
    await p.reload();
    await p.locator("#ticket-" + task + ":focus").waitFor();
    await p.goto(
      base +
        "/workspace/studio/work?project=" +
        project.id +
        "&question=" +
        randomUUID(),
    );
    await p.getByText("Question no longer available").waitFor();
    await p.goto(base + "/workspace/cloud/team?person=" + employee);
    await p.getByText(/This teammate is unavailable/).waitFor();
    await search.click();
    await active.waitFor();
    assert(!(await box.innerText()).includes("Launch guide"));
    await box
      .getByText("Cloud confidential", { exact: true })
      .first()
      .waitFor();
    await input.press("Escape");
    await p.goto(office);
    await p.route(
      "**/api/studio/finder",
      (route) => route.fulfill({ status: 503, body: "Unavailable" }),
      { times: 1 },
    );
    await search.click();
    await box.getByRole("button", { name: "Retry" }).click();
    await active.waitFor();
    await input.press("Escape");
    await p.getByLabel("Company", { exact: true }).selectOption("cloud");
    await p.waitForURL(base + "/workspace/cloud/office");
    let unblock!: () => void;
    const delayed = new Promise<void>((r) => (unblock = r));
    await p.route(
      "**/api/cloud/finder",
      async (route) => {
        await delayed;
        await route.continue().catch(() => {});
      },
      { times: 1 },
    );
    await search.click();
    await box.getByText("Loading…").waitFor();
    await p.goBack();
    await p.waitForURL(office);
    unblock();
    await box.waitFor({ state: "hidden" });
    await search.click();
    await active.waitFor();
    assert.doesNotMatch(await box.innerText(), /Cloud confidential/);
    assert.equal(await input.inputValue(), "");
    if (width === 375) {
      await input.fill("province");
      await input.press("Enter");
      await p.locator("#question-" + q + ":focus").waitFor();
      await p.getByLabel("Your answer").fill("BC");
      await p.getByRole("button", { name: /Answer and/ }).click();
      await p.waitForURL(base + "/workspace/studio/work?project=" + project.id);
      await search.click();
      await box.getByRole("button", { name: "Questions", exact: true }).click();
      await box.getByText("No matches here. Try All.").waitFor();
      await p.goto(base + "/workspace/studio/work" + query);
      await p.getByText("Question no longer available").waitFor();
    }
    assert.equal(calls, 0);
    assert.deepEqual(errors, []);
    await p.close();
    console.log(
      width,
      "search, focus, touch, privacy, retry, stale links and office switch passed",
    );
  }
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
