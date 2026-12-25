import { DatabaseSync } from "node:sqlite";
import {
  openSync,
  unlinkSync,
  fstatSync,
  closeSync,
  lstatSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { resolve } from "node:path";
import {
  register,
  respond,
  recoverReply,
  identity,
} from "../server/runtime/verifierProtocol.ts";
process.umask(0o077);
const [mode, state, host, office, path] = process.argv.slice(2);
let created: { location: string; dev: number; ino: number } | undefined;
try {
  if (!state || !["init", "respond", "recover"].includes(mode)) throw Error();
  const location = resolve(state);
  if (mode === "init") {
    const fd = openSync(location, "wx", 0o600);
    try {
      const { dev, ino } = fstatSync(fd);
      created = { location, dev, ino };
    } finally {
      closeSync(fd);
    }
  }
  const stat = lstatSync(location);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    realpathSync(location) !== location ||
    (stat.mode & 0o077) !== 0
  )
    throw Error();
  const db = new DatabaseSync(location, { readOnly: mode === "recover" });
  try {
    const out =
      mode === "init"
        ? register(db, host, office, path)
        : (mode === "recover" ? recoverReply : respond)(
            db,
            JSON.parse(readFileSync(0, "utf8")),
          );
    if (mode === "init")
      console.error("Registration fingerprint", identity(out));
    console.log(JSON.stringify(out));
  } finally {
    db.close();
  }
} catch {
  if (created) {
    try {
      const st = lstatSync(created.location);
      if (st.dev === created.dev && st.ino === created.ino && st.isFile())
        unlinkSync(created.location);
    } catch {
      console.error("Check the private state path before retrying.");
    }
  }
  console.error(
    mode === "recover"
      ? "No matching reply. Use the latest request and original private state. If the reply is unavailable, replace the request in Runner."
      : "Verifier refused. Use init NEW_STATE HOST_KEY OFFICE ABSOLUTE_FILE or respond STATE with a fresh request on stdin. Keep the private state file local.",
  );
  process.exitCode = 1;
}
