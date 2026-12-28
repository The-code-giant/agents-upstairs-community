import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { discover, discoverForReport } from "../extensions/discover";

// Read only matching package metadata. Never run an executable from PATH.
function packageVersion(bin: string, file: string): string | null {
  try {
    const target = realpathSync(bin);
    if (basename(dirname(target)) !== "bin") return null;
    const directory = dirname(dirname(target));
    const manifest = join(directory, "package.json");
    const info = lstatSync(manifest);
    if (!info.isFile() || info.size > 64 * 1024) return null;
    const pkg = JSON.parse(readFileSync(manifest, "utf8"));
    const entry = typeof pkg.bin === "string" && pkg.name === file ? pkg.bin : pkg.bin?.[file];
    if (typeof entry !== "string" || resolve(directory, entry) !== target) return null;
    const version = pkg.version;
    return typeof version === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)
      ? version
      : null;
  } catch {
    return null;
  }
}

const path = process.env.PATH ?? "";
if (process.argv.includes("--json")) {
  const providers = discoverForReport(path).map(({ name, file, bin }) => ({
    name,
    installed: Boolean(bin),
    enabled: false,
    version: bin ? packageVersion(bin, file) : null,
  }));
  console.log(JSON.stringify(providers));
} else {
  console.table(discover(path));
  console.log(
    "Local executable discovery only. Account access, quota and billing are unverified.",
  );
}
