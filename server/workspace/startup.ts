import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import {
  accessSync,
  constants,
  statfsSync,
  lstatSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

export function requirements(version: string, free: bigint) {
  const [major, minor] = version.split(".").map(Number);
  if (!(major >= 24 || (major === 22 && minor >= 23)))
    throw Error("Use Node 22.23 or a compatible Node 24 or newer.");
  if (free < 64n * 1024n * 1024n)
    throw Error(
      "Free at least 64 MB on the workspace disk before starting Agents Upstairs.",
    );
}
function location(root: string) {
  const st = lstatSync(root, { throwIfNoEntry: false });
  if (st && !st.isDirectory())
    throw Error(
      "The workspace folder must be a local directory, not a link or file.",
    );
  const folder = st ? root : dirname(root);
  try {
    accessSync(folder, constants.W_OK | constants.R_OK | constants.X_OK);
  } catch {
    throw Error("Choose a readable, writable workspace folder and retry.");
  }
  const disk = statfsSync(folder, { bigint: true });
  requirements(process.versions.node, disk.bavail * disk.bsize);
  return !!st;
}
function parsePort(value: string) {
  const n = Number(value);
  if (
    !/^(0|[1-9][0-9]{0,4})$/.test(value) ||
    n > 65535 ||
    (n > 0 && n < 1024) ||
    n === 4318
  )
    throw Error(
      "Use PORT=0 for a free port or choose 1024–65535. Port 4318 is reserved for the separate sample preview.",
    );
  return n;
}
async function bind(port: number) {
  const listener = createServer();
  return new Promise<typeof listener>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(port, "127.0.0.1", () => {
      listener.off("error", reject);
      resolve(listener);
    });
  });
}
export function savePrivate(
  root: string,
  name: "remember-browser" | "browser-port" | "owner-key" | "temporary-owner-key",
  value: string,
) {
  const temp = join(root, ".install-" + randomUUID());
  writeFileSync(temp, value, { mode: 0o600, flag: "wx" });
  try {
    renameSync(temp, join(root, name));
  } catch (e) {
    unlinkSync(temp);
    throw e;
  }
}
// Only a standalone host creates this proof. It is independent of the temporary owner key.
export function browserRegistration(root: string) {
  let proof = randomBytes(32).toString("base64url");
  savePrivate(root, "remember-browser", proof);
  function clear() {
    if (!proof) return;
    proof = "";
    try { unlinkSync(join(root, "remember-browser")); } catch { /* Already invalid. */ }
  }
  return {
    available: () => !!proof,
    clear,
    consume(value: unknown) {
      if (!proof || typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value) ||
          !timingSafeEqual(Buffer.from(value), Buffer.from(proof))) return false;
      clear();
      return true;
    },
  };
}
export async function reserveLocal(root: string, requested?: string) {
  const exists = location(root);
  let preferred = 0;
  if (requested !== undefined) preferred = parsePort(requested);
  else if (exists) {
    const file = join(root, "browser-port");
    const st = lstatSync(file, { throwIfNoEntry: false });
    if (st) {
      if (!st.isFile() || st.size > 8)
        throw Error(
          "Invalid saved browser port. Start with PORT=0 to replace it.",
        );
      preferred = parsePort(readFileSync(file, "utf8").trim());
    }
  }
  const server = await bind(preferred).catch((err) => {
    if (err.code !== "EADDRINUSE") throw err;
    if (requested !== undefined)
      throw Error(
        "That port is already in use. Leave the other application running and retry with PORT=0.",
      );
    return bind(0);
  });
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw Error("No loopback address");
    const port = parsePort(String(address.port));
    if (!exists) mkdirSync(root, { mode: 0o700, recursive: true });
    return { server, port, moved: preferred !== 0 && preferred !== port };
  } catch (e) {
    server.close();
    throw e;
  }
}

// Call under the host lock, before migrations, service creation or key rotation.
export function readDurablePause(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile())
    throw Error("Choose the original local workspace database.");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const control = db
      .prepare(
        "SELECT type FROM sqlite_master WHERE name='duty_control' COLLATE NOCASE",
      )
      .get();
    if (!control) return false;
    if (control.type === "table") {
      const rows = db
        .prepare("SELECT id,paused FROM duty_control LIMIT 2")
        .all();
      if (
        rows.length === 1 &&
        rows[0].id === 1 &&
        (rows[0].paused === 0 || rows[0].paused === 1)
      )
        return rows[0].paused === 1;
    }
    throw Error(
      "Cannot verify the saved workspace pause. Check the workspace backup before restarting.",
    );
  } finally {
    db.close();
  }
}
