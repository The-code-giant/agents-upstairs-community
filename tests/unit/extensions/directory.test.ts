import test from "node:test";
import assert from "node:assert/strict";
import { SkillDirectory, configuredToken } from "../../../server/extensions/directory";
const row = {
  sourceType: "github",
  source: "demo/repo",
  name: "Draft copy",
  slug: "draft-copy",
  installUrl: "https://example.invalid/not-used",
};
const reply = (cache = "public, max-age=60", curated = false) =>
  Response.json(
    {
      data: curated
        ? [{ skills: [row] }]
        : [
            row,
            row,
            { ...row, source: "../bad" },
            { ...row, slug: "invalid/path" },
          ],
    },
    { headers: { "Cache-Control": cache } },
  );
test("directory sends only explicit keywords to the documented host and scopes cache by office and identity", async () => {
  let now = 10000,
    calls = 0,
    key = "first";
  const service = new SkillDirectory(
    () => key,
    async (url, init) => {
      calls++;
      assert.equal(
        String(url),
        "https://skills.sh/api/v1/skills/search?q=writing+style&limit=12",
      );
      assert.equal(init?.redirect, "error");
      assert.equal(init?.credentials, "omit");
      return reply();
    },
    () => now,
  );
  const run = () => service.search("studio", "Writing style");
  for (const q of [
    "x",
    "a@company.com",
    "https://example.invalid",
    "sk-123456789",
    "password foo",
    "x".repeat(30),
  ])
    await assert.rejects(service.search("studio", q));
  assert.equal(calls, 0);
  const first = await run();
  assert.deepEqual(first.items, [
    { source: row.source, name: row.name, slug: row.slug },
  ]);
  assert((await run()).cached);
  assert.equal(calls, 1);
  await service.search("cloud", "writing style");
  key = "rotated";
  await run();
  now += 61000;
  await run();
  assert.equal(calls, 4);
});
test("sample, failed credentials, no-store, oversized body and Retry-After fail without background calls", async () => {
  assert.equal(configuredToken(true), undefined);
  let now = 0,
    calls = 0,
    token: string | undefined;
  const service = new SkillDirectory(
    () => token,
    async () => {
      calls++;
      if (calls === 1) return new Response(null, { status: 401 });
      if (calls === 2)
        return new Response(null, {
          status: 429,
          headers: { "Retry-After": "120" },
        });
      if (calls === 3) return new Response("x".repeat(530000));
      return reply("no-store", true);
    },
    () => now,
  );
  const run = () => service.search("studio", "", true);
  await assert.rejects(run());
  token = "denied";
  await assert.rejects(run());
  await assert.rejects(run());
  assert.equal(calls, 1);
  token = "valid";
  await assert.rejects(run());
  now = 119999;
  await assert.rejects(run());
  assert.equal(calls, 2);
  now++;
  await assert.rejects(run(), /oversized/);
  await assert.rejects(run(), /paused/);
  now += 15000;
  assert.equal((await run()).items.length, 1);
  assert.equal((await run()).cached, false);
  assert.equal(calls, 5);
});

import { editorialStarter, picks } from "../../../src/knowledge/editorial";
test("editorial prompts are bound to one exact folder and revision", () => {
  assert.equal(picks.length, 3);
  for (const item of picks) {
    const pin = {
      repository: item.source,
      path: "skills/" + item.slug + "/SKILL.md",
      commit: "c82f95bc9d46711013adb11f692bcd915f559ce0",
    };
    const prompt = editorialStarter(pin);
    assert(prompt && prompt.length <= 900);
    assert.equal(
      editorialStarter({ ...pin, repository: "other/skills" }),
      undefined,
    );
    assert.equal(
      editorialStarter({ ...pin, commit: "a".repeat(40) }),
      undefined,
    );
    assert.equal(
      editorialStarter({ ...pin, path: "alt/" + pin.path }),
      undefined,
    );
  }
});

test("last allowed result stays readable while other searches share the host hold", async () => {
  let now = 10000,
    calls = 0;
  const service = new SkillDirectory(
    () => "sample",
    async () => {
      calls++;
      const r = reply();
      r.headers.set("X-RateLimit-Remaining", "0");
      r.headers.set("X-RateLimit-Reset", "30");
      return r;
    },
    () => now,
  );
  const run = () => service.search("studio", "brand");
  assert.equal((await run()).retryAt, 40000);
  now += 29999;
  assert.equal((await run()).cached, true);
  await assert.rejects(service.search("cloud", "brand"), /paused/);
  await assert.rejects(service.search("studio", "", true), /paused/);
  assert.equal(calls, 1);
  now++;
  assert.equal((await run()).retryAt, undefined);
  await service.search("cloud", "brand");
  assert.equal(calls, 2);
});
test("retry dates, zero, and delays longer than one day never trigger automatic retries", async () => {
  for (const [value, wait] of [
    ["0", 1000],
    ["Wed, 21 Oct 2015 07:28:00 GMT", 10000],
    ["100000", 100000000],
  ] as const) {
    let now = Date.parse("Wed, 21 Oct 2015 07:27:50 GMT"),
      calls = 0;
    const service = new SkillDirectory(
      () => "sample",
      async () =>
        ++calls === 1
          ? new Response(null, {
              status: 429,
              headers: { "Retry-After": value },
            })
          : reply(),
      () => now,
    );
    const run = () => service.search("studio", "brand");
    await assert.rejects(run(), { retryAt: now + wait });
    now += wait - 1;
    await assert.rejects(run(), /paused/);
    now++;
    assert.equal(calls, 1);
    await run();
    assert.equal(calls, 2);
  }
});
test("cache refuses ambiguous, private and expired responses", async () => {
  for (const [rule, age] of [
    ["private, max-age=30", "0"],
    ["max-age=30, no-cache", "0"],
    ["max-age=30, max-age=90", "0"],
    ["max-age=30x", "0"],
    ["max-age=30", "-2"],
    ["max-age=30", "30"],
    ["max-age=30", "word"],
  ]) {
    const service = new SkillDirectory(
      () => "sample",
      async () => {
        const r = reply(rule);
        r.headers.set("age", age);
        return r;
      },
    );
    await service.search("studio", "brand");
    assert.equal((await service.search("studio", "brand")).cached, false);
  }
});
