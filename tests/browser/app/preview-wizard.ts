import { chromium } from "playwright-core";
import assert from "node:assert/strict";

const host = "http://127.0.0.1:4318";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375, 768, 1512, 1920, 2560]) {
    const p = await browser.newPage({ viewport: { width, height: 900 } });
    p.setDefaultTimeout(5000);
    const failures: string[] = [];
    p.on("pageerror", (e) => failures.push(e.message));
    p.on("console", (m) => {
      if (m.text().startsWith("Storage touched")) failures.push(m.text());
    });
    await p.addInitScript({
      content: `
  for(const method of ["setItem","getItem","removeItem","clear"]){
    Object.defineProperty(Storage.prototype,method,{value:()=>{console.warn("Storage touched "+method);throw Error("No storage in rehearsal")}});
  }
 `,
    });
    await p.route("**/*", (route) => {
      const r = route.request(),
        url = new URL(r.url());
      if (
        url.origin !== host ||
        r.method() !== "GET" ||
        !(
          url.pathname === "/" ||
          url.pathname.startsWith("/assets/") ||
          url.pathname === "/favicon.ico"
        )
      ) {
        failures.push(url.pathname);
        return route.abort();
      }
      return route.continue();
    });
    const click = async (name: string) =>
      p.getByRole("button", { name, exact: true }).click();
    await p.goto(host + "/#setup-preview");
    await p.getByText("Start your office").waitFor();
    await p.locator(".juniperScene").evaluate(el=>(el as HTMLImageElement).decode());
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.equal(await p.locator(".setupMobileScene").isVisible(),width===375);
    await p.screenshot({
      path: ".data/rehearsal-" + width + ".png",
      fullPage: true,
    });
    await click("Continue");
    await click("Ask for a revision");
    await click("Return to workspace choices");
    await click("Continue");
    await click("Finish without a team");
    await p.getByText("Start your office").waitFor();
    await p.getByLabel(/Create an empty office/).check();
    await click("Continue");
    assert.equal(await p.locator("input[type=password]").count(), 0);
    await p.getByLabel("Organization name").fill("Practice only");
    await click("Help");
    await p.getByRole("dialog").getByText(/No office will be created/).waitFor();
    await click("Return to setup");
    assert.equal(await p.getByLabel("Organization name").inputValue(),"Practice only");
    await click("Continue with a team");
    await click("Continue with CEO");
    await p.locator("textarea").fill("Make an internal briefing");
    await click("Propose a team");
    await click("Review permissions");
    await click("Review first assignment");
    await click("Finish preview");
    await p.getByText("Start your office").waitFor();
    await p.reload();
    await p.getByLabel(/Create an empty office/).check();
    await click("Continue");
    assert.equal(await p.getByLabel("Organization name").inputValue(), "");
    assert.deepEqual(failures, []);
    console.log(width, "two exits and reload, no API or storage");
    await p.close();
  }
} finally {
  await browser.close();
}
