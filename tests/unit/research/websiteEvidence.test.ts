import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { PageReader } from "../../../server/research/publicPage";
import { Discovery } from "../../../plugins/prospects/discovery";
import { prospects } from "../../../plugins/prospects/prospects";
import { WebsiteEvidence, observations } from "../../../plugins/prospects/websiteEvidence";
import { offices } from "../../../src/contracts";

function fixture(t: TestContext, sample = true) {
  const lab = new Lab(":memory:", sample);
  if (!sample) lab.create("studio", offices.studio);
  const runner = new Runner(lab),
    d = new Discovery(runner);
  prospects(lab.db, "studio", { kind: "enable" });
  const csv =
    "name,website,category,region\nExample Dental,https://www.example.org/news,Dental,Vancouver";
  const find = (input: object) => d.run("studio", input)!;
  const q = find({
    kind: "quote",
    category: "Dental",
    region: "Vancouver",
    file: sample
      ? null
      : {
          label: "Directory",
          hash: createHash("sha256").update(csv).digest("hex"),
          bytes: Buffer.byteLength(csv),
        },
  }).quote!;
  const h = find({
    kind: "search",
    token: q.token,
    cost: 0,
    confirm: true,
    ...(sample ? {} : { csv }),
  }).hits!;
  const rows = find({
    kind: "stage",
    token: h.token,
    domains: h.rows.slice(0, 2).map((x) => x.domain),
    confirm: true,
  }).tray;
  const url = sample
    ? "https://juniper-dental.example/services"
    : "https://www.example.org/news";
  const { id } = rows.find(
    (x) => x.domain === (sample ? "juniper-dental.example" : "example.org"),
  )!;
  let now = Date.now(),
    reads = 0;
  const reader = sample
    ? undefined
    : new PageReader(
        false,
        (o) => runner.holds.state(o),
        JSON.stringify({ studio: [url] }),
        async () => {
          reads++;
          return Buffer.from("<p>We offer dental services.</p>");
        },
      );
  const w = new WebsiteEvidence(runner, () => now, reader);
  t.after(() => {
    w.clear();
    d.clear();
    lab.db.close();
  });
  const run = (input: object, confirm?: (s: string) => Promise<boolean>) =>
    w.run(
      "studio",
      { id, ...input },
      () => {},
      new AbortController().signal,
      confirm,
    );
  const read = {
    kind: "preview",
    office: "studio",
    revision: "",
    url,
    confirm: true,
  };
  const preview = async () => {
    const p = (await run(read)).preview!;
    return {
      kind: "save",
      token: p.token,
      confirm: true,
      choices: [{ topic: "Expansion", line: 3 }],
    };
  };
  return {
    lab,
    runner,
    find,
    run,
    id,
    rows,
    read,
    preview,
    reads: () => reads,
    advance: (days: number) => (now += days * 86400000),
  };
}
test("phrase evidence preserves denials and unknown topics", () => {
  const r = observations([
    "We aren't hiring.",
    "No new location.",
    "We offer dental services.",
  ]);
  assert.deepEqual(
    r.map((s) => s.quotes[0]?.confidence),
    ["Phrase match", "Ambiguous", "Ambiguous", undefined],
  );
});
test("only selected original quotes persist, one use and revision pinned", async (t) => {
  const { run, preview, read, lab, rows, id, find, advance } = fixture(t);
  const save = await preview();
  for (const patch of [
    { id: rows.find((x) => x.id !== id)!.id },
    { choices: [{ topic: "Hiring", line: 3 }] },
    { choices: [...save.choices, ...save.choices] },
    { text: "fake" },
  ])
    await assert.rejects(run({ ...save, ...patch }));
  const result = await run(save);
  assert.match(JSON.stringify(result.saved), /second location/);
  assert.doesNotMatch(
    String(
      lab.db.prepare("SELECT body FROM research_tray WHERE id=?").get(id)!.body,
    ),
    /not hiring|Jamie Lane|orthodontic/,
  );
  assert.doesNotMatch(
    JSON.stringify(find({ kind: "view" }).tray),
    /second location/,
  );
  await assert.rejects(run(save));
  await assert.rejects(run(read));
  advance(31);
  assert((await run({ kind: "view" })).stale);
  const remove = { kind: "remove", revision: result.revision, confirm: true };
  assert.equal((await run(remove)).saved, null);
  await assert.rejects(run(remove));
});
test("discard, expiry, pause and grant loss invalidate drafts", async (t) => {
  const { preview, run, advance, runner, lab } = fixture(t);
  const a = await preview();
  await run({ kind: "discard", token: a.token });
  await assert.rejects(run(a));
  const b = await preview();
  advance(1);
  await assert.rejects(run(b));
  const c = await preview();
  runner.holds.change("studio", true, 0);
  runner.holds.change("studio", false, runner.holds.state("studio").revision);
  await assert.rejects(run(c));
  const d = await preview();
  prospects(lab.db, "studio", { kind: "disable" });
  await assert.rejects(run(d));
});
test("approved exact URLs need consent and the listing must survive confirmation", async (t) => {
  const { read, run, reads, lab, id } = fixture(t, false);
  await assert.rejects(run(read));
  await assert.rejects(run(read, async () => false));
  await assert.rejects(run({ ...read, office: "cloud" }, async () => true));
  await assert.rejects(
    run({ ...read, url: "https://www.example.org/other" }, async () => true),
  );
  assert.equal(reads(), 0);
  assert(
    (
      await run(
        read,
        async (info) =>
          info.includes("Example Dental") && info.includes("studio"),
      )
    ).preview,
  );
  await assert.rejects(
    run(read, async () => {
      lab.db.prepare("DELETE FROM research_tray WHERE id=?").run(id);
      return true;
    }),
  );
  assert.equal(reads(), 1);
});
