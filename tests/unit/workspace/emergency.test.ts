import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Director } from "../../../server/operations/director.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { scaffold, pack, inspect } from "../../../sdk/workflows/workflow.ts";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import type { Holds } from "../../../server/workspace/holds.ts";

function check(h: Holds, s = "studio") {
  const { held, revision } = h.current(s);
  h.change(s, held, revision, "check");
  const { receipt, items } = h.recovery.view(s, revision, held)!;
  assert(receipt);
  return {
    items,
    release: (keys: string[]) =>
      h.change(s, false, revision, "release", receipt.token, keys),
  };
}
function stop(h: Holds, s = "studio") {
  h.change(s, true, h.current(s).revision, "emergency");
  h.change(s, true, h.current(s).revision, "review");
}
test("emergency supersedes ordinary pause and stale reviews, checks and selections cannot release work", () => {
  const l = new Lab(":memory:"),
    r = new Runner(l),
    h = r.holds,
    d = new OfficeService(new Conversations(r));
  try {
    h.change("studio", true, 0);
    h.change("studio", true, 1, "emergency");
    assert.throws(() => h.change("studio", false, 2));
    assert.throws(() => check(h));
    h.change("studio", true, 2, "emergency");
    assert.throws(() => h.change("studio", true, 2, "review"));
    h.change("studio", true, 3, "review");
    assert.throws(() => h.change("studio", false, 4));
    const stale = check(h);
    d.start("studio", {
      id: randomUUID(),
      employee: "studio-researcher",
      goal: "Test private report",
      limit: 2,
      recall: false,
      due: "",
    });
    assert.throws(() => stale.release([]));
    const superseded = check(h),
      expired = check(h);
    assert.throws(() => superseded.release([]));
    l.db.exec("UPDATE recovery_checks SET created=0");
    assert.throws(() => expired.release([]));
    const fresh = check(h),
      key = fresh.items[0].key;
    assert.throws(() => fresh.release(["a".repeat(64)]));
    assert.throws(() => fresh.release([key, key]));
    assert(h.current("studio").held);
    fresh.release([]);
    assert.throws(() => fresh.release([]));
    const restored = new Runner(l).holds;
    assert(
      restored.recovery.blocked("studio", "project", d.list("studio")[0].id),
    );
    const later = check(restored);
    later.release([key]);
    assert.throws(() => later.release([key]));
    assert(
      !restored.recovery.blocked("studio", "project", d.list("studio")[0].id),
    );
  } finally {
    l.db.close();
  }
});
test("deferred heartbeats and workflows stay dormant through restart and nested global release", async () => {
  const l = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(l, async () => {
      calls++;
      throw Error("unexpected");
    }),
    h = r.holds;
  try {
    const desk = new OfficeService(new Conversations(r)),
      director = new Director(r);
    const signed = pack(
      scaffold("research"),
      generateKeyPairSync("ed25519").privateKey,
    );
    const g = director.install("studio", signed, inspect(signed).publisherKey, [
      "studio-researcher",
    ]);
    director.enqueue(director.plan("studio", g.generation, "Review evidence"));
    desk.checks.save(
      "studio",
      { person: "studio-researcher", minutes: 60, revision: 0 },
      0,
    );
    stop(h);
    stop(h, "*");
    const outOfDate = check(h, "*");
    check(h).release([]);
    assert.throws(() => outOfDate.release([]));
    const global = check(h, "*");
    global.release(global.items.map((x) => x.key));
    const restart = new Runner(l, async () => {
      calls++;
      throw Error("unexpected");
    });
    await new Director(restart).drain("studio");
    const d = new OfficeService(new Conversations(restart));
    assert.equal(d.checks.tick(3600000), 0);
    const c = check(restart.holds);
    assert.equal(c.items.length, 2);
    c.release([c.items.find((x) => x.kind === "heartbeat")!.key]);
    assert.equal(d.checks.tick(3600000), 1);
    await director.drain("studio");
    assert.equal(calls, 0);
  } finally {
    l.db.close();
  }
});
test("emergency requests worker cancellation, rejects late results and waits for device confirmation", async () => {
  const l = new Lab(":memory:");
  let finish!: () => void;
  const r = new Runner(l, async () => {
    await new Promise<void>((resolve) => (finish = resolve));
    return { status: "ok", tokens: 1, text: "late" };
  });
  try {
    l.db.exec(
      "INSERT INTO verifiers(office,fingerprint,pending,seq,revoked) VALUES('studio','offline',0,0,0)",
    );
    const job = r.run("studio", {
      employee: "studio-researcher",
      event: "late",
      chain: ["codex"],
    });
    r.holds.change("studio", true, 0, "emergency");
    assert.throws(() => r.holds.change("studio", true, 1, "review"));
    assert(
      l.db
        .prepare("SELECT requested FROM worker_claims WHERE office='studio'")
        .get()?.requested,
    );
    finish();
    assert.equal((await job).state, "Canceled");
    assert.throws(() => r.holds.change("studio", true, 1, "review"));
    l.db.exec("UPDATE verifiers SET revoked=1");
    r.holds.change("studio", true, 1, "review");
    check(r.holds).release([]);
  } finally {
    l.db.close();
  }
});

import { upcoming } from "../../../server/operations/calendar.ts";
import { cycle } from "../../../plugins/crm/duty.ts";
test("missed reports and monitor reads require their own release and stale reads cannot commit", async () => {
  const lab = new Lab(":memory:");
  const runner = new Runner(lab, async () => {
      throw Error("no AI");
    }),
    h = runner.holds;
  const accounts = {
    studio: {
      business: "fixture",
      name: "Local",
      binding: "x",
      key: "offline",
      expires: Date.now() + 86400000,
    },
  };
  let reads = 0;
  const read = async () => {
    reads++;
    return { total: 0, counts: { Inquiry: 0 } };
  };
  try {
    const s = new OfficeService(new Conversations(runner)).routines;
    const rule = {
      zone: "America/Vancouver",
      days: [1, 2, 3, 4, 5],
      time: "09:00",
    };
    const now = Date.parse("2026-12-14T16:00:00Z"),
      preview = upcoming(rule, now);
    const person = "studio-researcher";
    s.act(
      "studio",
      { kind: "routine", op: "draft", revision: 0, person, rule },
      now,
    );
    s.act(
      "studio",
      { kind: "routine", op: "enable", revision: 1, person, preview },
      now,
    );
    await cycle(runner, accounts, read);
    assert.equal(reads, 1);
    const before = lab.db.prepare("SELECT body FROM duty").get()?.body;
    await cycle(runner, accounts, async () => {
      stop(h);
      check(h).release([]);
      return { total: 2, counts: { Inquiry: 2 } };
    });
    assert.equal(lab.db.prepare("SELECT body FROM duty").get()?.body, before);
    assert.equal(s.tick(preview[0]), 0);
    await cycle(runner, accounts, read);
    assert.equal(reads, 1);
    const first = check(h);
    first.release([first.items.find((i) => i.kind === "report")!.key]);
    assert.equal(s.tick(preview[0]), 1);
    await cycle(runner, accounts, read);
    assert.equal(reads, 1);
    const second = check(h);
    second.release([second.items.find((i) => i.kind === "monitor")!.key]);
    await cycle(runner, accounts, read);
    assert.equal(reads, 2);
  } finally {
    lab.db.close();
  }
});
