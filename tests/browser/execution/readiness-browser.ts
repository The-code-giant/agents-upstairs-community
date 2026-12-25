import { chromium } from "playwright-core";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { Runner, testPrompt } from "../../../server/runtime/runner.ts";
import { Setup } from "../../../server/workspace/setup.ts";
import assert from "node:assert/strict";
import { once, EventEmitter } from "node:events";
import processes from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import { mock } from "node:test";
import { mkdtempSync, symlinkSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const browser = await chromium.launch({ channel: "chrome" });
const path = mkdtempSync(join(tmpdir(), "readiness-fixture-"));
symlinkSync("/usr/bin/false", join(path, "codex"));
process.env.PATH = path;
delete process.env.OPENAI_API_KEY;
delete process.env.CODEX_API_KEY;
let calls = 0;
const inputs: string[] = [];
const stub = mock.method(
  processes,
  "spawn",
  (command: string, args: string[]) => {
    assert.equal(command, "codex");
    const proc = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    proc.stdin.on("data", (b) => inputs.push(b.toString()));
    queueMicrotask(() => {
      const op = args[0];
      if (op === "exec") calls++;
      const out =
        op === "login"
          ? "Logged in using ChatGPT"
          : op === "--version"
            ? "codex-cli 0.169.0"
            : op === "features"
              ? args
                  .filter((_, i) => args[i - 1] === "--disable")
                  .map((f) => f + " stable false")
                  .join("\n")
              : [
                  {
                    type: "item.completed",
                    item: { type: "agent_message", text: "WAIT" },
                  },
                  {
                    type: "turn.completed",
                    usage: { input_tokens: 40, output_tokens: 1 },
                  },
                ]
                  .map((e) => JSON.stringify(e))
                  .join("\n");
      proc.stdout.end(out + "\n");
      proc.emit("close", 0);
    });
    return proc;
  },
);
syncBuiltinESMExports();
try {
  for (const width of [375, 1440]) {
    const lab = new Lab(":memory:", false);
    const server = serve(lab, "fixture", "dist");
    const setup = new Setup(new Runner(lab));
    await setup.act("owner", {
      name: "Test owner",
      password: "test-only-password",
    });
    const office = await setup.act("team", {
      company: "Practice",
      manager: "Kim",
      goal: "Internal objectives only",
      remember: false,
      hiring: false,
      limit: 3,
      staff: [{ name: "Jules", specialty: "Research" }],
    });
    if (!("id" in office)) throw Error("no office");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr === "object");
    const page = await browser.newPage({ viewport: { width, height: 960 } });
    page.setDefaultTimeout(7000);
    await page.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    const before = calls;
    try {
      await page.goto(
        "http://127.0.0.1:" + addr.port + "/workspace/" + office.id + "/runner",
      );
      const box = page.getByRole("region", { name: "AI connection" });
      await box.getByText("Unchecked", { exact: true }).waitFor();
      await box.getByText("Other providers", { exact: false }).press("Enter");
      await box.getByText("Claude Code", { exact: true }).waitFor();
      await box.getByText("Other providers", { exact: false }).press("Enter");
      await box.getByRole("button", { name: "Check Codex" }).press("Enter");
      await box.getByText("Confirmed", { exact: true }).waitFor();
      await box.getByText(/Test a researcher/).press("Enter");
      await box.getByRole("button", { name: "Preview test" }).press("Enter");
      await box.getByText(testPrompt, { exact: true }).waitFor();
      assert.equal(calls, before);
      assert(await box.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await box.screenshot({ path: ".data/readiness-" + width + ".png" });
      await box
        .getByRole("button", { name: "Approve one test" })
        .press("Enter");
      await box.getByText("Trial passed", { exact: true }).waitFor();
      await page.reload();
      await box.getByText("Trial passed", { exact: true }).waitFor();
      await box.getByText("No record here", { exact: true }).waitFor();
      assert.equal(calls, before + 1);
      assert.equal(inputs.at(-1), testPrompt);
      console.log(
        width,
        "mocked CLI status, one approval, persisted trial, no task delivery",
      );
    } catch (e) {
      console.log((await page.locator("body").innerText()).slice(0, 650));
      throw e;
    } finally {
      await page.close();
      await server.drain();
      lab.db.close();
    }
  }
} finally {
  stub.mock.restore();
  syncBuiltinESMExports();
  await browser.close();
  unlinkSync(join(path, "codex"));
  rmdirSync(path);
}
