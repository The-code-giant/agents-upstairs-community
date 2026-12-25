import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { PatchDesk, gitTarget, patchCommand } from "../../../server/research/patchDesk.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";

const file = existsSync("docs/COMMUNITY-LICENSE")
    ? "docs/COMMUNITY-LICENSE"
    : "LICENSE",
  target = { root: process.cwd(), file };
async function setup(t: { after: (fn: () => void) => void }, sample = true) {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const r = new Runner(lab, async () => ({
    status: "ok",
    text: "Short replacement",
    tokens: 3,
  }));
  const d = new PatchDesk(r, sample, () =>
    JSON.stringify({ studio: target, cloud: target }),
  );
  const opened = await d.run("studio", { kind: "open" });
  assert(opened.text && opened.base);
  const input = {
    base: opened.base,
    source: "",
    text: opened.text + "Another line.\n",
  };
  return { d, r, input, lab };
}
test("sample refuses paths, redirected handles, mismatches and duplicate approvals", async (t) => {
  const { d, input } = await setup(t);
  assert.equal(patchCommand.safeParse({ kind: "open", file }).success, false);
  const { id, patch, digest } = await d.run("studio", {
    kind: "review",
    ...input,
  });
  assert(id && patch);
  assert.equal(digest, createHash("sha256").update(patch).digest("hex"));
  await assert.rejects(() => d.run("cloud", { kind: "discard", id }));
  await assert.rejects(() =>
    d.run("studio", { kind: "download", id, ...input, text: "Changed\n" }),
  );
  const download = { kind: "download" as const, id, ...input };
  assert.equal((await d.run("studio", download)).patch, patch);
  await assert.rejects(() => d.run("studio", download));
});
test(
  "Git verifies one tracked file without changing it and prevents competing office reviews",
  { skip: !existsSync(".git") },
  async (t) => {
    const original = readFileSync(file);
    const { d, input } = await setup(t, false);
    const { id, patch } = await d.run("studio", { kind: "review", ...input });
    assert(id && patch?.includes("+Another line."));
    const cloud = await d.run("cloud", { kind: "open" });
    assert(cloud.base && cloud.blockedUntil && !cloud.active);
    await assert.rejects(
      () => d.run("cloud", { ...input, base: cloud.base!, kind: "review" }),
      /already open/,
    );
    assert.equal(
      (await d.run("studio", { ...input, kind: "download", id })).patch,
      patch,
    );
    assert.deepEqual(readFileSync(file), original);
    await assert.rejects(async () =>
      (await gitTarget(target)).verify(
        patch.replace("MIT License", "bad context"),
      ),
    );
    for (const bad of [
      "../a",
      "/etc/passwd",
      "docs/../docs/COMMUNITY-LICENSE",
      ".git/config",
      "docs/COMMUNITY-LICENSE\n--- a/foo",
      "docs/community-license",
      "missing.txt",
    ])
      await assert.rejects(() => gitTarget({ ...target, file: bad }));
  },
);
test("invalid text and old generations fail closed", async (t) => {
  const { d, input, lab, r } = await setup(t);
  for (const text of [
    "",
    "zero\0\n",
    "windows\r\n",
    "x",
    "\udfff\n",
    "a\u202eb\n",
  ])
    await assert.rejects(() =>
      d.run("studio", { kind: "review", ...input, text }),
    );
  const { id } = await d.run("studio", { kind: "review", ...input });
  assert(id);
  lab.db.exec("UPDATE patch_reviews SET expires=0");
  await assert.rejects(() =>
    d.run("studio", { kind: "download", id, ...input }),
  );
  const second = await d.run("studio", { kind: "review", ...input });
  assert(second.id);
  r.holds.change("studio", true, 0);
  await assert.rejects(
    () => d.run("studio", { kind: "download", id: second.id!, ...input }),
    /Resume/,
  );
  r.holds.change("studio", false, r.holds.current("studio").revision);
  await assert.rejects(
    () => d.run("studio", { kind: "download", id: second.id!, ...input }),
    /revision/,
  );
  await d.run("studio", { kind: "discard", id: second.id });
});
test("only accepted employee output may carry attribution and revocation stops download", async (t) => {
  const { d, r, input, lab } = await setup(t);
  const job = await r.run("studio", {
    employee: "studio-researcher",
    event: "patch",
    chain: ["codex"],
  });
  assert.equal((await d.run("studio", { kind: "open" })).drafts?.length, 0);
  r.review("studio", "patch", true);
  const draft = (await d.run("studio", { kind: "open" })).drafts?.[0];
  assert.equal(draft?.id, job.id);
  const change = { ...input, source: job.id, text: "Short replacement\n" };
  await assert.rejects(() =>
    d.run("studio", { ...change, kind: "review", text: "Other text\n" }),
  );
  const { id } = await d.run("studio", { ...change, kind: "review" });
  assert(id);
  lab.db.exec("UPDATE work SET body=json_set(body,'$.output','other')");
  await assert.rejects(
    () => d.run("studio", { ...change, kind: "download", id }),
    /Draft changed/,
  );
});

test("separated edits keep common lines and pause during verification blocks approval", async (t) => {
  const { d, input } = await setup(t);
  const c = {
    kind: "review" as const,
    ...input,
    text: "Header  \n\nClosing\n",
  };
  await assert.rejects(() => d.run("studio", c, () => false), /paused/);
  const { patch } = await d.run("studio", c);
  assert(patch?.includes("+Header  \n \n-Open the team directory."));
});

test("stop and immediate resume invalidate an in-flight file check before commit", async (t) => {
  const { d, r, input, lab } = await setup(t);
  const inFlight = d.run("studio", { kind: "review", ...input });
  r.holds.change("*", true, 0);
  r.holds.change("*", false, r.holds.current("*").revision);
  await assert.rejects(inFlight, /paused or changed/);
  assert.equal(
    lab.db.prepare("SELECT count(*) n FROM patch_reviews").get()?.n,
    0,
  );
});
test("discard during download wins without a receipt, including on hold", async (t) => {
  const { d, r, input, lab } = await setup(t);
  const { id } = await d.run("studio", { kind: "review", ...input });
  assert(id);
  const pending = d.run("studio", { kind: "download", id, ...input });
  r.holds.change("studio", true, 0);
  await d.run("studio", { kind: "discard", id });
  await assert.rejects(pending);
  assert.equal(
    lab.db.prepare("SELECT count(*) n FROM patch_exports").get()?.n,
    0,
  );
  assert.equal(
    lab.db.prepare("SELECT count(*) n FROM patch_reviews").get()?.n,
    0,
  );
});
test("concurrent downloads burn one receipt even if delivery goes unobserved", async (t) => {
  const { d, input, lab } = await setup(t);
  const { id } = await d.run("studio", { kind: "review", ...input });
  assert(id);
  const get = () => d.run("studio", { kind: "download", id, ...input });
  const results = await Promise.allSettled([get(), get()]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  await assert.rejects(get);
  assert.equal(
    lab.db.prepare("SELECT count(*) n FROM patch_exports WHERE id=?").get(id)
      ?.n,
    1,
  );
});
test("failed discard rolls back the reservation and proof together", async (t) => {
  const { d, input, lab } = await setup(t);
  const { id } = await d.run("studio", { kind: "review", ...input });
  assert(id);
  lab.db
    .prepare("INSERT INTO patch_checks VALUES(?,?,?)")
    .run(id, "studio", "{}");
  lab.db.exec(
    "CREATE TRIGGER fail_discard BEFORE DELETE ON patch_checks BEGIN SELECT RAISE(ABORT,'Failure fixture'); END",
  );
  await assert.rejects(
    d.run("studio", { kind: "discard", id }),
    /Failure fixture/,
  );
  for (const table of ["patch_reviews", "patch_checks"])
    assert(lab.db.prepare("SELECT 1 FROM " + table + " WHERE id=?").get(id));
});
