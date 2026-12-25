import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab";
import { serve } from "../../../server/http";
import { offices } from "../../../src/contracts";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const sample of [true, false])
    for (const width of [1440, 375]) {
      const lab = new Lab(":memory:", sample);
      if (!sample) lab.create("studio", offices.studio);
      let calls = 0;
      const server = serve(
        lab,
        "test",
        "dist",
        undefined,
        undefined,
        undefined,
        async () => {
          calls++;
          throw Error();
        },
      );
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const a = server.address();
      assert(a && typeof a !== "string");
      const base = "http://127.0.0.1:" + a.port;
      const p = await browser.newPage({ viewport: { width, height: 960 } });
      p.setDefaultTimeout(6000);
      const errors: string[] = [],
        bodies: Record<string, unknown>[] = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("request", (r) => {
        if (!r.url().startsWith(base + "/")) errors.push(r.url());
        if (r.url().endsWith("/api/studio/discovery"))
          bodies.push(r.postDataJSON());
      });
      await p.addInitScript(() => sessionStorage.setItem("owner", "test"));
      const btn = (name: string) =>
        p.getByRole("button", { name, exact: true });
      const panel = p.locator(".findDesk");
      const check = async () =>
        assert(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
      try {
        await p.goto(base + "/workspace/studio/sales");
        await btn("Enable research").click();
        await btn("Find businesses").press("Enter");
        const review = async () => {
          if (!sample) {
            await panel.getByLabel("Directory CSV").setInputFiles({
              name: "approved.csv",
              mimeType: "text/csv",
              buffer: Buffer.from(
                "\uFEFFname,website,category,region\nJuniper Dental,https://juniper.example/services,Dental clinic,Vancouver",
              ),
            });
            await panel.getByLabel("Category").fill("Dental");
            await panel.getByLabel("Region").fill("Vancouver");
          }
          await btn("Review search").press("Enter");
          await btn("Approve search · $0").waitFor();
        };
        await review();
        assert.equal(
          bodies.some((x) => x.csv || x.kind === "search"),
          false,
        );
        await check();
        await btn("Cancel").click();
        if (sample) {
          await review();
          let start!: () => void, release!: () => void;
          const sent = new Promise<void>((r) => (start = r)),
            hold = new Promise<void>((r) => (release = r));
          await p.route(
            "**/api/studio/discovery",
            async (route) => {
              const response = await route.fetch();
              start();
              await hold;
              await route.fulfill({ response }).catch(() => {});
            },
            { times: 1 },
          );
          const company = p.getByLabel("Company", { exact: true });
          try {
            await btn("Approve search · $0").click();
            await sent;
            await company.selectOption("cloud");
            await panel.getByText(/Enable research in Sales/).waitFor();
          } finally {
            release();
          }
          assert.equal(await panel.getByRole("checkbox").count(), 0);
          await company.selectOption("studio");
          await btn("Review search").waitFor();
        } else {
          await panel.getByLabel("Directory CSV").setInputFiles({
            name: "unrecognized.csv",
            mimeType: "text/csv",
            buffer: Buffer.from("company,city\nBookstore,Vancouver"),
          });
          await panel.getByLabel("Category").fill("Bookshop");
          await panel.getByLabel("Region").fill("Vancouver");
          await btn("Review search").click();
          await btn("Approve search · $0").click();
          await panel
            .getByRole("alert")
            .getByText(/headings/)
            .or(panel.getByText(/CSV headings/))
            .first()
            .waitFor();
          assert.equal(await btn("Approve search · $0").count(), 0);
        }
        await review();
        await btn("Approve search · $0").press("Enter");
        await btn("Add to research tray (0)").waitFor();
        assert(await btn("Add to research tray (0)").isDisabled());
        assert.equal(
          await panel.getByRole("checkbox").count(),
          sample ? 10 : 1,
        );
        await panel.getByLabel(/Juniper Dental/).check();
        await check();
        if (sample)
          await panel.screenshot({ path: ".data/discover-" + width + ".png" });
        await btn("Add to research tray (1)").click();
        await panel.getByText(/Awaiting research/).waitFor();
        await p.reload();
        await panel.getByText(/Awaiting research/).waitFor();
        assert.equal(await panel.getByRole("checkbox").count(), 0);
        await panel.getByText("Source details").click();
        await panel.getByText(/Row 2/).waitFor();
        await check();
        await btn("Website evidence").press("Enter");
        const reviewSite = p.getByRole("dialog", { name: "Juniper Dental" });
        if (sample) {
          await btn("Read sample website").press("Enter");
          await reviewSite.getByText("Unknown", { exact: true }).waitFor();
          await reviewSite.getByText(/Ambiguous · Line/).waitFor();
          assert(await btn("Save selected quotes").isDisabled());
          await reviewSite.getByLabel(/Keep Expansion/).check();
          assert(
            await reviewSite.evaluate((el) => el.scrollWidth <= el.clientWidth),
          );
          assert(
            await reviewSite.evaluate((el) => {
              const r = el.getBoundingClientRect();
              return (
                Math.abs(r.x * 2 + r.width - innerWidth) < 3 &&
                Math.abs(r.y * 2 + r.height - innerHeight) < 3
              );
            }),
          );
          await p.screenshot({ path: ".data/evidence-" + width + ".png" });
          await btn("Save selected quotes").click();
          await reviewSite.getByText("Saved evidence").waitFor();
          assert.equal(await reviewSite.getByText(/not hiring/).count(), 0);
          await p.keyboard.press("Escape");
          await reviewSite.waitFor({ state: "hidden" });
          await p.reload();
          await btn("Website evidence").click();
          await reviewSite.getByText(/second location/).waitFor();
          await btn("Clear evidence").click();
          await btn("Confirm clearing quotes").click();
          await reviewSite.getByText("Saved quotes removed.").waitFor();
        } else {
          await reviewSite.getByText(/No approved page/).waitFor();
          assert.equal(await btn("Approve one page read").count(), 0);
        }
        await btn("Close website evidence").click();
        await btn("Remove").click();
        await btn("Remove entry and evidence").click();
        await panel.getByText(/Removed from the research tray/).waitFor();
        assert.equal(calls, 0);
        assert.deepEqual(errors, []);
        console.log(
          width,
          sample ? "fictional" : "CSV",
          "cost preview, cancel, confirm, stage, reload and remove passed",
        );
      } catch (e) {
        console.log((await p.locator("body").innerText()).slice(-900));
        throw e;
      } finally {
        await p.close();
        server.close();
        lab.db.close();
      }
    }
} finally {
  await browser.close();
}
