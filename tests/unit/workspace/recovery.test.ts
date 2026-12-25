import { backup } from "node:sqlite";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { progress } from "../../../server/projects/progress.ts";
import { cycle } from "../../../plugins/crm/duty.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
test("snapshot recovery preserves reviewed work and isolation without repeating a completed cycle", async () => {
  const lab = new Lab(":memory:");
  const a = {
    studio: {
      business: "s",
      key: "hidden-access",
      binding: "test",
      expires: Date.now() + 50000,
      name: "Sample",
    },
  };

  const r = new Runner(lab);
  await cycle(r, a, async () => ({ total: 0, counts: {} }));
  r.local("studio", "studio-researcher");
  const j = r.list("studio").jobs[0];
  r.review("studio", j.event, true);
  const file = join(
    mkdtempSync(join(tmpdir(), "cos-recovery-")),
    "check.sqlite",
  );
  await backup(lab.db, file);
  const restored = new Lab(file);
  assert.equal(
    restored.db.prepare("PRAGMA integrity_check").get()?.integrity_check,
    "ok",
  );
  const worker = new Runner(restored, async () => {
    throw Error("should stay idle");
  });
  await cycle(worker, a, async () => ({ total: 0, counts: {} }));
  const data = progress(worker);
  assert.equal(data.tasks[0].state, "Accepted");
  assert.equal(data.used, 0);
  assert.equal(worker.list("cloud").jobs.length, 0);
  assert.doesNotMatch(
    JSON.stringify(data),
    /hidden-access|checkpoint|Reviewed lesson/,
  );
  lab.db.close();
  restored.db.close();
});

test("corrupt snapshot fails integrity checking before a healthy backup is reopened", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { writeFileSync, readFileSync } = await import("node:fs");
  const root = mkdtempSync(join(tmpdir(), "cos-corrupt-"));
  const clean = join(root, "known-good.sqlite");
  const bad = join(root, "truncated.sqlite");
  const lab = new Lab(":memory:");
  lab.apply("studio", { kind: "run", event: "confirmed", mode: "normal" });
  await backup(lab.db, clean);
  lab.db.close();
  writeFileSync(bad, readFileSync(clean).subarray(0, 256));
  const verify = (path: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return (
        db.prepare("PRAGMA integrity_check").get()?.integrity_check === "ok"
      );
    } finally {
      db.close();
    }
  };
  assert.throws(() => verify(bad), /malformed|not a database/);
  assert.equal(verify(clean), true);
  const recovered = new Lab(clean);
  assert.equal(recovered.get("studio").runs[0].event, "confirmed");
  assert.equal(recovered.get("cloud").runs.length, 0);
  recovered.db.close();
});

test("upgrade the offices-only schema twice and restore a pre-upgrade checkpoint on failure", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const dir = mkdtempSync(join(tmpdir(), "cos-upgrade-"));
  const path = join(dir, "office.sqlite");
  const prior = join(dir, "backup.sqlite");
  const restored = join(dir, "restored.sqlite");
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE offices(id TEXT PRIMARY KEY,body TEXT NOT NULL)");
  const row = JSON.stringify({
    office: "studio",
    limit: 7,
    used: 2,
    blocked: [],
    runs: [],
    history: [
      {
        id: 1,
        event: "baseline",
        policy: "contact",
        note: "Keep me",
        at: "2026-01-01T00:00:00Z",
      },
    ],
  });
  old.prepare("INSERT INTO offices VALUES('studio',?)").run(row);
  await backup(old, prior);
  old.close();
  for (let pass = 0; pass < 2; pass++) {
    const upgraded = new Lab(path);
    const engine = new Runner(upgraded);
    assert.equal(upgraded.get("studio").used, 2);
    assert.equal(upgraded.get("studio").limit, 7);
    assert.equal(upgraded.get("studio").history[0].note, "Keep me");
    assert.equal(engine.list("studio").jobs.length, 0);
    assert.equal(
      upgraded.db
        .prepare("SELECT count(*) n FROM offices WHERE id='studio'")
        .get()?.n,
      1,
    );
    if (pass) {
      upgraded.db.exec("UPDATE offices SET body='{}' WHERE id='studio'");
      assert.throws(
        () => upgraded.db.exec("INSERT INTO offices VALUES('studio','{}')"),
        /UNIQUE/,
      );
    }
    upgraded.db.close();
  }
  const source = new DatabaseSync(prior, { readOnly: true });
  assert.equal(
    source.prepare("PRAGMA integrity_check").get()?.integrity_check,
    "ok",
  );
  await backup(source, restored);
  source.close();
  const verified = new DatabaseSync(restored, { readOnly: true });
  assert.equal(
    verified.prepare("SELECT body FROM offices WHERE id='studio'").get()?.body,
    row,
  );
  assert.equal(
    verified
      .prepare("SELECT count(*) n FROM sqlite_master WHERE name='work'")
      .get()?.n,
    0,
  );
  verified.close();
});
