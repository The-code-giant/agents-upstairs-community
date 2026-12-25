// Display-only codes. No credentials, provider messages, or task text in the journal.
export const backupStops = {
  expired: "Backup approval expired",
  revoked: "Backup approval withdrawn",
  changed: "Backup settings or access changed",
  capacity: "Backup lacked available capacity",
  busy: "Backup server busy",
  endpoint: "Backup model unavailable",
  failed: "Backup could not start",
} as const;
export type BackupStop = keyof typeof backupStops;
export type BackupStatus = BackupStop | "inactive" | "approved" | "checking";
export const backupText: Record<BackupStatus, string> = {
  approved: "One automatic backup is approved for the first draft.",
  checking: "Checking the approved backup before sending the draft.",
  expired:
    "The ten-minute approval expired. Check the backup again to approve another attempt.",
  inactive:
    "The previous approval is no longer active. Check the backup again after a restart.",
  revoked: "You withdrew backup approval. Codex can still retry.",
  changed:
    "The approved settings or access changed. Check the assignment and model in Work.",
  capacity:
    "The backup couldn’t start within the available limits. Check AI usage before trying again.",
  busy: "Another local request was running. Check Runner before trying again.",
  endpoint:
    "The approved local model was unavailable or changed. Check the loaded model in Runner.",
  failed: "The backup couldn’t start. Check Runner before trying again.",
};
