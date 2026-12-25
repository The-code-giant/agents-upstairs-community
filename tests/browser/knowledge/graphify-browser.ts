import { resolve } from "node:path";
import { CodeGraph, parseExcerpt } from "../../../server/knowledge/codeGraph.ts";
import { Vault } from "../../../server/workspace/vault.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
import { auditWork } from "../shared/workAccess.ts";
import { readFileSync } from "node:fs";
const lab = new Lab(":memory:", true);
const server = serve(
  lab,
  "fixture",
  "dist",
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  true,
);
const browser = await chromium.launch({ channel: "chrome" });
try {
  const python = resolve(".data/harness-env/bin/python");
  await assert.rejects(parseExcerpt(python, "def f(): pass", 1), {
    killed: true,
  });
  await assert.rejects(parseExcerpt(process.execPath, "def f(): pass"));
  const vault = new Vault(lab);
  const example = {
    source: "synthetic.py",
    text: "def f(): return 1\ndef g(): return f()",
  };
  vault.handle("studio", { kind: "save", draft: example });
  const { id } = vault
    .read("studio")
    .find((row) => row.source === example.source)!;
  const graph = new CodeGraph(vault, false, false, python);
  const request = { kind: "codeGraph", confirm: true, id };
  assert.deepEqual((await graph.inspect("studio", request, () => {})).edges, [
    { caller: "g", callee: "f", line: 2 },
  ]);
  // Occupy both slots, then verify that timeout reaps both processes and frees both slots.
  let stall = true;
  const delayed = new CodeGraph(vault, false, false, python, (bin, source) =>
    parseExcerpt(stall ? resolve("tests/benchmarks/graphify-stall.sh") : bin, source),
  );
  const start = performance.now();
  const results = await Promise.allSettled(
    [0, 1].map(() => delayed.inspect("studio", request, () => {})),
  );
  assert(
    performance.now() - start >= 4900 && performance.now() - start < 15000,
  );
  const children = new Set<number>();
  for (const result of results) {
    assert(
      result.status === "rejected" &&
        result.reason.killed &&
        result.reason.signal === "SIGKILL",
    );
    const pid = Number(result.reason.pid);
    assert(Number.isSafeInteger(pid) && pid > 1);
    children.add(pid);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  }
  assert.equal(children.size, 2);
  stall = false;
  const recovered = await Promise.all(
    [0, 1].map(() => delayed.inspect("studio", request, () => {})),
  );
  assert(recovered.every((item) => item.edges.length === 1));
  console.log(
    "Default deadline, process cleanup and both parser slots verified",
  );
  const inflight = graph.inspect("studio", request, () => {});
  vault.handle("studio", {
    kind: "save",
    previous: id,
    draft: { ...example, text: "def f(): return 2" },
  });
  await assert.rejects(inflight);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const a = server.address();
  assert(a && typeof a !== "string");
  const origin = "http://127.0.0.1:" + a.port;
  const call = (token: string, extra = {}) =>
    fetch(origin + "/api/studio/notes", {
      method: "POST",
      headers: {
        Origin: origin,
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        kind: "codeGraph",
        confirm: true,
        sample: true,
        ...extra,
      }),
    });
  assert.equal((await call("wrong")).status, 401);
  assert.equal((await call("fixture", { id: "a".repeat(64) })).status, 409);
  const r = await call("fixture");
  assert.equal(r.status, 200);
  const result = await r.json();
  assert.equal(result.nodes.length, 11);
  assert.deepEqual(
    result.edges.map((e: { caller: string; callee: string; line: number }) => [
      e.caller,
      e.callee,
      e.line,
    ]),
    [
      ["available", "in_stock", 35],
      ["available", "safety_stock", 35],
      ["packing_label", "caption", 47],
      ["packing_label", "ship_weight", 47],
      ["payable", "line_cost", 22],
      ["payable", "rebate", 23],
      ["rebate", "discount_units", 18],
      ["reorder", "safety_stock", 51],
    ],
  );
  for (const width of [1440, 375]) {
    const p = await browser.newPage({ viewport: { width, height: 900 } });
    p.setDefaultTimeout(7000);
    const errors: string[] = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.addInitScript(() => sessionStorage.setItem("owner", "fixture"));
    await p.addInitScript({
      content: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
    });
    await p.goto(origin + "/workspace/studio/memory?tab=files");
    const launch = p.getByRole("button", { name: "Explore sample code" });
    await launch.press("Enter");
    const d = p.getByRole("dialog", { name: "Python call map" });
    await d.getByRole("heading", { name: "payable()" }).waitFor();
    assert.equal(await d.locator("[data-call=true]").count(), 2);
    await p.screenshot({ path: ".data/call-map-" + width + ".png" });
    assert(await d.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await auditWork(p, width, "Python calls", errors);
    const links = d
      .getByRole("group", { name: "Direct calls" })
      .getByRole("button");
    const names = await links.allTextContents();
    assert.equal(names.length, 2);
    await d.getByRole("button", { name: "List", exact: true }).press("Enter");
    assert.deepEqual(await links.allTextContents(), names);
    await links.last().press("Enter");
    await d.getByRole("heading", { name: "rebate()" }).waitFor();
    await d.getByText("Called by", { exact: true }).waitFor();
    await p.keyboard.press("Escape");
    await d.waitFor({ state: "hidden" });
    assert(await launch.evaluate((e) => e === document.activeElement));
    assert.deepEqual(errors, []);
    await p.close();
    console.log(width, "call graph, list, keyboard, axe passed");
  }
} finally {
  server.close();
  await browser.close();
  lab.db.close();
}
