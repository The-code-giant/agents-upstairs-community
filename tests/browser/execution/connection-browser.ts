import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReplyReceipt } from "../../../src/execution/Connection";
import { chromium } from "playwright-core";
import { randomUUID } from "node:crypto";
import { Runner } from "../../../server/runtime/runner.ts";
import { parse } from "../../../server/runtime/cli.ts";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import assert from "node:assert/strict";

const invalidUsage = process.argv.includes("--invalid-usage");
const reviewMessage = invalidUsage ? /invalid token count/ : /unfinished reply was discarded/;
const live = process.argv.includes("--use-subscription");
for (const [state, status, attempts, expected] of [
  ["Thinking", "running", 1, "Waiting for a reply"],
  ["Waiting for quota", null, 0, "No run started"],
  ["Budget paused", null, 0, "No run started"],
] as const) {
  const receipt = {
    status,
    attempts,
    usage: null,
    path: null,
    delivery: null,
    tokens: null,
    manual: null,
    model: null,
    effort: null,
  };
  const turn = {
    receipt,
    state,
    id: "one",
    at: 0,
    reply: null,
    question: "hello",
    local: 0,
    memory: [],
  };
  const markup = renderToStaticMarkup(
    createElement(ReplyReceipt, { turn, openRunner: () => {} }),
  );
  assert(markup.includes(expected));
  assert(!markup.includes("try again"));
}
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of live ? [1440] : [375, 1440]) {
    const lab = new Lab(":memory:");
    let calls = 0;
    const key = randomUUID();
    const server = serve(
      lab,
      key,
      "dist",
      undefined,
      undefined,
      undefined,
      live
        ? undefined
        : async () => {
            calls++;
            if (calls === 3)
              return parse("codex", {
                code: 1,
                err: "",
                out: [
                  {
                    type: "item.completed",
                    item: { type: "agent_message", text: "UNFINISHED_PRIVATE" },
                  },
                  {
                    type: "turn.failed",
                    error: { code: "rate_limit" },
                    usage: { input_tokens: invalidUsage ? -1 : 18, output_tokens: 7 },
                  },
                ]
                  .map((e) => JSON.stringify(e))
                  .join("\n"),
              });
            return calls === 1
              ? {
                  status: "ok",
                  text: "Compare the number of qualified leads.",
                  tokens: 25,
                  usage: {
                    input: 20,
                    output: 5,
                    cachedInput: 10,
                    cacheRead: 0,
                    cacheCreation: 0,
                  },
                }
              : { status: "timeout" };
          },
    );
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const a = server.address();
    assert(a && typeof a === "object");
    const origin = "http://127.0.0.1:" + a.port;
    const url = origin + "/workspace/studio/";
    const p = await browser.newPage({ viewport: { width, height: 920 } });
    p.setDefaultTimeout(9000);
    await p.addInitScript((k) => sessionStorage.setItem("owner", k), key);
    const region = p.getByRole("region", { name: "AI connection" });
    const work = () => lab.db.prepare("select count(*) n from work").get()!.n;
    try {
      assert.equal(
        (
          await fetch(origin + "/api/setup", {
            method: "POST",
            headers: { origin, "content-type": "application/json" },
            body: JSON.stringify({ kind: "check" }),
          })
        ).status,
        401,
      );
      let probes = 0;
      p.on("request", (req) => {
        if (req.url().endsWith("/api/setup") && req.method() === "POST")
          probes++;
      });
      await p.goto(url + "runner");
      await region.waitFor();
      assert.equal(probes, 0);
      if (live) {
        await region.getByRole("button", { name: "Check Codex" }).click();
        await region
          .getByText(/sign-in and CLI checks passed/)
          .waitFor({ timeout: 30000 });
        assert.equal(probes, 1);
      } else await region.getByText(/Simulation/).waitFor();
      if (!live) {
        const panel = region.locator(".handoffPractice");
        await panel.locator("summary").press("Enter");
        const run = panel.getByRole("button", { name: "Run practice" });
        await run.press("Enter");
        await panel.getByText("Draft ready for review").waitFor();
        assert.equal(await panel.locator("li b").first().innerText(), "Codex");
        await panel.getByLabel("Start with").selectOption("antigravity");
        assert.equal(await panel.locator("li").count(), 0);
        await panel.getByLabel("What happens?").selectOption("shared");
        await run.click();
        await panel.getByText("Stopped safely").waitFor();
        assert.equal(await panel.locator("li").count(), 1);
        await panel.getByLabel("What happens?").selectOption("unknown");
        await run.click();
        await panel.getByText(/24,000 reserved/).waitFor();
        assert.equal(
          await panel.locator("li b").first().innerText(),
          "Antigravity",
        );
        assert(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
        await panel.screenshot({ path: ".data/handoff-" + width + ".png" });
        await panel.getByLabel("What happens?").selectOption("partial");
        await run.press("Enter");
        await panel.getByText("Interrupted", { exact: true }).waitFor();
        assert.equal(await panel.locator("li").count(), 1);
        await panel.screenshot({ path: ".data/interrupted-" + width + ".png" });
        assert.equal(calls, 0);
        const bad = await p.request.post(origin + "/api/handoff-practice", {
          headers: { origin, authorization: "Bearer " + key },
          data: { scenario: "quota", primary: "codex", prompt: "bypass" },
        });
        assert.equal(bad.status(), 400);
      }
      assert.equal(work(), 0);
      await p.goto(url + "manager");
      const input = p.getByLabel("Message", { exact: true }).first();
      await input.fill(
        "For a fictional bakery, suggest one metric for a sales review. Give only the metric in under twelve words.",
      );
      await input.press("Enter");
      const panel = p.locator(".conversation").first();
      const receipt = panel
        .locator("summary")
        .filter({ hasText: live ? /Codex CLI · / : /Simulation · 25 tokens/ })
        .first();
      await receipt.waitFor({ timeout: live ? 155000 : 9000 });
      assert.equal(work(), 1);
      await p.reload();
      await receipt.press("Enter");
      await panel
        .getByText("Reply received", { exact: true })
        .first()
        .waitFor();
      await panel
        .getByText(/Requested ·/)
        .first()
        .waitFor();
      if (!live)
        await panel
          .getByText(/Input 20 .*10 cached.*Output 5/)
          .first()
          .waitFor();
      const message = await panel.locator(".answer").first().innerText();
      assert(message.trim() && !message.includes("No reply"));
      console.log(width, await receipt.innerText(), message.slice(0, 105));
      await receipt
        .locator("..")
        .screenshot({ path: ".data/connection-" + width + ".png" });
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      if (!live) {
        await input.fill("Suggest a second metric for the bakery.");
        await input.press("Enter");
        const failed = panel
          .locator("summary")
          .filter({ hasText: "Simulation · Usage unknown" });
        await failed.click();
        await panel.getByText(/Codex took too long/).waitFor();
        await failed
          .locator("..")
          .getByText(/Open Runner/)
          .click();
        await region.waitFor();
        assert.equal(calls, 2);
        // The simulated timeout never invoked a model. Reconcile its unknown reservation.
        const ledger = new Runner(lab, async () => {
          throw Error("unexpected call");
        });
        const [pending] = ledger.list("studio").pendingUsage;
        ledger.reconcileUsage("studio", pending.event, 0, pending.stamp, 0);
        await p.goto(url + "manager");
        await input.fill("Draft an internal summary of bakery follow-ups.");
        await input.press("Enter");
        await panel.getByText(reviewMessage).waitFor();
        await p.reload();
        const stopped = panel.getByText(reviewMessage);
        await stopped.waitFor();
        if (invalidUsage) {
          await panel.getByText(/Verify usage in Runner/).waitFor();
          assert(!(await panel.innerText()).includes("quota-invalid-usage"));
          await stopped.locator("..").screenshot({path:".data/bad-usage-"+width+".png"});
          assert(await stopped.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        }
        assert(!(await panel.innerText()).includes("UNFINISHED_PRIVATE"));
        await stopped
          .locator("..")
          .getByText(/Open Runner/)
          .click();
        await region.waitFor();
        await p.getByText(/No automatic retry/).waitFor();
        assert.equal(calls, 3);
        if (invalidUsage) {
          const [pending] = ledger.list("studio").pendingUsage;
          const until = ledger.admission("studio").until;
          ledger.reconcileUsage("studio", pending.event, 0, pending.stamp, 0);
          await p.goto(url + "manager");
          await panel.getByText(/You verified the token count/).waitFor();
          assert.equal(ledger.admission("studio").until, until);
          assert.equal(calls, 3);
          await p.goto(url + "runner");
          await region.waitFor();
        }
        const simulated = await p.request.post(origin + "/api/setup", {
          headers: { origin, authorization: "Bearer " + key },
          data: { kind: "check" },
        });
        assert.deepEqual(await simulated.json(), {
          connected: false,
          result: "simulation",
        });
        // Exercise the live-mode UI without letting this fixture touch the host CLI.
        await p.route("**/api/studio/crew", async (route) => {
          const response = await route.fetch();
          await route.fulfill({
            response,
            json: { ...(await response.json()), chatMode: "codex" },
          });
        });
        let result = "auth",
          status = 200;
        await p.route("**/api/setup", (route) =>
          route.request().method() === "POST"
            ? route.fulfill({ status, json: { result } })
            : route.continue(),
        );
        await p.reload();
        const check = region.getByRole("button", { name: "Check Codex" });
        for (const [code, copy] of [
          ["auth", "Run codex login"],
          ["incompatible", "Update the Codex CLI"],
          ["unavailable", "Install the Codex CLI"],
          ["ok", "sign-in and CLI checks passed"],
        ]) {
          result = code;
          await check.press("Enter");
          await region.getByText(new RegExp(copy)).waitFor();
        }
        status = 403;
        await check.click();
        await region.getByText(/Unlock the owner session/).waitFor();
        status = 401;
        await check.click();
        await p.getByRole("button", { name: "Unlock", exact: true }).waitFor();
        assert.equal(
          await p.evaluate(() => sessionStorage.getItem("owner")),
          null,
        );
        assert.equal(calls, 3);
      }
    } catch (e) {
      console.log((await p.locator("body").innerText()).slice(-700));
      throw e;
    } finally {
      await p.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
