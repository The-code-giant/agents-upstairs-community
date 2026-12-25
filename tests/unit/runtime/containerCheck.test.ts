import { existsSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  checkContainer,
  image,
  fingerprint,
  type Receipt,
} from "../../../server/runtime/containerCheck.ts";
import { PatchDesk, patchCommand } from "../../../server/research/patchDesk.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";

const patch =
  "diff --git a/a.json b/a.json\n--- a/a.json\n+++ b/a.json\n@@ -1,1 +1,1 @@\n-1\n+2\n";
const reply = (
  text: string,
  patch: string,
  nonce = randomUUID(),
  json = false,
): Receipt => ({
  nonce,
  image,
  json,
  patch: fingerprint(patch),
  output: fingerprint(text),
  added: 1,
  removed: 1,
});
test("local-only, bounded command rejects mismatched proofs, unknown fields, bad JSON and worker failure", async () => {
  const run = (value: object | string) =>
    checkContainer(
      "a.json",
      "1\n",
      "2\n",
      patch,
      new AbortController().signal,
      async (args, stdin) => {
        assert.ok(!args.join(" ").includes("a.json"));
        for (const flag of [
          "--read-only",
          "--pull=never",
          "--network=none",
          "--user=65534:65534",
          "--cap-drop=ALL",
          "--pids-limit=32",
          "--memory=128m",
          "--cpus=0.5",
          "--security-opt=no-new-privileges",
          "--log-driver=none",
          image,
        ])
          assert.ok(args.includes(flag));
        assert.ok(
          !args.some((a) => /^--(mount|env|volume|privileged)/.test(a)),
        );
        const p = JSON.parse(stdin);
        assert.equal(p.before, fingerprint("1\n"));
        return typeof value === "string"
          ? value
          : JSON.stringify({ ...reply("2\n", patch, p.nonce, true), ...value });
      },
    );
  for (const override of [
    "bad",
    { nonce: randomUUID() },
    { json: false },
    { image: "somewhere" },
    { added: 2 },
    { removed: 0 },
    { output: fingerprint("other") },
    { patch: fingerprint("wrong") },
    { arbitrary: "extra" },
    { error: "markers" },
    { error: "json" },
  ])
    await assert.rejects(run(override));
  assert.equal((await run({})).json, true);
});
test("only one worker runs, canceled replies are never accepted", async () => {
  const c = new AbortController();
  let done!: () => void;
  const run = () =>
    checkContainer(
      "a.json",
      "1\n",
      "2\n",
      patch,
      c.signal,
      async (_, input) =>
        new Promise((resolve) => {
          done = () =>
            resolve(
              JSON.stringify(
                reply("2\n", patch, JSON.parse(input).nonce, true),
              ),
            );
        }),
    );
  const pending = run();
  await assert.rejects(run(), /running/);
  c.abort();
  done();
  await assert.rejects(pending, /stopped/);
  await assert.rejects(run(), /stopped/);
});
test("verified receipt persists across reopen and is inseparable from the exported patch", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const r = new Runner(lab);
  let enabled = true,
    calls = 0;
  const desk = () =>
    new PatchDesk(
      r,
      true,
      undefined,
      (o) => enabled && o === "studio",
      async (_f, _b, text, patch) => {
        calls++;
        return reply(text, patch);
      },
    );
  const d = desk();
  const { base } = await d.run("studio", { kind: "open" });
  const input = { text: "Changed.\n", source: "", base: base!, docker: true };
  assert.equal(
    patchCommand.safeParse({ kind: "review", ...input, command: "other" })
      .success,
    false,
  );
  await assert.rejects(
    d.run("cloud", {
      kind: "review",
      ...input,
      base: (await d.run("cloud", { kind: "open" })).base!,
    }),
    /disabled/,
  );
  await assert.rejects(
    d.run("studio", { kind: "review", ...input, source: "bad" }),
  );
  assert.equal(calls, 0);
  const review = await d.run("studio", { kind: "review", ...input });
  assert.ok(review.id && review.verification);
  assert.deepEqual(
    (await desk().run("studio", { kind: "open" })).active?.verification,
    review.verification,
  );
  const approve = { kind: "download" as const, id: review.id, ...input };
  await assert.rejects(d.run("studio", { ...approve, docker: false }));
  enabled = false;
  await assert.rejects(d.run("studio", approve));
  enabled = true;
  lab.db.exec("UPDATE patch_checks SET body=json_set(body,'$.added',3)");
  await assert.rejects(d.run("studio", approve));
  lab.db
    .prepare("UPDATE patch_checks SET body=?")
    .run(JSON.stringify(review.verification));
  assert.equal((await d.run("studio", approve)).digest, review.digest);
  await assert.rejects(d.run("studio", approve));
  assert.equal(calls, 1);
});
test("revocation, change of host target, pause, cancellation and exceptions never reserve a file", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const r = new Runner(lab);
  let enabled = true,
    allowed = true;
  for (const cause of [
    "revoked",
    "target",
    "pause",
    "disconnect",
    "abort",
    "error",
  ]) {
    if (cause === "target" && !existsSync(".git")) continue;
    enabled = true;
    allowed = true;
    const c = new AbortController();
    const target = {
      root: process.cwd(),
      file: existsSync("docs/COMMUNITY-LICENSE")
        ? "docs/COMMUNITY-LICENSE"
        : "LICENSE",
    };
    const d = new PatchDesk(
      r,
      cause !== "target",
      () => JSON.stringify({ studio: target }),
      () => enabled,
      async (_f, _b, text, patch) => {
        if (cause === "revoked") enabled = false;
        if (cause === "target") target.file = "README.md";
        if (cause === "disconnect") allowed = false;
        if (cause === "pause") {
          r.holds.change("studio", true, r.holds.state("studio").revision);
          r.holds.change("studio", false, r.holds.state("studio").revision);
        }
        if (cause === "abort") c.abort();
        if (cause === "error") throw Error("worker stopped");
        return reply(text, patch);
      },
    );
    const { base } = await d.run("studio", { kind: "open" });
    await assert.rejects(
      d.run(
        "studio",
        {
          kind: "review",
          text: "Change.\n",
          source: "",
          base: base!,
          docker: true,
        },
        () => allowed,
        c.signal,
      ),
    );
    assert.equal(
      lab.db.prepare("SELECT count(*) n FROM patch_reviews").get()?.n,
      0,
    );
  }
});
