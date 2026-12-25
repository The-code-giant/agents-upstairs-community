import { rollbackSchema, upgrade, updateStatus } from "./workspace/upgrade.ts";
process.umask(0o077);
const flags = process.argv.slice(2);
if (
  flags.length > 1 ||
  flags.some(
    (f) =>
      ![
        "--apply-paused-v1",
        "--status",
        "--preview-rollback",
        "--rollback-paused-v1",
      ].includes(f),
  )
)
  throw Error(
    "Use --status to inspect, no flags to rehearse the update or --preview-rollback to rehearse its reversal. Choose one operation.",
  );
try {
  if (flags[0] === "--status") {
    console.log(formatStatus(updateStatus(".data/office.sqlite")));
  } else if (
    flags[0] === "--preview-rollback" ||
    flags[0] === "--rollback-paused-v1"
  ) {
    console.log(
      "Local schema only · v1 → v0. Keep the same compatible app. Keeps current records and permissions. Clears extension checks. Keep all offices paused.",
    );
    const result = await rollbackSchema(
      ".data/office.sqlite",
      flags[0] === "--rollback-paused-v1",
    );
    if (result.applied)
      console.log(
        "Schema rollback committed. Protect the unencrypted v1 snapshot",
        result.prior,
        "SHA-256",
        result.hash,
      );
    else
      console.log(
        "Rollback preview passed. No changes committed. To apply and keep an unencrypted v1 snapshot run npm run update:office -- --rollback-paused-v1",
      );
  } else {
    console.log(
      "Local data only · v0 → v1. Keep the host closed. No new permissions. Clears extension test results. Retest before use. Restoring old data loses later changes.",
    );
    const r = await upgrade(".data/office.sqlite", flags.length === 1);
    if (r.applied)
      console.log(
        "Updated and paused. Protect the unencrypted rollback file",
        r.prior,
        "SHA-256",
        r.hash,
      );
    else
      console.log(
        "Rehearsal passed. The original stays paused and unchanged. To retain a private unencrypted backup and apply, run npm run update:office -- --apply-paused-v1",
      );
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : "Update failed");
  process.exitCode = 1;
}

function formatStatus(s: {
  version: 0 | 1;
  paused: boolean;
  blocked?: string;
  journalHolds?: { global: number; company: number };
  hash?: string;
  rollbackAt?: number;
  matches: string[];
}): string {
  const hash = s.hash?.trim() || undefined;
  const matches = s.matches.filter((p) => p.trim().length > 0);

  const lines: string[] = [
    s.version === 0
      ? s.rollbackAt
        ? "Version 0. Schema rollback committed " +
          new Date(s.rollbackAt).toISOString()
        : "Version 0. No v1 update committed."
      : "Version 1. Update committed.",
    s.paused
      ? "All companies paused. Keep them paused during review."
      : "Global pause is off. Pause all companies before making changes.",
  ];

  if (s.blocked) lines.push("Maintenance blocked. " + s.blocked);
  if (
    s.journalHolds &&
    (s.journalHolds.global > 0 || s.journalHolds.company > 0)
  ) {
    lines.push(
      `Deferred journal restrictions: ${s.journalHolds.global} global, ${s.journalHolds.company} company. Review each scope separately in Run controls while paused.`,
    );
  }
  if (s.blocked && s.version === 0 && !s.rollbackAt) return lines.join("\n");
  if (s.version === 0 && !s.rollbackAt)
    return [
      ...lines,
      "Rehearse with npm run update:office after pausing and quitting the host.",
    ].join("\n");
  lines.push(
    (s.rollbackAt
      ? "Pre-rollback v1 snapshot SHA-256 "
      : "Previous database SHA-256 ") + hash,
  );
  if (s.version === 1 && !s.blocked)
    lines.push(
      "To rehearse reversing only the schema, run npm run update:office -- --preview-rollback while paused and closed.",
    );
  if (matches.length > 0) {
    lines.push("Matching backup paths", ...matches.map((p) => `- ${p}`));
  } else {
    lines.push("No matching backup paths found");
  }

  lines.push(
    "Restoring a backup loses later changes and may reinstate revoked access.",
  );

  lines.push(
    "Review your records and retest extensions before resuming. No automatic rollback ran.",
  );
  return lines.join("\n");
}
