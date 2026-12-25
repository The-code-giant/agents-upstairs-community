import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Registry, catalog } from "../../../server/extensions/extensions";
import { Staff } from "../../../server/team/staff";
import { serve } from "../../../server/http";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const calls: string[] = [];
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async (_, p) => {
        calls.push(p);
        await gate;
        return {
          status: "ok",
          tokens: 2,
          text:
            calls.length === 1
              ? "A short draft."
              : JSON.stringify({
                  action: "finish",
                  reason: "The sample is ready.",
                }),
        };
      },
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const addr = server.address();
      assert(addr && typeof addr !== "string");
      const base = "http://127.0.0.1:" + addr.port + "/workspace/studio/";
      const reg = new Registry(lab.db, new Staff(lab.db));
      const employee = "studio-researcher";
      const install = (id: string, title: string, skill: string) =>
        reg.apply("studio", {
          kind: "install",
          employee,
          spec: { ...catalog[0], id, title, skill },
        });
      install(
        "brand-check",
        "Brand consistency",
        "Compare the official palette",
      );
      install("sales-intake", "Sales intake", "Qualify the sales lead");
      const page = await browser.newPage({ viewport: { width, height: 950 } });
      page.setDefaultTimeout(5000);
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const writer = new Staff(lab.db)
        .apply("studio", {
          kind: "ownerHire",
          role: "Researcher",
          name: "Jess",
          specialty: "Writing",
        })
        .employees.at(-1)!.id;
      const installed = reg.list("studio").installed;
      const brand = installed.find((x) => x.spec.id === "brand-check")!;
      const sales = installed.find((x) => x.spec.id === "sales-intake")!;
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Accessibility.enable");
      await page.goto(base + "work");
      await page.getByLabel("Project goal").fill("Review the brand");
      const who = page.getByLabel("Who starts?");
      await who.selectOption(writer);
      await page.locator(".briefOptions > summary").click();
      const card = page.locator(".projectLoan");
      const pick = page.getByLabel("Checklist for this project only");
      const consent = page.getByLabel("Allow Jess to use");
      const start = page.getByRole("button", {
        name: "Start project",
        exact: true,
      });
      const options = (await pick.locator("option").allTextContents()).map(
        (t) => t.trim(),
      );
      assert(
        options.includes(
          `${brand.spec.title} · ${brand.spec.version} · ${brand.spec.id}`,
        ),
      );
      assert(
        options.includes(
          `${sales.spec.title} · ${sales.spec.version} · ${sales.spec.id}`,
        ),
      );
      assert.equal(await card.locator(".checklistIdentity").count(), 0);
      const checkIdentity = async (
        item: { title: string; version: string; id: string },
        stepsText: string,
      ) => {
        const expected = `${item.title} · ${item.version} · ${item.id}`;
        await page.getByText(stepsText, { exact: true }).waitFor();
        const identity = card.locator(".checklistIdentity");
        assert.equal(await identity.count(), 1);
        assert.equal((await identity.textContent())?.trim(), expected);
        const describedBy = await consent.getAttribute("aria-describedby");
        assert(describedBy);
        assert.equal(await identity.getAttribute("id"), describedBy);
        const ax = await cdp.send("Accessibility.getFullAXTree");
        const box = ax.nodes.find(
          (n) =>
            !n.ignored &&
            String(n.role?.value ?? "").toLowerCase() === "checkbox" &&
            n.name?.value === "Allow Jess to use this checklist here",
        );
        assert.equal(box?.description?.value, expected);
        const layout = await identity.evaluate(
          (el, { expectedId, steps }) => {
            const cardEl = el.closest(".projectLoan");
            const stepsEl = cardEl
              ? Array.from(cardEl.querySelectorAll("p")).find(
                  (p) => p !== el && p.textContent === steps,
                )
              : null;
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            const cardRect = cardEl?.getBoundingClientRect();
            const stepsRect = stepsEl?.getBoundingClientRect();
            const textNodes: Text[] = [];
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (let n = walker.nextNode(); n; n = walker.nextNode())
              textNodes.push(n as Text);
            const full = textNodes.map((n) => n.data).join("");
            const idStart = full.lastIndexOf(expectedId);
            const idEnd = idStart + expectedId.length;
            const range = document.createRange();
            let offset = 0;
            for (const node of textNodes) {
              const next = offset + node.data.length;
              if (idStart >= offset && idStart < next)
                range.setStart(node, idStart - offset);
              if (idEnd > offset && idEnd <= next) {
                range.setEnd(node, idEnd - offset);
                break;
              }
              offset = next;
            }
            const idRects = Array.from(range.getClientRects());
            return {
              insideSelect: Boolean(el.closest("select")),
              overflowX: style.overflowX,
              textOverflow: style.textOverflow,
              scrollFitsX: el.scrollWidth <= el.clientWidth + 1,
              scrollFitsY: el.scrollHeight <= el.clientHeight + 1,
              visible: rect.width > 0 && rect.height > 0,
              withinCard: Boolean(
                cardRect &&
                  rect.left >= cardRect.left - 1 &&
                  rect.right <= cardRect.right + 1 &&
                  rect.right <= window.innerWidth + 1,
              ),
              beforeSteps: Boolean(
                stepsRect && rect.bottom <= stepsRect.top + 1,
              ),
              idVisibleAndWithinCard: Boolean(
                idStart >= 0 &&
                  idRects.length > 0 &&
                  cardRect &&
                  idRects.every(
                    (r) =>
                      r.width > 0 &&
                      r.height > 0 &&
                      r.left >= cardRect.left - 1 &&
                      r.right <= cardRect.right + 1 &&
                      r.right <= window.innerWidth + 1,
                  ),
              ),
            };
          },
          { expectedId: item.id, steps: stepsText },
        );
        assert.deepEqual(layout, {
          insideSelect: false,
          overflowX: "visible",
          textOverflow: "clip",
          scrollFitsX: true,
          scrollFitsY: true,
          visible: true,
          withinCard: true,
          beforeSteps: true,
          idVisibleAndWithinCard: true,
        });
      };
      await pick.selectOption(sales.hash);
      await checkIdentity(sales.spec, "Qualify the sales lead");
      assert(await start.isDisabled());
      await consent.check();
      assert(await consent.isChecked());
      assert(await start.isEnabled());
      await pick.selectOption(brand.hash);
      await checkIdentity(brand.spec, "Compare the official palette");
      assert(!(await consent.isChecked()));
      assert(await start.isDisabled());
      await consent.check();
      assert(await start.isEnabled());
      await who.selectOption(employee);
      assert.equal(await pick.count(), 0);
      await who.selectOption(writer);
      assert.equal(await pick.inputValue(), "");
      assert.equal(await card.locator(".checklistIdentity").count(), 0);
      await pick.selectOption(brand.hash);
      await checkIdentity(brand.spec, "Compare the official palette");
      assert(!(await consent.isChecked()));
      assert(await start.isDisabled());
      await consent.press("Space");
      assert(await start.isEnabled());
      await card.screenshot({ path: ".data/project-loan-" + width + ".png" });
      assert(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await start.click();
      const revoke = page.getByRole("button", {
        name: "Revoke project access",
      });
      await revoke.waitFor();
      for (let i = 0; i < 100 && !calls.length; i++)
        await page.waitForTimeout(50);
      assert.equal(calls.length, 1);
      assert(
        calls[0].includes("Compare the official palette") &&
          !calls[0].includes("Qualify the sales lead"),
      );
      await page.reload();
      await revoke.waitFor();
      page.once("dialog", (d) => d.accept());
      await revoke.click();
      await page
        .getByText(/Project checklist revoked/)
        .first()
        .waitFor();
      release();
      await page.reload();
      await page
        .getByText(/Project checklist revoked/)
        .first()
        .waitFor();
      assert.equal(await revoke.count(), 0);
      assert(!reg.checklists("studio").some((x) => x.employee === writer));
      assert.deepEqual(errors, []);
      await cdp.detach();
      await page.close();
      console.log(
        width,
        "identity, switch reset, recipient reset, confirmation, scoped prompt, reload and mid-run revoke passed",
      );
    } finally {
      release();
      server.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
