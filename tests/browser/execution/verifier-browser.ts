import { chromium } from "playwright-core";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { offices } from "../../../src/contracts.ts";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import {
  register,
  respond,
  recoverReply,
  identity,
  digest,
} from "../../../server/runtime/verifierProtocol.ts";
import assert from "node:assert/strict";

const b = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 375]) {
    const lab = new Lab(":memory:", false);
    lab.create("studio", offices.studio);
    const worker = new DatabaseSync(":memory:");
    const server = serve(
      lab,
      "fixture",
      "dist",
      undefined,
      undefined,
      undefined,
      async () => {
        throw Error("No AI");
      },
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const origin = "http://127.0.0.1:" + addr.port;
    const page = await b.newPage({ viewport: { width, height: 960 } });
    page.setDefaultTimeout(6000);
    try {
      const url = origin + "/api/studio/verifier";
      const headers = {
        origin,
        authorization: "Bearer fixture",
        "content-type": "application/json",
      };
      const post = { method: "POST", body: '{"kind":"start"}' };
      assert.equal((await fetch(url, post)).status, 401);
      assert.equal(
        (
          await fetch(url, {
            ...post,
            headers: { ...headers, origin: "https://foreign.invalid" },
          })
        ).status,
        403,
      );
      await page.addInitScript(() =>
        sessionStorage.setItem("owner", "fixture"),
      );
      await page.goto(origin + "/workspace/studio/runner");
      const panel = page.locator(".verifier");
      const btn = (name: string) => panel.getByRole("button", { name });
      await panel.locator("summary").first().press("Enter");
      await btn("Create office identity").click();
      const pub = (await panel.locator("pre").innerText()).split(" ")[7];
      const file = resolve("tests/benchmarks/requirements-harness.txt");
      const binding = register(worker, pub, "studio", file);
      await panel
        .getByLabel("Public registration JSON")
        .fill(JSON.stringify(binding));
      await panel
        .getByLabel(/Registration fingerprint/)
        .fill(identity(binding));
      await btn("Confirm device and file").click();
      const issue = async () => {
        await panel.getByLabel(/Expected SHA/).fill(digest(readFileSync(file)));
        await btn("Create file check").click();
      };
      const respondTo = async () =>
        respond(
          worker,
          JSON.parse(await panel.getByLabel(/Save this request/).inputValue()),
        );
      const submit = async (reply: unknown) => {
        await panel
          .getByLabel("Signed response JSON")
          .fill(JSON.stringify(reply));
        await btn("Check response").click();
      };
      await issue();
      const issued = await respondTo();
      await btn("Recover a lost reply").press("Enter");
      const command = panel.getByRole("region", { name: "Device command" });
      await command.getByText(/recover verifier.sqlite/).waitFor();
      assert.equal(await command.locator("pre").textContent(),"npm run --silent verifier -- recover verifier.sqlite < request.json");
      assert(await command.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
      await command.screenshot({
        path: ".data/recover-reply-" + width + ".png",
      });
      const recovered = recoverReply(
        worker,
        JSON.parse(await panel.getByLabel(/Save this request/).inputValue()),
      );
      assert.deepEqual(recovered, issued);
      await submit(recovered);
      await panel
        .getByText("Fingerprint matched", { exact: true })
        .first()
        .waitFor();
      await issue();
      await panel.getByText(/respond verifier.sqlite/).waitFor();
      const stale = await respondTo();
      const hold = async (held: boolean, revision: number) =>
        fetch(origin + "/api/holds", {
          method: "POST",
          headers,
          body: JSON.stringify({ scope: "studio", held, revision }),
        });
      const result = await hold(true, 0);
      assert.equal(result.status, 200);
      const statuses = await result.json();
      assert(!statuses.find((r: any) => r.scope === "*").pendingDevices);
      const rev = statuses.find((r: any) => r.scope === "studio").revision;
      await submit(stale);
      await panel.getByRole("alert").waitFor();
      assert.equal((await hold(false, rev)).status, 409);
      await page.reload();
      await panel.locator("summary").first().press("Enter");
      const inspectStop = async (state: string) => {
        await page
          .getByRole("button", { name: "AI runs paused", exact: true })
          .click();
        const dialog = page.getByRole("dialog", { name: "Run controls" });
        const receipts = dialog.getByRole("list", {
          name: "Stop confirmations",
        });
        await receipts.getByText(state, { exact: true }).waitFor();
        assert(
          (await receipts.innerText()).includes(identity(binding).slice(0, 10)),
        );
        assert(!(await receipts.innerText()).includes(identity(binding)));
        assert(!(await receipts.innerText()).includes(file));
        assert(
          await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        );
        assert.equal(
          await dialog
            .getByRole("button", { name: "Resume this company" })
            .isDisabled(),
          state === "Pending",
        );
        await receipts.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: ".data/stop-" + state + "-" + width + ".png",
        });
        await dialog
          .getByRole("button", { name: "Close", exact: true })
          .click();
      };
      await inspectStop("Pending");
      await btn("Create stop request").waitFor();
      assert(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await panel.screenshot({ path: ".data/verifier-" + width + ".png" });
      await btn("Create stop request").press("Enter");
      await submit(await respondTo());
      await panel
        .getByText("Stop acknowledged", { exact: true })
        .first()
        .waitFor();
      await inspectStop("Signed stop");
      assert.equal((await hold(false, rev)).status, 200);
      await btn("Revoke verifier").click();
      await btn("Keep device").click();
      await btn("Revoke verifier").click();
      await btn("Confirm revocation").click();
      await panel.getByText("Connect a trusted device").waitFor();
      console.log(
        width,
        "pair, verify, offline stop, stale receipt, reload, ack, resume, revoke passed",
      );
    } finally {
      await page.close();
      server.close();
      lab.db.close();
      worker.close();
    }
  }
} finally {
  await b.close();
}
