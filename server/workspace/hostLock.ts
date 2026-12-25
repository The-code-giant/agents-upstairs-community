import { DatabaseSync } from "node:sqlite";
// A separate lock database keeps normal data reads available during the host lifetime.
// SQLite releases the OS lock even if the process crashes.
export function acquireHost(path: string) {
  const db = new DatabaseSync(path + ".host.sqlite");
  try {
    db.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");
    return () => db.close();
  } catch {
    db.close();
    throw Error(
      "This workspace already has a host or its lock is unavailable. Use the running host or quit it before reopening.",
    );
  }
}
