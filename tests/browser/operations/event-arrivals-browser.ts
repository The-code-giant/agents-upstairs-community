import { chromium } from "playwright-core";
import { once } from "node:events";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Director } from "../../../server/operations/director.ts";
import { accept } from "../../../server/operations/events.ts";
import { publish } from "../../../sdk/workflows/event.ts";
import { pack, inspect, scaffold } from "../../../sdk/workflows/workflow.ts";

function nowRule(revision = 0, enabled = true) {
  const t = Date.now(),
    clock = (offset: number) =>
      new Date(t + offset * 3600000).toISOString().slice(11, 16);
  return { zone: "UTC", enabled, revision, start: clock(-3), end: clock(3) };
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    let calls = 0;
    const lab = new Lab(":memory:");
    const runner = new Runner(lab, async () => {
      calls++;
      return { status: "timeout" };
    });
    const director = new Director(runner);
    const pub = generateKeyPairSync("ed25519");
    const src = generateKeyPairSync("ed25519");
    const bundle = pack(
      {
        ...scaffold("research"),
        trigger: "event",
        event: { topic: "stock.low", fields: ["remaining"] },
      },
      pub.privateKey,
    );
    const installed = director.install(
      "studio",
      bundle,
      inspect(bundle).publisherKey,
      ["studio-researcher"],
      String(src.publicKey.export({ type: "spki", format: "pem" })),
    );
    const rule = nowRule();
    runner.hours.save("studio", rule);
    const deliver = (id: string) =>
      accept(
        director,
        publish(
          {
            office: "studio",
            topic: "stock.low",
            installation: installed.generation,
            id,
            at: Date.now(),
            values: [10],
          },
          src.privateKey,
        ),
      );
    assert.equal(deliver("one"), "Queued");
    assert.equal(deliver("one"), "Duplicate");
    await director.drain("studio");
    const studioMissions = director.list("studio").missions;
    assert.equal(studioMissions.length, 1);
    assert.equal(studioMissions[0].state, "Queued");
    const rawObjective = studioMissions[0].objective;
    assert(rawObjective.length > 0);
    assert.equal(director.list("cloud").missions.length, 0);
    assert(!runner.hours.read("cloud").quiet);

    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        calls++;
        return { status: "timeout" };
      },
    );
    const page = await browser.newPage({ viewport: { width, height: 880 } });
    page.setDefaultTimeout(6500);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const a = server.address();
      assert(a && typeof a === "object");
      const base = "http://127.0.0.1:" + a.port + "/workspace/";
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(base + "studio/manager?view=workflows");
      await page.getByText("Work board · 1", { exact: true }).waitFor();
      const cards = page.locator(".missionCard");
      await cards.first().waitFor();
      assert.equal(await cards.count(), 1);
      const card = cards.first();
      const cardText = await card.innerText();
      assert.match(cardText, /Signed event · stock\.low/);
      assert.match(cardText, /Queued/);
      assert.match(cardText, /Next step ·/);
      assert.match(
        cardText,
        new RegExp(
          `Quiet hours · Automatic starts can resume at ${rule.end} \\(${rule.zone}\\) if access and capacity allow\\.`,
        ),
      );
      assert(!cardText.includes(rawObjective));
      assert.doesNotMatch(
        cardText,
        /BEGIN PUBLIC KEY|"values"|"grant"|\[object|undefined|\{"/,
      );
      assert(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
      );
      await card.screenshot({
        path: ".data/event-arrivals-" + width + ".png",
      });

      const metricsDetails = card.locator("details").first();
      assert.equal(await metricsDetails.count(), 1);
      {
        await metricsDetails.locator("summary").click();
        const expandedText = await card.innerText();
        assert.match(expandedText, /remaining/);
        assert.match(expandedText, /remaining · 10/);
        assert(!expandedText.includes(rawObjective));
        assert(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      }

      await page.goto(base + "cloud/manager?view=workflows");
      await page.getByText("Work board · 0", { exact: true }).waitFor();
      assert.equal(await page.locator(".missionCard").count(), 0);
      const cloudText = await page.locator("body").innerText();
      assert.doesNotMatch(
        cloudText,
        /stock\.low|Signed event|Automatic starts can resume/,
      );

      assert.equal(calls, 0);
      assert.equal(runner.list("studio").used, 0);
      assert.deepEqual(errors, []);
      console.log(
        width,
        "signed event duplicate dedupe, quiet hours receipt, no raw objective, office isolation, no AI and no overflow passed",
      );
    } finally {
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  await browser.close();
}
