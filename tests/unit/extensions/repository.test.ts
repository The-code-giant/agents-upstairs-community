import { Runner } from "../../../server/runtime/runner";
import { buildPlan } from "../../../server/operations/objectives";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Staff } from "../../../server/team/staff";
import { Registry } from "../../../server/extensions/extensions";
import {
  RepositorySkills,
  normalizeRepositoryInput,
  sampleRepository,
} from "../../../server/extensions/repository";
import {
  distillSkillChecklist,
  parseSkillFile,
} from "../../../server/extensions/skillFile";

const name = "sample/team-skills",
  o = "studio",
  employee = "studio-researcher",
  path = "skills/source-check/SKILL.md";
function fixture() {
  const lab = new Lab(":memory:");
  const staff = new Staff(lab.db);
  const registry = new Registry(lab.db, staff);
  const calls: string[] = [];
  let revision = 1,
    now = 0;
  const repo = new RepositorySkills(
    registry,
    false,
    async (url, init) => {
      calls.push(url);
      assert.equal(init.credentials, "omit");
      assert.equal(init.redirect, "error");
      assert.equal(new URL(url).hostname, "api.github.com");
      return sampleRepository(revision)(url, init);
    },
    () => now,
  );
  const preview = async () =>
    repo.preview(o, (await repo.scan(o, name)).token, path, employee);
  return {
    lab,
    registry,
    staff,
    calls,
    repo,
    preview,
    advance: () => (now += 600001),
    update: () => revision++,
  };
}

test("repository selection pins one folder, rejects replay, binds employee and restores helper-only updates offline", async () => {
  const { registry, repo, calls, preview, update } = fixture();
  const p = await preview();
  assert.equal(calls.length, 4);
  assert.equal(p.source.files.length, 2);
  assert(
    p.source.files.every((e) => e.path.startsWith("skills/source-check/")),
  );
  assert.throws(() => repo.approve("cloud", p.token, employee, p.body));
  assert.throws(() => repo.approve(o, p.token, "wrong", p.body));
  repo.approve(o, p.token, employee, p.body);
  assert.throws(() => repo.approve(o, p.token, employee, p.body));
  assert.equal(calls.length, 4);
  const current = () => registry.list(o).installed[0];
  assert.equal(current().source!.digest, p.source.digest);
  assert.equal(registry.list("cloud").installed.length, 0);
  assert.throws(() =>
    registry.apply(o, {
      kind: "upgrade",
      hash: current().hash,
      spec: { ...current().spec, version: "2.0.0" },
    }),
  );
  await assert.rejects(preview(), /already installed/);
  update();
  const q = await preview();
  assert.notEqual(q.source.digest, p.source.digest);
  assert.equal(q.body, p.body);
  assert.deepEqual(current().source, p.source);
  repo.approve(o, q.token, employee, q.body);
  const count = calls.length;
  assert.deepEqual(current().source, q.source);
  const hash = current().hash;
  registry.apply(o, { kind: "rollback", id: p.id, hash });
  assert.deepEqual(current().source, p.source);
  assert.notEqual(current().hash, hash);
  assert.equal(calls.length, count);
});
test("stale approval after assignment change, timeout or employee change is rejected", async () => {
  const { registry, staff, repo, preview, advance, update } = fixture();
  const expired = await preview();
  advance();
  assert.throws(() => repo.approve(o, expired.token, employee, expired.body));
  const p = await preview();
  repo.approve(o, p.token, employee, p.body);
  update();
  const q = await preview();
  const other = staff
    .apply(o, { kind: "ownerHire", name: "Other", role: "Researcher" })
    .employees.at(-1)!;
  registry.apply(o, {
    kind: "share",
    employee: other.id,
    hash: q.hash,
    id: q.id,
    confirm: true,
  });
  assert.throws(
    () => repo.approve(o, q.token, employee, q.body),
    /assignments changed/,
  );
  assert.ok(registry.check(o, q.id, other.id));
  const stale = await preview();
  registry.apply(o, {
    kind: "suspend",
    hash: q.hash,
    id: q.id,
    shareDigest: registry.list(o).installed[0].shareDigest,
  });
  assert.throws(() => repo.approve(o, stale.token, employee, stale.body));
});
test("invalid repositories and ambiguous or incomplete folders never install", async () => {
  const { registry, repo, calls } = fixture();
  for (const bad of [
    "../bad",
    "http://localhost/repo",
    "https://example.org/org/repo",
    "org/repo?token=abc",
    "me/..",
  ])
    await assert.rejects(repo.scan(o, bad));
  assert.equal(calls.length, 0);
  for (const defect of [
    "incomplete",
    "escape",
    "case",
    "120000",
    "100755",
    "160000",
    "tamper",
    "oversize",
    "nested",
    "redirect",
  ]) {
    const bad = new RepositorySkills(registry, false, async (url, init) => {
      if (defect === "redirect") return new Response(null, { status: 302 });
      const data = await (await sampleRepository()(url, init)).json();
      if (data.tree) {
        if (defect === "incomplete") data.truncated = true;
        if (defect === "escape")
          data.tree[1].path = "skills/source-check/../other";
        if (defect === "case")
          data.tree[1].path = "skills/source-check/skill.md";
        if (defect === "nested")
          data.tree[1].path = "skills/source-check/sub/SKILL.md";
        if (defect === "oversize") data.tree[1].size = 200000;
        if (/^\d+$/.test(defect)) data.tree[1].mode = defect;
      }
      if (defect === "tamper" && data.content) data.content = "YWJj";
      return Response.json(data);
    });
    await assert.rejects(async () =>
      bad.preview(o, (await bad.scan(o, name)).token, path, employee),
    );
  }
  assert.deepEqual(registry.list(o).installed, []);
});

test("backoff holds repeated GitHub requests while offline import remains available", async () => {
  const { registry } = fixture();
  let time = 10000,
    calls = 0;
  const repo = new RepositorySkills(
    registry,
    false,
    async () => {
      calls++;
      return new Response(null, {
        status: 429,
        headers: { "Retry-After": "120" },
      });
    },
    () => time,
  );
  await assert.rejects(repo.scan(o, name), /429/);
  time += 119000;
  await assert.rejects(repo.scan(o, name), /rate limited/);
  assert.equal(calls, 1);
  time += 1000;
  await assert.rejects(repo.scan(o, name), /429/);
  assert.equal(calls, 2);
  const sample = new RepositorySkills(registry, true);
  await assert.rejects(sample.scan(o, "unrelated/public"));
  assert.equal((await sample.scan(o, name)).paths.length, 2);
});

import { serve } from "../../../server/http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unlinkSync } from "node:fs";

test("server requires owner, explicit approval and safe edited text, then restores a pinned snapshot after restart", async () => {
  const file = join(tmpdir(), randomUUID() + ".sqlite");
  const lab = new Lab(file);
  const server = serve(lab, "synthetic");
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    const origin = "http://127.0.0.1:" + address.port;
    const post = (data: object, token = "synthetic") =>
      fetch(origin + "/api/studio/extensions", {
        method: "POST",
        headers: {
          origin,
          authorization: "Bearer " + token,
          "content-type": "application/json",
        },
        body: JSON.stringify(data),
      });
    const scan = { kind: "repoScan", repository: name };
    assert.equal((await post(scan, "bad")).status, 401);
    assert.equal(
      (await post({ ...scan, repository: "outside/example" })).status,
      400,
    );
    const index = await (await post(scan)).json();
    const staged = await (
      await post({ kind: "repoPreview", token: index.token, path, employee })
    ).json();
    const grant = {
      kind: "repoApprove",
      token: staged.token,
      employee,
      checklist: staged.body,
    };
    assert.equal((await post(grant)).status, 400);
    for (const ch of ["\u202e", "\u0000", "\u2066", "\u200f"])
      assert.equal(
        (await post({ ...grant, confirm: true, checklist: "text" + ch }))
          .status,
        400,
      );
    assert.equal(
      new Registry(lab.db, new Staff(lab.db)).list(o).installed.length,
      0,
    );
    assert.equal((await post({ ...grant, confirm: true })).status, 400);
    const trial = async () => {
      const result = await post({ ...grant, kind: "repoTrial" });
      assert.equal(result.status, 200);
      return (await result.json()).ticket;
    };
    const replaced = await trial();
    const rescanned = await (await post(scan)).json();
    const restaged = await (
      await post({
        kind: "repoPreview",
        token: rescanned.token,
        path,
        employee,
      })
    ).json();
    assert.notEqual(restaged.token, grant.token);
    grant.token = restaged.token;
    assert.equal(
      (await post({ ...grant, ticket: replaced, confirm: true })).status,
      400,
    );
    const stale = await trial();
    assert.equal(
      (
        await post({
          ...grant,
          ticket: stale,
          confirm: true,
          checklist: "A different task",
        })
      ).status,
      400,
    );
    assert.equal(
      (await post({ ...grant, ticket: stale, confirm: true })).status,
      400,
    );
    const ticket = await trial();
    assert.equal((await post({ ...grant, ticket })).status, 400);
    assert.equal(
      new Registry(lab.db, new Staff(lab.db)).list(o).installed.length,
      0,
    );
    assert.equal((await post({ ...grant, ticket, confirm: true })).status, 200);
    assert.equal((await post({ ...grant, ticket, confirm: true })).status, 400);
    assert.equal((await post({ ...grant, confirm: true })).status, 400);
    server.close();
    lab.db.close();
    const restart = new Lab(file);
    try {
      assert.deepEqual(
        new Registry(restart.db, new Staff(restart.db)).list(o).installed[0]
          .source,
        staged.source,
      );
    } finally {
      restart.db.close();
    }
  } finally {
    if (server.listening) server.close();
    if (lab.db.isOpen) lab.db.close();
    unlinkSync(file);
  }
});

test("two coworkers use the same pinned instructions until approval invalidates the second grant", async () => {
  const { lab, registry, staff, repo, preview, update, calls } = fixture();
  const server = serve(lab, "synthetic");
  try {
    const runner = new Runner(lab);
    const other = staff
      .apply(o, { kind: "ownerHire", name: "Taylor", role: "Researcher" })
      .employees.at(-1)!.id;
    const plan = (
      who: string,
      checklist?: string,
      goal = "Inspect the source",
    ) =>
      buildPlan(runner, o, {
        employee: who,
        goal,
        skills: true,
        approved: false,
        recall: false,
        checklist,
      });
    const first = await preview();
    const original = "Identify the original publisher.";
    const revised = "Trace the revised bibliography.";
    repo.approve(o, first.token, employee, original);
    const id = first.id;
    const share = () => {
      const hash = registry.check(o, id, employee).nonce;
      registry.apply(o, {
        kind: "share",
        hash,
        id,
        employee: other,
        confirm: true,
      });
      const nonce = registry.check(o, id, other).nonce;
      assert.notEqual(nonce, hash);
      return nonce;
    };
    const old = share();
    assert.deepEqual(plan(other, old, "Study marine biology").checklistPins, [
      { id, nonce: old },
    ]);
    update();
    const next = await preview();
    assert.notEqual(next.source.digest, first.source.digest);
    const count = calls.length;
    for (const who of [employee, other]) {
      const prompt = plan(who).prompt;
      assert.ok(prompt.includes(original));
      assert.ok(!prompt.includes(revised) && !prompt.includes(first.body));
      assert.ok(
        !plan(who, undefined, "Study marine biology").prompt.includes(original),
      );
    }
    repo.approve(o, next.token, employee, revised);
    assert.throws(() => plan(other, old), /access changed/);
    assert.deepEqual(plan(other).checklistPins, []);
    assert.ok(!plan(other).prompt.includes(revised));
    const fresh = share();
    assert.deepEqual(plan(other, fresh, "Study marine biology").checklistPins, [
      { id, nonce: fresh },
    ]);
    assert.notEqual(fresh, old);
    assert.throws(() => plan(other, old), /access changed/);
    assert.ok(plan(other).prompt.includes(revised));
    assert.ok(!plan(other).prompt.includes(next.body));
    registry.apply(o, {
      kind: "unshare",
      id,
      hash: registry.check(o, id, employee).nonce,
      employee: other,
      nonce: fresh,
      confirm: true,
    });
    assert.throws(() => plan(other, fresh), /access changed/);
    assert.deepEqual(plan(other).checklistPins, []);
    assert.ok(plan(employee).prompt.includes(revised));
    assert.ok(!plan(employee).prompt.includes(original));
    assert.equal(calls.length, count);
  } finally {
    server.close();
    lab.db.close();
  }
});

test("normalizeRepositoryInput accepts GitHub URLs, skills.sh links, and npx skills add commands", () => {
  assert.deepEqual(normalizeRepositoryInput("coreyhaines31/marketingskills"), {
    repository: "coreyhaines31/marketingskills",
  });
  assert.deepEqual(
    normalizeRepositoryInput("https://github.com/coreyhaines31/marketingskills.git"),
    { repository: "coreyhaines31/marketingskills" },
  );
  assert.deepEqual(
    normalizeRepositoryInput(
      "https://github.com/coreyhaines31/marketingskills/tree/main/skills/ai-seo",
    ),
    { repository: "coreyhaines31/marketingskills", slug: "ai-seo" },
  );
  assert.deepEqual(
    normalizeRepositoryInput("https://skills.sh/coreyhaines31/marketingskills"),
    { repository: "coreyhaines31/marketingskills" },
  );
  assert.deepEqual(
    normalizeRepositoryInput("https://skills.sh/coreyhaines31/marketingskills/seo-audit"),
    { repository: "coreyhaines31/marketingskills", slug: "seo-audit" },
  );
  assert.deepEqual(
    normalizeRepositoryInput("npx skills add coreyhaines31/marketingskills --skill cro"),
    { repository: "coreyhaines31/marketingskills" },
  );
});

test("parseSkillFile accepts SKILL.md files up to 64 KB and distillSkillChecklist compacts long bodies cleanly", () => {
  const largeBody = "# Guide\n\n" + "- Verify every technical SEO signal before reporting.\n".repeat(700);
  const largeDoc = `---\nname: ai-seo\ndescription: Optimize content for AI search citations and overview visibility.\n---\n${largeBody}`;
  assert.ok(Buffer.byteLength(largeDoc) > 32768 && Buffer.byteLength(largeDoc) < 65536);
  const parsed = parseSkillFile(largeDoc, "skills/ai-seo/SKILL.md");
  assert.equal(parsed.id, "ai-seo");
  const distilled = distillSkillChecklist(parsed.details.description, parsed.body);
  assert.ok(distilled.length > 0 && distilled.length <= 900);
  assert.ok(!/^---$/m.test(distilled));
  assert.ok(distilled.includes("Optimize content for AI search"));

  const tooLarge = `---\nname: ai-seo\ndescription: Oversized\n---\n${"x".repeat(70000)}`;
  assert.throws(() => parseSkillFile(tooLarge, "skills/ai-seo/SKILL.md"), /64 KB/);
});

test("installBatch installs multiple skills with 1 blob call per skill and skips duplicates idempotently", async () => {
  const { registry, repo, calls } = fixture();
  const scan = await repo.scan(o, "https://skills.sh/sample/team-skills");
  assert.equal(scan.repository, "sample/team-skills");
  const callsAfterScan = calls.length;
  const first = await repo.installBatch(o, scan.token, scan.paths, employee);
  assert.deepEqual(first.installed.sort(), ["brief-outline", "source-check"]);
  assert.deepEqual(first.skipped, []);
  assert.deepEqual(first.failed, []);
  // Only 1 GitHub blob request per skill (SKILL.md), even though source-check also has references/example.txt
  assert.equal(calls.length - callsAfterScan, 2);
  const installed = registry.list(o).installed;
  assert.equal(installed.length, 2);
  const sourceCheck = installed.find((i) => i.spec.id === "source-check");
  assert.equal(sourceCheck?.source?.files.length, 2);

  const second = await repo.installBatch(o, scan.token, scan.paths, employee);
  assert.deepEqual(second.installed, []);
  assert.deepEqual(second.skipped.sort(), ["brief-outline", "source-check"]);
  assert.deepEqual(second.failed, []);
});
