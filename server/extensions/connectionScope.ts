import { cleanEnv } from "../runtime/cli.ts";
import { createHash } from "node:crypto";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

// Revision of the subscription-only, no-tools draft contract. Bump when its
// restrictions, authorization or evidence semantics change.
const policy = "codex-subscription-read-only-v1";
function executable() {
  for (const root of (cleanEnv().PATH ?? "").split(delimiter)) {
    if (!isAbsolute(root)) continue;
    const file = join(root, "codex");
    try {
      accessSync(file, constants.X_OK);
      const stat = statSync(file, { bigint: true });
      if (stat.isFile())
        return [file, stat.dev, stat.ino, stat.size, stat.mtimeNs].map(String);
    } catch {}
  }
  return null;
}
export function connectionScope(account: string, simulated: boolean) {
  return createHash("sha256")
    .update(
      JSON.stringify([policy, account, simulated ? "practice" : executable()]),
    )
    .digest("hex");
}
export const changedConnection =
  "This brief belongs to a different or unverified connection. Restore the original setup or prepare a new brief here.";
