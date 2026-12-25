import {
  openSync,
  readFileSync,
  fstatSync,
  closeSync,
  writeFileSync,
  constants,
} from "node:fs";
import { recoverOffline } from "./workspace/backup.ts";

function read(path: string, limit: number) {
  const file = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const meta = fstatSync(file);
    if (!meta.isFile() || meta.size > limit) throw Error();
    return readFileSync(file);
  } finally {
    closeSync(file);
  }
}

try {
  const [office, archive, checkpoint, key, fingerprint, flag, path, ...extra] =
    process.argv.slice(2);
  if (
    !fingerprint ||
    extra.length ||
    (flag !== undefined && (flag !== "--plaintext-review" || !path))
  )
    throw Error();
  const max = 32 * 1024 * 1024 + 80;
  const { records, ...report } = recoverOffline(
    office,
    read(key, 256).toString().trim(),
    read(archive, max),
    read(checkpoint, max),
    fingerprint,
  );
  console.log("Quarantined · No permissions restored · No tasks started");
  console.log(
    "History checked through",
    new Date(report.checked).toISOString(),
    report.warning,
  );
  console.log(
    report.counts.map((c) => c.count + " " + c.section).join(" · "),
    report.excluded,
    "excluded",
  );
  if (path) {
    writeFileSync(path, JSON.stringify({ ...report, records }), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    console.log("Sensitive plaintext review saved. Keep this file private.");
  }
} catch {
  console.error(
    "Recovery failed. Check the company ID, copy, history, key, trusted fingerprint and unused output path. No data imported.",
  );
  process.exitCode = 1;
}
