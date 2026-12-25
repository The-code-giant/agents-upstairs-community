import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { serve } from "../../../server/http.ts";
import { Backups } from "../../../server/workspace/backup.ts";
import { once } from "node:events";
import { createHash } from "node:crypto";
const day = 86400000;
async function fixture(
  run: (b: Backups, l: Lab, k: string) => Promise<void> | void,
) {
  const l = new Lab(":memory:"),
    host = serve(l, "fixture"),
    b = new Backups(l);
  try {
    const { key } = b.act("studio", { op: "key" }) as { key: string };
    await run(b, l, key);
  } finally {
    await host.drain();
    l.db.close();
  }
}
test("encrypted recovery, deletion reconciliation, evidence, wrong keys, missing registry and inactive grants", () =>
  fixture((b, l, key) => {
    const now = Date.now();
    const note = l.db.prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)");
    note.run("studio", "one", "desk", "old data", "now");
    note.run("apps", "one", "desk", "other workspace", "now");
    const project = {
      id: "p",
      manager: "studio-manager",
      actor: "studio-researcher",
      state: "Assigned",
      goal: "Research",
      revision: 1,
      due: "",
      grants: ["private-token"],
      approval: { scope: "internal" },
      tickets: [
        {
          id: "t",
          employee: "studio-researcher",
          task: "research",
          criteria: "clear",
          output: "test evidence",
          accepted: true,
        },
      ],
    };
    l.db
      .prepare("INSERT INTO projects VALUES(?,?,?,?)")
      .run("studio", "p", 1, JSON.stringify(project));
    const snapshot = b.act("studio", { op: "export", key }, now) as Buffer;
    const file = snapshot.toString("base64");
    assert(!snapshot.includes("test evidence") && !snapshot.includes(key));
    const bad = Buffer.from(snapshot);
    bad[84] ^= 1;
    const input = { op: "check", file, key };
    assert.throws(() =>
      b.act("studio", { ...input, file: bad.toString("base64") }),
    );
    assert.throws(() =>
      b.act("studio", {
        ...input,
        key: (b.act("studio", { op: "key" }) as { key: string }).key,
      }),
    );
    assert.throws(() => b.act("apps", input));
    assert.throws(() => b.act("studio", { op: "check", file }));
    assert.equal(b.status("studio").drill, undefined);
    l.db.exec("DELETE FROM knowledge WHERE office='studio'");
    const copy = JSON.parse(
      JSON.stringify(b.act("studio", { ...input, op: "review" }, now + day)),
    );
    assert.equal(copy.excluded, 1);
    assert.equal(copy.paused, true);
    assert.equal(copy.grants, 0);
    assert.equal(copy.records.evidence.length, 1);
    assert.equal(copy.age, day);
    assert.doesNotMatch(
      JSON.stringify(copy),
      /private-token|old data|other workspace|approval|accepted/,
    );
    assert.equal(
      l.db.prepare("SELECT body FROM projects").get()?.body,
      JSON.stringify(project),
    );
    l.db.exec("DELETE FROM backup_history");
    assert.match(
      JSON.stringify(b.act("studio", input)),
      /Missing original history/,
    );
    assert(!("records" in b.act("studio", { ...input, op: "review" })));
  }));
test("daily copies require verified owner key, recover missed coverage once and retain seven plus four", () =>
  fixture((b, l, key) => {
    const now = Date.now(),
      enable = { op: "enable", key };
    assert.throws(() => b.act("studio", enable));
    const file = (
      b.act("studio", { op: "export", key }, now) as Buffer
    ).toString("base64");
    b.act("studio", { op: "check", file, key }, now);
    b.act("studio", enable, now);
    b.tick(now, () => true);
    assert.equal(b.status("studio").copies.length, 0);
    for (let i = 2; i < 48; i++) {
      b.tick(now + i * day);
      b.tick(now + i * day);
    }
    const status = b.status("studio");
    assert.equal(status.copies.length, 11);
    assert(!JSON.stringify(status).includes(key));
    for (const row of status.copies) {
      const bytes = b.act("studio", { op: "download", id: row.id }) as Buffer;
      assert.throws(() => b.act("apps", { op: "download", id: row.id }));
      assert.equal(
        "paused" in
          b.act("studio", { op: "check", file: bytes.toString("base64"), key }),
        true,
      );
    }
    const checked = b.status("studio").copies;
    assert.ok(checked.every((c) => c.verified));
    assert.deepEqual(
      checked.map((c) => ({ ...c, verified: null })),
      status.copies.map((c) => ({ ...c })),
    );
    b.act("studio", { op: "disable" });
    b.tick(now + 49 * day);
    assert.deepEqual(b.status("studio").copies, checked);
    assert(!l.db.prepare("SELECT * FROM backup_plan").get());
  }));
test("rotating the backup key preserves earlier copies and the active key drill", () =>
  fixture((b, l, key) => {
    const now = Date.UTC(2026, 0, 1, 12);
    const office = "studio";
    const oldExport = (
      b.act(office, { op: "export", key }, now) as Buffer
    ).toString("base64");
    b.act(office, { op: "check", file: oldExport, key }, now);
    b.act(office, { op: "enable", key }, now);
    const activeRecipient = () =>
      String(l.db.prepare("SELECT pub FROM backup_plan WHERE office=?").get(office)?.pub);
    const oldRecipient = activeRecipient();
    const oldLabel = b.status(office).plan?.keyLabel ?? "";
    assert.match(oldLabel, /^[a-f0-9]{16}$/);

    b.tick(now + day);
    const [oldCopy] = b.status(office).copies;
    assert.ok(oldCopy);
    assert.equal(oldCopy.keyLabel, oldLabel);
    const oldFile = (
      b.act(office, { op: "download", id: oldCopy.id }) as Buffer
    ).toString("base64");

    b.act(office, { op: "disable" }, now + day);
    const next = b.act(office, { op: "key" }) as {
      key: string;
      keyLabel: string;
    };
    assert.match(next.keyLabel, /^[a-f0-9]{16}$/);
    assert.notEqual(next.keyLabel, oldLabel);
    const newExport = (
      b.act(office, { op: "export", key: next.key }, now + day) as Buffer
    ).toString("base64");
    b.act(office, { op: "check", file: newExport, key: next.key }, now + day);
    b.act(office, { op: "enable", key: next.key }, now + day);
    const newRecipient = activeRecipient();
    b.tick(now + 2 * day);
    const before = b.status(office);
    assert.equal(before.plan?.keyLabel, next.keyLabel);
    assert.equal(before.drill?.keyLabel, next.keyLabel);
    assert.deepEqual(
      before.copies.map((copy) => copy.keyLabel).sort(),
      [oldLabel, next.keyLabel].sort(),
    );

    assert.throws(() =>
      b.act(office, { op: "check", file: oldFile, key: next.key }, now + 3 * day),
    );
    b.act(office, { op: "check", file: oldFile, key }, now + 3 * day);
    const after = b.status(office);
    const checkedOldCopy = after.copies.find((copy) => copy.id === oldCopy.id);
    assert.equal(checkedOldCopy?.keyLabel, oldLabel);
    assert.ok(checkedOldCopy?.verified);
    assert.deepEqual(after.drill, before.drill);
    assert.equal(after.plan?.keyLabel, next.keyLabel);

    const serialized = JSON.stringify(after);
    for (const secret of [key, next.key, oldRecipient, newRecipient]) {
      assert.ok(!serialized.includes(secret));
    }
    for (const recipient of [oldRecipient, newRecipient]) {
      const digest = createHash("sha256").update(recipient).digest("hex");
      assert.ok(!serialized.includes(digest));
    }
  }));
test("owner backup route requires authentication, company and same origin", async () => {
  const lab = new Lab(":memory:"),
    host = serve(lab, "fixture");
  host.listen(0, "127.0.0.1");
  await once(host, "listening");
  try {
    const a = host.address();
    assert(a && typeof a === "object");
    const origin = "http://127.0.0.1:" + a.port,
      url = origin + "/api/studio/backups";
    assert.equal((await fetch(url)).status, 401);
    const post = (site: string) =>
      fetch(url, {
        method: "POST",
        headers: {
          origin: site,
          authorization: "Bearer fixture",
          "content-type": "application/json",
        },
        body: JSON.stringify({ op: "key" }),
      });
    assert.equal((await post("https://wrong.invalid")).status, 403);
    assert.equal((await post(origin)).status, 200);
  } finally {
    await host.drain();
    lab.db.close();
  }
});

import { recoverOffline } from "../../../server/workspace/backup.ts";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

test("portable history binds the archive and filters withdrawals and expiry without the original office", async () => {
  const now = Date.now();
  const { key, copy, history, fingerprint } = await (async () => {
    const l = new Lab(":memory:"),
      host = serve(l, "fixture"),
      b = new Backups(l);
    try {
      const { key } = b.act("studio", { op: "key" }) as { key: string };
      const insert = l.db.prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)");
      for (const id of ["withdrawn", "kept", "short"])
        insert.run("studio", id, "source", "private " + id, "now");
      l.db
        .prepare("INSERT INTO knowledge_life(office,id,expires) VALUES(?,?,?)")
        .run("studio", "short", now + day);
      const copy = b.act("studio", { op: "export", key }, now) as Buffer;
      const file = copy.toString("base64");
      assert.throws(() => b.act("studio", { op: "history", file, key }, now));
      b.act("studio", { op: "check", file, key }, now);
      l.db.exec("DELETE FROM knowledge WHERE id='withdrawn'");
      const roster = JSON.parse(
        String(
          l.db
            .prepare("SELECT body FROM staff_rosters WHERE office='studio'")
            .get()?.body,
        ),
      );
      roster.employees[1].active = false;
      l.db
        .prepare("UPDATE staff_rosters SET body=? WHERE office='studio'")
        .run(JSON.stringify(roster));
      const proof = b.act("studio", { op: "history", file, key }, now) as {
        history: string;
        fingerprint: string;
      };
      return {
        key,
        copy,
        history: Buffer.from(proof.history, "base64"),
        fingerprint: proof.fingerprint,
      };
    } finally {
      await host.drain();
      l.db.close();
    }
  })();
  assert(!history.includes("private kept"));
  const recovered = recoverOffline(
    "studio",
    key,
    copy,
    history,
    fingerprint,
    now + 2 * day,
  );
  assert.equal(recovered.records.employees.length, 1);
  assert.equal(recovered.historyAgeMs, 2 * day);
  assert.equal(recovered.grants, 0);
  assert.equal(recovered.quarantined, true);
  assert.deepEqual(
    recovered.records.notes.map((n) => n.text),
    ["private kept"],
  );
  assert.throws(() =>
    recoverOffline("studio", key, copy, history, fingerprint, now - 1),
  );
  assert.throws(() => recoverOffline("apps", key, copy, history, fingerprint));
  assert.throws(() =>
    recoverOffline("studio", key, copy, history, "0".repeat(64)),
  );
  assert.throws(() =>
    recoverOffline("studio", key, copy.subarray(1), history, fingerprint),
  );
  assert.throws(() =>
    recoverOffline("studio", key, copy, history.subarray(1), fingerprint),
  );
  const dir = mkdtempSync(join(tmpdir(), "cos-private-drill-"));
  try {
    for (const [name, bytes] of Object.entries({ copy, history, key }))
      writeFileSync(join(dir, name), bytes, { mode: 0o600 });
    const cli = (...args: string[]) =>
      spawnSync(
        process.execPath,
        [
          "--import",
          import.meta.resolve("tsx"),
          resolve("server/portableRecovery.ts"),
          "studio",
          "copy",
          "history",
          "key",
          fingerprint,
          ...args,
        ],
        { cwd: dir, encoding: "utf8", env: { HOME: dir, PATH: "" } },
      );
    const check = cli();
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /Later deletions/);
    assert.doesNotMatch(check.stdout, /private kept/);
    const save = () => cli("--plaintext-review", "data.json");
    assert.equal(save().status, 0);
    assert.equal(save().status, 1);
    const file = join(dir, "data.json");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.match(readFileSync(file, "utf8"), /private kept/);
    assert.doesNotMatch(readFileSync(file, "utf8"), /private withdrawn/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("daily backup gaps survive catch-up, retention and restart without leaking into another office", () =>
  fixture((b, l, key) => {
    const now = Date.now();
    const file = (
      b.act("studio", { op: "export", key }, now) as Buffer
    ).toString("base64");
    b.act("studio", { op: "check", file, key }, now);
    b.act("studio", { op: "enable", key }, now);
    l.db.exec("DROP TABLE backup_gap");
    b = new Backups(l);
    b.tick(now + day - 1);
    assert.equal(b.status("studio").gap, undefined);
    const due = now + 2 * day - 1;
    b.tick(due + 2 * day, () => true);
    assert.equal(b.status("studio").gap, undefined);
    const resumed = due + 2 * day;
    b.tick(resumed);
    const current = b.status("studio");
    assert.deepEqual({ ...current.gap }, { due, resumed, missed: 2 });
    assert.equal(current.copies.length, 2);
    assert.equal(current.copies[0].verified, null);
    const bytes = b.act("studio", {
      op: "download",
      id: current.copies[0].id,
    }) as Buffer;
    b.act(
      "studio",
      { op: "check", key, file: bytes.toString("base64") },
      resumed + 1,
    );
    assert.equal(b.status("studio").copies[0].verified, resumed + 1);
    assert.equal(b.status("studio").copies[1].verified, null);
    for (let i = 1; i <= 42; i++) b.tick(resumed + i * day);
    b.act("studio", { op: "disable" });
    b.act("studio", { op: "enable", key }, resumed + 43 * day);
    const reopened = new Backups(l);
    assert.deepEqual(reopened.status("studio").gap, current.gap);
    assert.equal(reopened.status("apps").gap, undefined);
  }));
