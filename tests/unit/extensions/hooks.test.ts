import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Lab } from "../../../server/lab.ts";
import { upgrade, rollbackSchema, updateStatus } from "../../../server/workspace/upgrade.ts";
import { mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { signPlugin, starter, inspectPlugin } from "../../../sdk/extensions/hooks.ts";
import { Holds } from "../../../server/workspace/holds.ts";
import { ReceiptHooks } from "../../../server/extensions/receiptHooks.ts";

function setup(file = ":memory:", withRecovery = false) {
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE IF NOT EXISTS projects(office TEXT,id TEXT,revision INTEGER,body TEXT,PRIMARY KEY(office,id))",
  );
  let held = false;
  if (withRecovery) db.exec("CREATE TABLE IF NOT EXISTS work(office TEXT,body TEXT)");
  const holds = withRecovery ? new Holds(db) : undefined;
  const hooks = new ReceiptHooks(
    db,
    (office) => holds ? holds.state(office).held : held,
    holds?.recovery,
  );
  const item = () => hooks.list("studio").items[0];
  const install = (file: unknown = "starter") => {
    const { publisher, digest } = hooks.preview(file);
    hooks.act("studio", { op: "install", file, publisher, digest });
  };
  const op = (op: string) =>
    hooks.act("studio", { op, generation: item().generation });
  function accept(office = "studio") {
    const id = randomUUID();
    db.prepare("INSERT INTO projects VALUES(?,?,1,?)").run(
      office,
      id,
      JSON.stringify({ state: "Ready" }),
    );
    db.prepare(
      "UPDATE projects SET body=?,revision=2 WHERE office=? AND id=?",
    ).run(
      JSON.stringify({
        state: "Complete",
        private: "no transfer",
        approval: { at: 122, scope: "internal", revision: 1 },
      }),
      office,
      id,
    );
    return id;
  }
  return {
    db,
    hooks,
    holds,
    item,
    install,
    op,
    accept,
    pause: (value: boolean) => (held = value),
  };
}
test("signed filters are presentation only and cannot change facts, scope or action", () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const doc = signPlugin({ ...starter, id: "custom-journal" }, privateKey);
  const { install, item, hooks, db, op, accept } = setup();
  for (const extra of [
    { total: 100 },
    { approval: "accepted" },
    { accent: "url(x)" },
    { network: true },
  ]) {
    assert.throws(() =>
      signPlugin(
        { ...doc.spec, filter: { ...doc.spec.filter, ...extra } },
        privateKey,
      ),
    );
  }
  assert.throws(() =>
    inspectPlugin({ ...doc, spec: { ...doc.spec, title: "Edited" } }),
  );
  assert.throws(() => inspectPlugin({ ...doc, script: "x" }));
  assert.throws(() =>
    hooks.act("studio", {
      op: "install",
      file: doc,
      digest: hooks.preview(doc).digest,
      publisher: "Built in",
    }),
  );
  install(doc);
  assert.throws(() => install(doc));
  accept();
  op("enable");
  accept("cloud");
  const id = accept();
  hooks.drain();
  hooks.drain();
  assert.equal(item().total, 1);
  assert.equal(item().recent[0].project, id);
  assert.equal(JSON.stringify(item()).includes("no transfer"), false);
  assert.deepEqual(hooks.list("cloud").items, []);
  db.close();
});
test("approval survives restart and delivery failure, retries converge once", () => {
  const file = join(tmpdir(), randomUUID() + ".db");
  try {
    const s = setup(file);
    s.install();
    s.op("enable");
    s.db.exec("BEGIN");
    s.accept();
    s.db.exec("ROLLBACK");
    assert.equal(s.item().pending, 0);
    const id = s.accept();
    s.db.close();
    const { db, hooks, item, op, pause } = setup(file);
    pause(true);
    hooks.drain();
    assert.equal(item().pending, 1);
    pause(false);
    db.exec(
      "CREATE TRIGGER fail BEFORE UPDATE ON receipt_events WHEN NEW.state='delivered' BEGIN SELECT raise(ABORT,'offline');END",
    );
    hooks.drain();
    assert.equal(item().failed, 1);
    assert.equal(
      db
        .prepare(
          "SELECT json_extract(body,'$.state') state FROM projects WHERE id=?",
        )
        .get(id)?.state,
      "Complete",
    );
    db.exec("DROP TRIGGER fail");
    op("retry");
    op("retry");
    hooks.drain();
    assert.equal(item().total, 1);
    op("remove");
    assert.equal(item(), undefined);
    assert.equal(db.prepare("SELECT count(*) n FROM projects").get()?.n, 1);
    db.close();
  } finally {
    unlinkSync(file);
  }
});
test("old grant cannot replay or affect another office after revocation", () => {
  const { hooks, db, op, item, install, accept } = setup();
  install();
  op("enable");
  accept();
  const generation = item().generation;
  assert.throws(() => hooks.act("cloud", { op: "remove", generation }));
  op("disable");
  op("enable");
  assert.throws(() => hooks.act("studio", { op: "retry", generation }));
  hooks.drain();
  assert.equal(item().total, 0);
  accept();
  db.exec("UPDATE receipt_plugins SET digest='invalid'");
  hooks.drain();
  assert.equal(item().failed, 1);
  assert.equal(item().info, undefined);
  assert.throws(() => op("retry"));
  op("remove");
  db.close();
});

test("emergency recovery releases individual journal events past the first batch", () => {
  const file = join(tmpdir(),randomUUID() + ".db");
  const { db, hooks, holds, install, op, accept, item } = setup(file, true);
  assert(holds);
  const office = "studio";
  const stop = (scope: string) => {
    holds.change(scope, true, holds.current(scope).revision, "emergency");
    holds.change(scope, true, holds.current(scope).revision, "review");
  };
  const check = (scope: string) => {
    const { held, revision } = holds.current(scope);
    holds.change(scope, held, revision, "check");
    const view = holds.recovery.view(scope, revision, held);
    assert(view?.receipt);
    const { token } = view.receipt;
    return {
      keys: view.items.filter((row) => row.kind === "journal").map((row) => row.key),
      release: (keys: string[]) =>
        holds.change(scope, false, revision, "release", token, keys),
    };
  };
  try {
    install();
    op("enable");
    const projects = Array.from({ length: 32 }, () => accept());
    stop(office);
    stop("*");
    const legacy = createHash("sha256")
      .update(JSON.stringify([office, "journal", office]))
      .digest("hex");
    db.prepare("INSERT INTO recovery_deferred VALUES(?,?,'journal',?)")
      .run(office, office, legacy);

    const stale = check(office);
    projects.push(accept());
    assert.throws(() => stale.release(stale.keys), /fresh check/);
    assert.equal(item().deferred, 33);
    const local = check(office);
    assert.equal(new Set(local.keys).size, projects.length);
    assert(!local.keys.includes(legacy));
    assert.throws(() => local.release([legacy]), /Invalid selection/);
    local.release([]);

    const global = check("*");
    assert.deepEqual(global.keys, local.keys);
    global.release(global.keys);
    hooks.drain();
    assert.equal(item().total, 0);

    const finalKey = local.keys.at(-1)!;
    check(office).release([finalKey]);
    hooks.drain();
    assert.equal(item().pending, 32);
    assert.equal(item().deferred, 32);
    assert.deepEqual(item().recent.map((event) => event.project), [projects.at(-1)]);

    const remaining = check(office);
    assert.equal(remaining.keys.length, 32);
    assert(!remaining.keys.includes(finalKey));
    remaining.release([local.keys[0]]);
    hooks.drain();
    assert.equal(item().pending, 31);
    assert.equal(item().total, 2);
    assert(item().recent.some((event) => event.project === projects[0]));
    db.close();
    const reopened = setup(file, true);
    try {
      reopened.hooks.drain();
      assert.equal(reopened.item().deferred,31);
      assert.equal(reopened.item().total,2);
      const next = reopened.accept();
      reopened.hooks.drain();
      assert.equal(reopened.item().total,3);
      assert.equal(reopened.item().deferred,31);
      assert(reopened.item().recent.some(event => event.project === next));
    } finally {
      reopened.db.close();
    }
  } finally {
    if (db.isOpen) db.close();
    unlinkSync(file);
  }
});

test("empty legacy journal hold stays selectable until retired and rejects stale release", () => {
  const { db, hooks, holds, install, op, accept, item } = setup(":memory:", true);
  assert(holds);
  const office = "studio";
  const legacy = createHash("sha256")
    .update(JSON.stringify([office, "journal", office]))
    .digest("hex");
  const stop = (scope: string) => {
    holds.change(scope, true, holds.current(scope).revision, "emergency");
    holds.change(scope, true, holds.current(scope).revision, "review");
  };
  const check = (scope: string) => {
    const { held, revision } = holds.current(scope);
    holds.change(scope, held, revision, "check");
    const view = holds.recovery.view(scope, revision, held);
    assert(view?.receipt);
    const { token } = view.receipt;
    return {
      items: view.items.filter((row) => row.kind === "journal"),
      keys: view.items.filter((row) => row.kind === "journal").map((row) => row.key),
      release: (keys: string[]) =>
        holds.change(scope, false, revision, "release", token, keys),
    };
  };
  try {
    install();
    op("enable");
    accept();
    stop(office);
    db.prepare("INSERT INTO recovery_deferred VALUES(?,?,'journal',?)").run(
      office,
      office,
      legacy,
    );
    op("disable");
    assert.equal(item().pending, 0);

    const duringStop = check(office);
    assert.deepEqual(duringStop.keys, [legacy]);
    assert.match(duringStop.items[0].label, /legacy journal hold/i);
    assert.match(duringStop.items[0].label, /studio/i);
    assert.match(duringStop.items[0].label, /no pending/i);
    duringStop.release([]);

    const afterStop = holds.current(office);
    assert.equal(afterStop.held, false);
    const persisted = holds.recovery.view(office, afterStop.revision, false);
    assert(persisted);
    assert.deepEqual(
      persisted.items.filter((row) => row.kind === "journal").map((row) => row.key),
      [legacy],
    );

    op("enable");
    const staleEmpty = check(office);
    assert.deepEqual(staleEmpty.keys, [legacy]);
    assert.throws(() => staleEmpty.release([]), /fresh check/);

    accept();
    hooks.drain();
    assert.equal(item().pending, 1);
    assert.equal(item().deferred, 1);
    assert.equal(item().total, 0);
    assert.throws(() => staleEmpty.release([legacy]), /fresh check/);

    const converted = check(office);
    assert.equal(converted.keys.length, 1);
    assert(!converted.keys.includes(legacy));
    assert.throws(() => converted.release([legacy]), /Invalid selection/);

    op("disable");
    op("enable");
    assert.equal(item().pending, 0);
    assert.throws(() => converted.release(converted.keys), /fresh check/);

    const retire = check(office);
    assert.deepEqual(retire.keys, [legacy]);
    retire.release([legacy]);
    assert.equal(
      holds.recovery.view(office, holds.current(office).revision, false),
      undefined,
    );

    const next = accept();
    hooks.drain();
    assert.equal(item().pending, 0);
    assert.equal(item().deferred, 0);
    assert.equal(item().total, 1);
    assert.deepEqual(item().recent.map((event) => event.project), [next]);
  } finally {
    if (db.isOpen) db.close();
  }
});

test("overlapping office and global legacy journal holds stay enforced independently", () => {
  const { db, hooks, holds, install, op, accept, item } = setup(":memory:", true);
  assert(holds);
  const office = "studio";
  const legacy = createHash("sha256")
    .update(JSON.stringify([office, "journal", office]))
    .digest("hex");
  const stop = (scope: string) => {
    holds.change(scope, true, holds.current(scope).revision, "emergency");
    holds.change(scope, true, holds.current(scope).revision, "review");
  };
  const check = (scope: string) => {
    const { held, revision } = holds.current(scope);
    holds.change(scope, held, revision, "check");
    const view = holds.recovery.view(scope, revision, held);
    assert(view?.receipt);
    const { token } = view.receipt;
    return {
      keys: view.items.filter((row) => row.kind === "journal").map((row) => row.key),
      release: (keys: string[]) =>
        holds.change(scope, false, revision, "release", token, keys),
    };
  };
  try {
    install();
    op("enable");
    stop(office);
    stop("*");
    db.prepare("INSERT INTO recovery_deferred VALUES(?,?,'journal',?)").run(
      office,
      office,
      legacy,
    );
    db.prepare("INSERT INTO recovery_deferred VALUES(?,?,'journal',?)").run(
      "*",
      office,
      legacy,
    );

    check(office).release([]);
    check("*").release([]);

    // Retiring the empty office legacy hold leaves the global legacy hold active.
    check(office).release([legacy]);
    assert.equal(
      holds.recovery.view(office, holds.current(office).revision, false),
      undefined,
    );
    const staleGlobal = check("*");
    assert.deepEqual(staleGlobal.keys, [legacy]);

    const p1 = accept();
    hooks.drain();
    assert.equal(item().pending, 1);
    assert.equal(item().deferred, 1);
    assert.equal(item().total, 0);
    assert.throws(() => staleGlobal.release([legacy]), /fresh check/);

    // Re-add office legacy hold alongside global legacy hold while pending events exist.
    const p2 = accept();
    db.prepare("INSERT INTO recovery_deferred VALUES(?,?,'journal',?)").run(
      office,
      office,
      legacy,
    );
    hooks.drain();
    assert.equal(item().pending, 2);
    assert.equal(item().deferred, 2);
    assert.equal(item().total, 0);

    const local = check(office);
    assert.equal(local.keys.length, 2);
    assert(!local.keys.includes(legacy));
    local.release(local.keys);
    assert.equal(
      holds.recovery.view(office, holds.current(office).revision, false),
      undefined,
    );

    // Global legacy hold still blocks existing and newly arriving events.
    const p3 = accept();
    hooks.drain();
    assert.equal(item().pending, 3);
    assert.equal(item().deferred, 3);
    assert.equal(item().total, 0);

    const global = check("*");
    assert.equal(global.keys.length, 3);
    assert(!global.keys.includes(legacy));
    global.release([global.keys[0]]);
    hooks.drain();
    assert.equal(item().total, 1);
    assert.equal(item().pending, 2);
    assert.equal(item().deferred, 2);
    assert.deepEqual(item().recent.map((event) => event.project), [p1]);

    // With both legacy holds retired, new events deliver immediately while deferred rows remain held.
    const p4 = accept();
    hooks.drain();
    assert.equal(item().total, 2);
    assert.equal(item().pending, 2);
    assert.equal(item().deferred, 2);
    assert(item().recent.some((event) => event.project === p4));

    const rest = check("*");
    assert.equal(rest.keys.length, 2);
    rest.release(rest.keys);
    hooks.drain();
    assert.equal(item().total, 4);
    assert.equal(item().pending, 0);
    assert.equal(item().deferred, 0);
    assert(item().recent.some((event) => event.project === p2));
    assert(item().recent.some((event) => event.project === p3));
  } finally {
    if (db.isOpen) db.close();
  }
});

test("journal delivery still needs both releases after upgrade and rollback", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "journal-maintenance-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "office.sqlite");
  new Lab(file, false).db.close();
  const before = setup(file, true);
  function release(holds: Holds, scope: string, include: boolean) {
    const { held, revision } = holds.current(scope);
    holds.change(scope, held, revision, "check");
    const view = holds.recovery.view(scope, revision, held);
    assert(view?.receipt);
    const entries = view.items.filter((row) => row.kind === "journal");
    assert.equal(entries.length, 1);
    holds.change(scope, false, revision, "release", view.receipt.token,
      include ? [entries[0].key] : []);
  }
  let project: string;
  try {
    before.install();
    before.op("enable");
    project = before.accept();
    const holds = before.holds!;
    for (const scope of ["studio", "*"]) {
      holds.change(scope, true, holds.current(scope).revision, "emergency");
      holds.change(scope, true, holds.current(scope).revision, "review");
      release(holds, scope, false);
    }
    holds.change("*", true, holds.current("*").revision);
  } finally {
    before.db.close();
  }

  await upgrade(file, true);
  await rollbackSchema(file, true);
  assert.equal(updateStatus(file).paused, true);
  const after = setup(file, true);
  try {
    const holds = after.holds!;
    holds.change("*", false, holds.current("*").revision);
    after.hooks.drain();
    assert.equal(after.item().deferred, 1);
    release(holds, "*", true);
    after.hooks.drain();
    assert.equal(after.item().total, 0);
    assert.equal(after.item().deferred, 1);
    release(holds, "studio", true);
    after.hooks.drain();
    after.hooks.drain();
    assert.equal(after.item().total, 1);
    assert.equal(after.item().recent[0].project, project);
  } finally {
    after.db.close();
  }
  assert.equal(updateStatus(file).journalHolds, undefined);
});
