import type { Runner, Job } from "./runner.ts";
import type { Office } from "../../src/contracts.ts";
import { perAttempt } from "./officeUsage.ts";

type Attempt = Job["attempts"][number];
const hour = 3600000;
function channel(
  a: Attempt,
): "practice" | "local" | "provider" | "unclassified" {
  if (a.path === "simulation") return "practice";
  if (a.path === "ollama" || a.path === "lmstudio") return "local";
  if (a.path === "codex-cli") return "provider";
  return "unclassified";
}
function receipt(a: Attempt, index: number, settings: Job["settings"]) {
  const prefs = a.requested ?? settings;
  return {
    number: index + 1,
    at: a.at,
    engine: a.engine,
    channel: channel(a),
    host:
      a.path === "simulation"
        ? "Practice only"
        : a.path === "codex-cli"
          ? "Codex CLI on office host"
          : a.path === "lmstudio" || a.path === "ollama"
            ? "Local model server on office host"
            : "Host not recorded",
    status: a.status,
    tokens: a.tokens ?? null,
    verified: !!a.verifiedByOwner,
    input: a.usage?.input,
    output: a.usage?.output,
    cached: a.usage?.cachedInput,
    cacheRead: a.usage?.cacheRead,
    cacheCreation: a.usage?.cacheCreation,
    elapsed: a.elapsedMs,
    reported: a.path && a.path !== "simulation" ? a.reportedModel : undefined,
    requested: prefs?.model,
    effort: prefs?.effort,
    priority: prefs?.priority,
    reset: a.resetAt,
    estimated: a.estimatedReset,
  };
}
type Item = {
  id: string;
  employee: string;
  state: string;
  title: string;
  defaults?: Job["assignedDefaults"];
  alternate: boolean;
  attempts: ReturnType<typeof receipt>[];
};
export function usageOverview(
  r: Runner,
  office: Office,
  page = 0,
  at = Date.now(),
  days: 1 | 7 | 30 = 1,
  current = at,
) {
  if (![1,7,30].includes(days)) throw Error("Invalid reporting period");
  const since = at - days * 24 * hour;
  const interval = days === 1 ? hour : 24 * hour;
  const bins = Array.from({ length: days === 1 ? 24 : days }, (_, i) => ({
    end: since + (i + 1) * interval,
    provider: 0,
    local: 0,
    practice: 0,
    unclassified: 0,
    unknown: 0,
    attempts: 0,
    verified: 0,
  }));
  const employees = r.team.get(office).employees.map((p, i) => ({
    id: p.id,
    name: p.name,
    active: p.active,
    role: p.specialty || p.role,
    portrait: i % 12,
    settings: r.settings.get(office, p.id),
  }));
  const tasks: Item[] = [];
  const recovery: {
    id: string;
    employee: string;
    state: string;
    status: string;
    until: number;
    estimated: boolean;
    stamp: number;
  }[] = [];
  const holds = new Map(
    r.db
      .prepare("SELECT engine,until_ms FROM holds WHERE until_ms>?")
      .all(current)
      .map((row) => [String(row.engine), Number(row.until_ms)]),
  );
  const interrupted = [
    "Waiting for quota",
    "Stopped · check provider activity",
    "Budget paused",
    "Quiet hours",
  ];

  let count = 0,
    older = 0;
  // No prompts, outputs or connection identifiers in the usage response.
  const rows = r.db
    .prepare(
      `SELECT id,substr(event,1,5) prefix,json_extract(body,'$.localModel.instance') localInstance,json_extract(body,'$.created') created,json_extract(body,'$.employee') employee,
    json_extract(body,'$.state') state,json_extract(body,'$.settings') settings,json_extract(body,'$.assignedDefaults') defaults,json_extract(body,'$.alternate') alternate,
    json_extract(body,'$.compatibility') trial,json_extract(body,'$.objectiveKind') kind,
    json_extract(body,'$.attempts') attempts FROM work WHERE office=?
    AND (json_extract(body,'$.state') IN (?,?,?,?) OR EXISTS(SELECT 1 FROM json_each(body,'$.attempts') a WHERE
    json_extract(a.value,'$.tokens') IS NULL OR json_extract(a.value,'$.at')>?))
    ORDER BY rowid DESC`,
    )
    .iterate(office, ...interrupted, since);
  for (const row of rows) {
    const attempts: Item["attempts"] = [];
    const settings = row.settings
      ? JSON.parse(String(row.settings))
      : undefined;
    const history = JSON.parse(String(row.attempts)) as Attempt[];
    const last = history.at(-1);
    const state = String(row.state);
    if (interrupted.includes(state)) {
      const pool = last?.quotaPool ?? last?.engine ?? "codex";
      const until = holds.get(pool) ?? 0;
      recovery.push({
        id: String(row.id),
        employee: String(row.employee),
        state,
        status: last?.status ?? "pending",
        until,
        estimated: until !== last?.resetAt || !!last?.estimatedReset,
        stamp: Number(last?.at ?? row.created),
      });
    }
    history.forEach((a, index) => {
      if (a.at <= since) {
        if (a.tokens == null) older++;
        return;
      }
      if (a.at > at) return;
      const bin = bins[Math.ceil((a.at - since) / interval) - 1];
      bin.attempts++;
      if (a.tokens == null) bin.unknown++;
      else if (a.verifiedByOwner) bin.verified += a.tokens;
      else bin[channel(a)] += a.tokens;
      const local = a.path === "ollama" || a.path === "lmstudio";
      attempts.push(
        receipt(
          a,
          index,
          local
            ? {
                model: row.localInstance
                  ? String(row.localInstance)
                  : undefined,
              }
            : settings,
        ),
      );
    });
    if (!attempts.length) continue;
    if (Math.floor(count / 50) === page)
      tasks.push({
        id: String(row.id),
        employee: String(row.employee),
        state: String(row.state),
        defaults: row.defaults ? JSON.parse(String(row.defaults)) : undefined,
        alternate: !!row.alternate,
        title: row.trial
          ? "Compatibility check"
          : row.localInstance
            ? "Local note"
            : row.prefix === "talk-"
              ? "Conversation step"
              : row.prefix === "task-" || row.kind
                ? "Objective"
                : "Task",
        attempts,
      });
    count++;
  }
  const skipped = Number(
    r.db
      .prepare(
        "SELECT count(*) n FROM report_receipts WHERE office=? AND created>? AND created<=? AND report LIKE 'Skipped %'",
      )
      .get(office, since, at)?.n,
  );
  return {
    at,
    days,
    since,
    bins,
    recovery: recovery.sort((a, b) => b.stamp - a.stamp),
    codexUntil: holds.get("codex") ?? 0,
    employees,
    tasks,
    count,
    page,
    older,
    perAttempt,
    skipped,
    capacity: r.capacity(office),
    paused: r.holds.state(office).held,
  };
}
