import { chromium } from "playwright-core";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import assert from "node:assert/strict";
import { once } from "node:events";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const width of [1360, 390]) {
    const lab = new Lab(":memory:");
    const server = serve(lab, "fixture");
    const tools = new Runner(lab).companyTools;
    const manager = tools.view("studio").managers[0].id;
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const addr = server.address();
      assert(addr && typeof addr !== "string");
      page.setDefaultTimeout(6000);
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/extensions",
      );
      const panel = page.locator(".companyTools");
      const button = (name: string) =>
        panel.getByRole("button", { name, exact: true });
      await page
        .getByRole("link", { name: /Open Tools to connect accounts/ })
        .press("Enter");
      await page.waitForURL("**/workspace/studio/tools");
      await page
        .locator(".toolsPageNav")
        .getByRole("button", { name: /Local CRM/ })
        .click();
      await panel
        .getByRole("combobox", { name: "Manager", exact: true })
        .selectOption(manager);
      await button("Allow manager").click();
      await button("Revoke access").waitFor();
      tools.apply(
        "studio",
        manager,
        tools.view("studio").version,
        "Grow accounts",
        {
          createCrm: true,
          requests: [{ tool: "Mail", reason: "Review replies" }],
        },
      );
      await button("Refresh status").click();
      await panel
        .getByLabel("Company domain", { exact: true })
        .fill("example.org");
      await panel.getByLabel("Next step").fill("Check evidence");
      await button("Save lead").click();
      await button("Edit").waitFor();
      await page.screenshot({ path: ".data/company-tools-" + width + ".png" });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await button("Revoke access").click();
      await button("Revoke access").waitFor({ state: "hidden" });
      assert.equal(tools.view("studio").manager, null);
      assert.equal(tools.view("studio").leads.length, 1);
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/studio/tools",
      );
      const list = page.locator(".toolsPageNav");
      const search = list.getByRole("searchbox", { name: "Search tools" });
      await search.fill("no match here");
      await list.getByText("No tools match your search.").waitFor();
      await search.fill("Slack");
      await list.getByRole("button", { name: /Slack/ }).press("Enter");
      await page.getByRole("link", { name: /Slack API guide/ }).waitFor();
      await page
        .getByText("Service connections are unavailable on this host.")
        .waitFor();
      await search.fill("Google");
      await list
        .getByRole("button", { name: /Google Calendar/ })
        .press("Enter");
      const detail = page.locator(".toolsPageMain");
      await detail.getByRole("heading", { name: "Google Calendar" }).waitFor();
      await search.fill("");
      await list.getByRole("button", { name: /Local CRM/ }).click();
      await panel
        .getByRole("combobox", { name: "Manager", exact: true })
        .selectOption(manager);
      await button("Allow manager").click();
      await button("Revoke access").waitFor();
      assert.equal(tools.view("studio").manager, manager);
      await button("Revoke access").click();
      await button("Revoke access").waitFor({ state: "hidden" });
      await list
        .getByRole("button", { name: /Public prospect research/ })
        .click();
      assert(
        await detail.getByLabel("Allow public prospect research").isDisabled(),
      );
      await list.getByRole("button", { name: /Manager requests/ }).click();
      await detail.getByText("Review replies").waitFor();
      await page.screenshot({
        path: ".data/tools-list-" + width + ".png",
        fullPage: true,
      });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      let configured = false,
        pending = false;
      await page.route("**/api/studio/extensions", async (route) => {
        if (route.request().method() === "POST") {
          const { input } = route.request().postDataJSON();
          assert.equal(input.op, "oauth");
          pending = input.action !== "cancel";
          return route.fulfill({
            json: {
              pending,
              mode: "managed",
              authorizationUrl: "https://auth.example.org/authorize?fixture=1",
            },
          });
        }
        const response = await route.fetch();
        const lib = await response.json();
        lib.companyTools.services = [];
        lib.companyTools.oauth = [
          {
            id: "slack",
            configured,
            mode: configured ? "managed" : "nango",
            origin: "https://auth.example.org",
            pending,
            manager,
          },
        ];
        await route.fulfill({ response, json: lib });
      });
      await page
        .context()
        .route("https://auth.example.org/**", (route) =>
          route.fulfill({ body: "Consent fixture" }),
        );
      await page.reload();
      await list.getByRole("button", { name: /Slack Unavailable/ }).click();
      await detail.getByText(/Slack sign-in is unavailable/).waitFor();
      assert.equal(await detail.locator("input[type=password]").count(), 0);
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await page.screenshot({
        path: ".data/sign-in-" + width + ".png",
        fullPage: false,
      });
      configured = true;
      await detail.getByRole("button", { name: "Refresh status" }).click();
      const connect = detail.getByRole("button", { name: "Connect Slack" });
      await connect.focus();
      await connect.scrollIntoViewIfNeeded();
      await page.screenshot({ path: ".data/connect-" + width + ".png" });
      assert(
        await connect.evaluate((button) => {
          const r = button.getBoundingClientRect();
          return button.contains(
            document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
          );
        }),
      );
      const opened = page.waitForEvent("popup");
      await detail.getByRole("button", { name: "Connect Slack" }).click();
      const popup = await opened;
      await popup.waitForURL("https://auth.example.org/**");
      await popup.close();
      await detail.getByText(/Authorization pending/).waitFor();
      assert(
        await detail.getByRole("combobox", { name: "Manager" }).isDisabled(),
      );
      await detail.getByRole("button", { name: "Cancel", exact: true }).click();
      await detail.getByRole("button", { name: "Connect Slack" }).waitFor();
      console.log("Company tools passed", width);
    } finally {
      await page.close();
      server.close();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
