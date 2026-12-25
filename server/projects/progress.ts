import { edition } from "../edition.ts";
import { lastReport } from "../../plugins/analytics/analytics.ts";
import type { Runner, Job } from "../runtime/runner.ts";
import { offices, type Office } from "../../src/contracts.ts";
import { monitor } from "../../plugins/crm/duty.ts";
export function progress(r: Runner) {
  const db = r.db;
  const {
    reported,
    unknown,
    knownAttempts,
    reserved,
    tokenCap,
    used,
    cap,
    cooldowns,
  } = r.usage();
  const checks = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='verification'",
    )
    .get()
    ? db
        .prepare(
          "SELECT name,state,started,finished,revision FROM verification ORDER BY started",
        )
        .all()
    : [];
  const businesses = (Object.keys(r.lab.templates()) as Office[]).map((id) => {
    const name = String(
      db.prepare("SELECT name FROM profiles WHERE office=?").get(id)?.name ??
        offices[id].name,
    );
    const m = monitor(db, id);
    return {
      id,
      name,
      source: m?.name,
      state: m?.state,
      enabled: m?.enabled,
      checked: m?.checked,
      success: m?.success,
      total: m?.stats?.total,
    };
  });
  const tasks = db
    .prepare("SELECT body FROM work ORDER BY rowid DESC LIMIT 40")
    .all()
    .map((row) => {
      const j = JSON.parse(String(row.body)) as Job;
      return {
        id: j.id,
        office: j.office,
        title:
          j.goal ?? (j.chain.length ? "CLI assignment" : "Local checklist"),
        created: j.created,
        state: j.state,
        source: j.event.startsWith("crm-")
          ? "CRM"
          : j.chain.length
            ? "Manual"
            : "Local",
        calls: j.attempts.length,
      };
    });
  return {
    insights: edition.insights?.(db),
    hosted: !!edition.insights,
    analytics: lastReport(db, "studio"),
    audit: db.prepare("SELECT * FROM journal ORDER BY seq DESC LIMIT 20").all(),
    personalReserve: r.capacity("studio").reserve,
    at: Date.now(),
    reported,
    unknown,
    knownAttempts,
    reserved,
    tokenCap,
    used,
    cap,
    cooldowns,
    businesses,
    tasks,
    checks,
  };
}
