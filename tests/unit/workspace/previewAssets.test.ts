import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { activeFiles, publish, type Files } from "../../../server/previewAssets";

function bundle(version: string): Files {
  const js = "assets/index-" + version + ".js";
  return new Map([
    [
      "index.html",
      Buffer.from(
        '<script src="/' +
          js +
          '"></script><link href="/assets/index-css12345.css">',
      ),
    ],
    [
      js,
      Buffer.from(
        'const prefix="/assets/index-", art="/assets/office-image012.png"',
      ),
    ],
    [
      "assets/index-css12345.css",
      Buffer.from("body{background:url(/assets/office-image012.png)}"),
    ],
    ["assets/office-image012.png", Buffer.from("image")],
  ]);
}
function lab() {
  const db = new DatabaseSync(":memory:");
  const disk: Files = new Map();
  const events: string[] = [];
  const store = {
    read: (n: string) => disk.get(n),
    replace: (n: string, data: Uint8Array) => {
      events.push(n);
      disk.set(n, data);
    },
    expire: (n: string) => {
      disk.delete(n);
    },
  };
  const initial = bundle("initial0");
  publish(db, initial, store, 0);
  events.length = 0;
  return { db, store, disk, initial, events };
}

test("A failed build or interrupted shell switch leaves the original preview readable", () => {
  const { db, store, initial, events } = lab();
  try {
    const replacement = bundle("replaced");
    for (const key of [
      "index.html",
      "assets/index-replaced.js",
      "assets/index-css12345.css",
      "assets/office-image012.png",
    ]) {
      const incomplete = new Map(replacement);
      incomplete.delete(key);
      assert.throws(() => publish(db, incomplete, store), /Missing/);
    }
    const collision = new Map(replacement);
    collision.set("assets/index-css12345.css", Buffer.from("different bytes"));
    assert.throws(() => publish(db, collision, store), /collision/);
    assert(!events.includes("index.html"));
    assert.throws(
      () =>
        publish(db, replacement, {
          ...store,
          replace(n, b) {
            if (n === "index.html") throw Error("disk full");
            store.replace(n, b);
          },
        }),
      /disk full/,
    );
    assert.deepEqual(activeFiles(store.read), initial);
    publish(db, replacement, store);
    assert.deepEqual(activeFiles(store.read), replacement);
  } finally {
    db.close();
  }
});

test("An in-flight page keeps its assets, desktop reads only current files and cleanup respects ownership", () => {
  const { db, disk, initial, store, events } = lab();
  try {
    const next = bundle("next0000");
    const third = bundle("third000");
    const foreign = "assets/local-unowned0.js";
    disk.set(foreign, Buffer.from("unowned"));
    publish(db, next, store, 1000);
    assert.deepEqual(events, ["assets/index-next0000.js", "index.html"]);
    for (const [name, data] of initial)
      if (name !== "index.html") assert.deepEqual(disk.get(name), data);
    assert.deepEqual(activeFiles(store.read), next);
    publish(db, third, store, 2000);
    disk.set("assets/index-next0000.js", Buffer.from("manually changed"));
    publish(db, third, store, 86400999);
    assert(disk.has("assets/index-initial0.js"));
    publish(db, third, store, 86402000);
    assert(!disk.has("assets/index-initial0.js"));
    assert(disk.has(foreign) && disk.has("assets/index-next0000.js"));
    assert.deepEqual(activeFiles(store.read), third);
  } finally {
    db.close();
  }
});

test("Outputs cannot escape the preview folder or introduce unused desktop files", () => {
  const { db, store, initial, events } = lab();
  try {
    for (const ref of [
      "../secret",
      "/assets/../private.js",
      "https://example.invalid/foreign.js",
    ]) {
      const bad = bundle("next0000");
      bad.set(
        "index.html",
        Buffer.from(
          String(bad.get("index.html")) + '<script src="' + ref + '"></script>',
        ),
      );
      assert.throws(() => publish(db, bad, store), /Unsupported/);
    }
    const unused = bundle("extra000");
    unused.set("assets/stale-leftover.js", Buffer.from("unused"));
    assert.throws(() => publish(db, unused, store), /Unreferenced/);
    assert.equal(events.length, 0);
    assert.deepEqual(activeFiles(store.read), initial);
  } finally {
    db.close();
  }
});
