import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { OfficeService } from "../../../server/operations/officeService";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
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
let employee = "";
for (let i = 3; i <= 20; i++)
  employee = runner.team
    .apply("studio", {
      kind: "ownerHire",
      role: "Researcher",
      name: i === 20 ? "Maya Lee" : "Teammate " + i,
    })
    .employees.at(-1)!.id;
const hires = runner.team.get("studio").employees;
for (const [id, goal, q] of [
  ...[7, 8, 9].map((i) => [
    hires[i].id,
    "Research " + i,
    "Which source for " + i + "?",
  ]),
  [employee, "Audit traffic", "Which quarter?"],
  ["studio-researcher", "Plan research", "Which region?"],
  [employee, "Audit retention", "What time range?"],
]) {
  const key = randomUUID();
  desk.start("studio", {
    id: key,
    goal,
    employee: id,
    due: goal === "Audit traffic" ? "2030-03-09" : "",
    limit: 4,
    recall: false,
  });
  const project = desk.list("studio").find((x) => x.goal === goal)!;
  desk.askOwner("studio", project, q);
  desk.save("studio", project);
}
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const address = server.address();
assert(address && typeof address === "object");
const base = "http://127.0.0.1:" + address.port + "/workspace/studio/office";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const p = await browser.newPage({
      viewport: { width, height: 900 },
      reducedMotion: "reduce",
    });
    p.setDefaultTimeout(5000);
    const errors: string[] = [],
      posts: string[] = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (r.method() === "POST") posts.push(r.url());
    });
    await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    const btn = (name: string) => p.getByRole("button", { name, exact: true });
    const head = p.locator(".officeQueueHead");
    const answer = p.getByLabel("Your answer");
    await p.route("**/api/studio/workflows", async (route) => {
      const res = await route.fetch(),
        data = await res.json();
      for (const item of data.projects)
        if (item.goal === "Audit traffic") item.actor = "studio-manager";
      await route.fulfill({ json: data });
    });
    await p.goto(base + "?view=living");
    const askingRoom=p.locator(".roomAccess").filter({hasText:"6 waiting"});
    await askingRoom.waitFor();
    assert.equal(await head.count(), 0);
    await askingRoom.press("Enter");
    const roomDialog=p.getByRole("dialog");
    const featured=roomDialog.locator(".roomDecision");
    await featured.waitFor();
    assert.equal(await roomDialog.locator(".roomReview").count(),6);
    assert.equal(await roomDialog.locator(".roomReview:visible").count(),0);
    await p.screenshot({path:".data/living-requests-"+width+".png"});
    await roomDialog.locator("summary").press("Enter");
    assert.equal(await roomDialog.locator(".roomReview:visible").count(),6);
    await roomDialog.getByRole("button",{name:"Review · Audit traffic"}).click();
    await p.getByText("Which quarter?",{exact:true}).waitFor();
    assert(p.url().includes("person="+employee));
    assert.match(await head.innerText(), /6 requests/);
    await head.press("Enter");
    const row = p
      .locator("#officeQueue button")
      .filter({ hasText: "Audit traffic" });
    assert.match(await row.innerText(), /Maya Lee.*Floor 2/);
    await row.press("Escape");
    assert(await head.evaluate((el) => document.activeElement === el));
    await btn("Hide conversation").click();
    await btn("Operations view").click();
    await p.locator(".morePeople").filter({ hasText: "2 people waiting" }).waitFor();
    await head.click();
    await row.click();
    await p.getByText("Which quarter?", { exact: true }).waitFor();
    const url = p.url();
    assert.match(url, /request=[0-9a-f-]+\.\d+/);
    assert(
      url.includes("floor=2") &&
        url.includes("view=focus") &&
        url.includes("person=" + employee),
    );
    await answer.fill("Unsubmitted answer");
    await btn("Living Office").click();
    assert.equal(await head.count(), 0);
    await askingRoom.press("Enter");
    await featured.getByText("Which quarter?",{exact:true}).waitFor();
    assert.match(await featured.innerText(),/Maya Lee/);
    await featured.getByRole("button",{name:"Review in Focus"}).press("Enter");
    assert.equal(await answer.inputValue(),"Unsubmitted answer");
    await btn("Living Office").click();
    await btn("Operations view").click();
    assert.equal(await answer.inputValue(), "Unsubmitted answer");
    const selected = p.locator('.viewRow[data-current="true"]');
    assert.match(await selected.innerText(), /Audit traffic/);
    assert.equal(
      await selected.locator("time").getAttribute("datetime"),
      "2030-03-09",
    );
    assert(
      await p
        .locator(".viewContent")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    await p.screenshot({ path: ".data/workload-request-" + width + ".png" });
    const queue = p.locator(".decisionRow");
    assert.equal(await queue.count(),1);
    await btn("Review Audit traffic with Maya Lee").waitFor();
    const heading = p.locator('.deptHeading[data-department="General"]');
    assert.match(await heading.innerText(), /6 waiting/);
    await heading.press("Enter");
    await btn("Waiting on you · 6").press("Enter");
    assert.equal(await queue.count(),6);
    assert.equal(await queue.filter({hasText:"Maya Lee"}).count(),2);
    await p.screenshot({ path: ".data/decision-list-" + width + ".png" });
    assert(await p.locator(".workload").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    const dept=p.getByLabel("Filter department");
    await dept.selectOption("Leadership");
    await p.getByText("No requests in this department.").waitFor();
    await btn("6 waiting elsewhere · Show all departments").click();
    assert.equal(await queue.count(),6);
    await btn("Waiting on you · 6").click();
    assert.equal(await heading.getAttribute("aria-expanded"),"false");
    await heading.click();
    assert.equal(await answer.inputValue(),"Unsubmitted answer");
    await selected.getByText("Review in Focus").click();
    assert.equal(await answer.inputValue(), "Unsubmitted answer");
    assert(!p.url().includes("Unsubmitted"));
    assert.match(await head.innerText(), /Audit traffic/);
    assert.match(await p.locator(".hqPerson").innerText(), /Needs input/);
    if (width > 1020) {
      const divider = p.locator(".officeDivider");
      const split = () => divider.getAttribute("aria-valuenow");
      assert.equal(await split(), "46");
      await btn("View profile").click();
      assert.equal(await split(), "24");
      await divider.press("ArrowRight");
      const preference = await split();
      assert.notEqual(preference,"24");
      await btn("Hide profile").click();
      assert.equal(await split(), "46");
      await btn("View profile").click();
      assert.equal(await split(), preference);
      await btn("Hide profile").click();
      assert.equal(await answer.inputValue(), "Unsubmitted answer");
    }
    await p.screenshot({ path: ".data/office-request-" + width + ".png" });
    await btn("Back to chat").click();
    await p.locator(".hqDesk textarea").first().fill("Ordinary draft");
    await btn("Hide conversation").click();
    await p.goBack();
    await answer.waitFor();
    await btn("Back to chat").click();
    assert.equal(
      await p.locator(".hqDesk textarea").first().inputValue(),
      "Ordinary draft",
    );
    await p.goto(url);
    await answer.waitFor();
    await p.reload();
    await answer.waitFor();
    await answer.fill("Before revision change");
    const changed = desk
      .list("studio")
      .find((x) => x.goal === "Audit traffic")!;
    desk.save("studio", changed);
    await p.getByText(/resolved elsewhere/).waitFor({ timeout: 8000 });
    assert.equal(await answer.count(), 0);
    await p.goto(url.replace(/\.\d+&/, ".123456789&"));
    await p.getByText(/resolved elsewhere/).waitFor();
    assert.equal(await answer.count(), 0);
    await p.unroute("**/api/studio/workflows");
    await p.goto(base+"?view=operations");
    await btn("Waiting on you · 6").click();
    await btn("Review Audit retention with Maya Lee").click();
    await p.getByText("What time range?",{exact:true}).waitFor();
    assert.notEqual(new URL(p.url()).searchParams.get("request"),new URL(url).searchParams.get("request"));
    await btn("Operations view").click();
    assert.equal(await btn("Waiting on you · 6").getAttribute("aria-pressed"),"true");
    assert.equal(await queue.count(),6);
    await dept.selectOption("General");
    await p.route("**/api/studio/desk",async route=>{
      const response=await route.fetch(), data=await response.json();
      data.projects=data.projects.filter((project:{goal:string})=>project.goal!=="Audit retention");
      await route.fulfill({json:data});
    });
    await btn("Waiting on you · 5").waitFor({timeout:8000});
    assert.equal(await dept.inputValue(),"General");
    assert.equal(await queue.count(),5);
    assert.equal(await queue.filter({hasText:"Maya Lee"}).count(),1);
    assert.equal(await queue.filter({hasText:"Audit retention"}).count(),0);
    await p.unroute("**/api/studio/desk");
    await p.goto(url + "&request=list");
    await p.getByText(/office view is unavailable/).waitFor();
    await p.goto(url.replace("/studio/", "/cloud/"));
    await p.getByText(/office view is unavailable/).waitFor();
    assert(!(await p.locator("body").innerText()).includes("Audit traffic"));
    await p.route("**/api/studio/workflows", async (route) => {
      const res = await route.fetch();
      const data = await res.json();
      await route.fulfill({
        json: {
          ...data,
          roster: data.roster.filter((e: { id: string }) => e.id !== employee),
        },
      });
    });
    await p.goto(base + "?view=focus");
    await head.click();
    assert(await row.isDisabled());
    assert.match(await row.innerText(), /unavailable/);
    await p.unroute("**/api/studio/workflows");
    await p.route("**/api/studio/workflows", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ json: { ...(await res.json()), paused: true } });
    });
    await p.goto(url);
    await p.getByText(/This request is paused/).waitFor();
    assert.equal(await answer.count(), 0);
    await p.goto(base + "?view=focus");
    await p.getByText(/Requests will return here/).waitFor();
    assert.equal(await head.count(), 0);
    await btn("Living Office").click();
    await p.locator(".cameraSwitch").waitFor();
    assert.equal(await p.locator(".officeRequests, .officePausedRequests").count(), 0);
    assert.deepEqual(posts, []);
    assert.deepEqual(errors, []);
    assert.equal(calls, 0);
    console.log(
      width,
      "requests, preserved answers, drafts, Back, reload, stale, malformed, cross-company links, no posts passed",
    );
    await p.close();
  }
} finally {
  await browser.close();
  await server.drain();
  lab.db.close();
}
