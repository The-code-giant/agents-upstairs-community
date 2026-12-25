import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

export type Files = Map<string, Uint8Array>;
const asset = /^assets\/[\w-]+-[\w-]{8}\.(?:js|css|png)$/;
const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

// Keep this contract in sync with the host's static route. Follow references
// from the exact HTML bytes being packaged, never enumerate old build files.
export function activeFiles(
  read: (name: string) => Uint8Array | undefined,
): Files {
  const result: Files = new Map();
  const pending = new Set(["index.html"]);
  for (const name of pending) {
    if (name !== "index.html" && !asset.test(name))
      throw Error("Unsupported asset path: " + name);
    const data = read(name);
    if (!data?.length) throw Error("Missing build output: " + name);
    result.set(name, data);
    if (name.endsWith(".png")) continue;
    const text = new TextDecoder("utf8", { fatal: true }).decode(data);
    if (name === "index.html") {
      if (
        !/<script\b[^>]*\bsrc="\/assets\/[\w-]+\.js"/.test(text) ||
        !/<link\b[^>]*\bhref="\/assets\/[\w-]+\.css"/.test(text)
      )
        throw Error("Missing application entry points");
      for (const [, ref] of text.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)) {
        if (!ref.startsWith("/assets/")) throw Error("Unsupported entry point");
        pending.add(ref.slice(1));
      }
    }
    for (const [, path] of text.matchAll(/\/(assets\/[^"'\s)`?#]+)/g))
      if (/\.(js|png|css)$/.test(path)) pending.add(path);
    for (const [, path] of text.matchAll(
      /(?:from\s*|import\s*\(\s*|url\(\s*)["']?\.\/([\w-]+\.(?:png|js|css))/g,
    ))
      pending.add("assets/" + path);
  }
  return result;
}

export function desktopFiles() {
  for (const dir of ["dist", "dist/assets"])
    if (!lstatSync(dir).isDirectory()) throw Error("Expected " + dir);
  return activeFiles((name) => {
    const file = "dist/" + name;
    if (!lstatSync(file).isFile())
      throw Error("Expected regular file: " + file);
    return readFileSync(file);
  });
}

type Store = {
  read: (name: string) => Uint8Array | undefined;
  replace: (name: string, data: Uint8Array) => void;
  expire: (name: string) => void;
};

// Serialise publishers, including cleanup. Only retire files this builder
// wrote and whose bytes still match. A crash can leave orphans, never a
// reference to an uncommitted asset in the active page.
export function publish(
  db: DatabaseSync,
  files: Files,
  store: Store,
  now = Date.now(),
) {
  const current = activeFiles((name) => files.get(name));
  if (current.size !== files.size)
    throw Error("Unreferenced or unsupported build output");
  db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS built (path TEXT PRIMARY KEY, sha TEXT NOT NULL, retired INTEGER)",
    );
    const remember = db.prepare(
      "INSERT OR REPLACE INTO built VALUES(?,?,NULL)",
    );
    db.prepare("UPDATE built SET retired=? WHERE retired IS NULL").run(now);
    for (const [name, bytes] of current) {
      if (name === "index.html") continue;
      const old = store.read(name);
      const hash = digest(bytes);
      if (old && digest(old) !== hash) throw Error("Asset collision: " + name);
      if (!old) store.replace(name, bytes);
      remember.run(name, hash);
    }
    const html = current.get("index.html")!;
    const previous = store.read("index.html");

    const forget = db.prepare("DELETE FROM built WHERE path=?");
    // Skip retirement after a crash if the old shell still needs an asset.
    let protectedFiles: Files | undefined;
    if (previous) {
      try {
        protectedFiles = activeFiles(store.read);
      } catch {
        /* permit repair of incomplete output */
      }
    }
    for (const row of db
      .prepare("SELECT path,sha FROM built WHERE retired<=?")
      .all(now - 86400000)) {
      const path = String(row.path);
      if (!asset.test(path) || current.has(path) || !protectedFiles) continue;
      if (protectedFiles.has(path)) {
        db.prepare("UPDATE built SET retired=? WHERE path=?").run(now, path);
        continue;
      }
      const old = store.read(path);
      if (old && digest(old) === row.sha) store.expire(path);
      forget.run(path);
    }
    if (!previous || digest(previous) !== digest(html))
      store.replace("index.html", html);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
