import type { DatabaseSync } from "node:sqlite";
import type { Office } from "../../src/contracts.ts";
import { isLocalPool, poolLabel } from "./accountReceipt.ts";
import type { Staff } from "../team/staff.ts";

export const perAttempt = 24000;
// Older local holds and receipts were keyed by adapter. Read the latest
// deadline across all three keys without joining any attempt more than once.
export function localCooldown(db: DatabaseSync) {
  return Number(db.prepare(
    "SELECT max(until_ms) until_ms FROM holds WHERE engine IN ('local','ollama','lmstudio')",
  ).get()?.until_ms ?? 0);
}
export function officeUsage(
  db: DatabaseSync,
  o: Office,
  staff: Staff,
  at = Date.now(),
) {
  const since = at - 86400000;
  const employees = staff.get(o).employees;
  const groups = new Map<
    string,
    {
      employee: string;
      name: string;
      calls: number;
      known: number;
      verified: number;
      verifiedCount: number;
      unreported: number;
      older: number;
      running: number;
      tokens: number;
      samples: number[];
    }
  >();
  const accounts = new Map<string, ReturnType<typeof blank>>();
  function blank(account: string, pool: string, provider: string) {
    return {
      account,
      pool,
      provider,
      calls: 0,
      known: 0,
      tokens: 0,
      verified: 0,
      reserved: 0,
      older: 0,
      succeeded: 0,
      running: 0,
      input: 0,
      output: 0,
      cached: 0,
      cacheReports: 0,
      reports: 0,
      elapsed: 0,
      timed: 0,
      until: 0,
      auth: false,
      latest: 0,
    };
  }
  let localUntil: number | undefined;
  const rows = db
    .prepare(
      `SELECT json_extract(w.body,'$.employee') employee,json_extract(a.value,'$.at') stamp,json_extract(w.body,'$.compatibility') trial,
 json_extract(a.value,'$.accountRef') account,coalesce(json_extract(a.value,'$.quotaPool'),
  CASE WHEN json_extract(w.body,'$.draftGrant') IS NULL THEN json_extract(a.value,'$.engine') END) pool,
 json_extract(a.value,'$.engine') engine,json_extract(a.value,'$.path') path,
 json_extract(a.value,'$.usage.input') input,json_extract(a.value,'$.usage.output') output,
 json_extract(a.value,'$.usage.cachedInput') cached,json_extract(a.value,'$.elapsedMs') elapsed,
 h.until_ms until_ms,
 json_extract(a.value,'$.tokens') tokens,json_extract(a.value,'$.status') status,
 json_extract(a.value,'$.verifiedByOwner') verified,json_extract(w.body,'$.state') state
 FROM work w,json_each(w.body,'$.attempts') a LEFT JOIN holds h ON h.engine=coalesce(json_extract(a.value,'$.quotaPool'),
  CASE WHEN json_extract(w.body,'$.draftGrant') IS NULL THEN json_extract(a.value,'$.engine') END) WHERE w.office=? AND
 (json_extract(a.value,'$.tokens') IS NULL OR json_extract(a.value,'$.at')>?)`,
    )
    .iterate(o, since);
  for (const row of rows) {
    const id = String(row.employee);
    let g = groups.get(id);
    if (!g) {
      const person = employees.find((e) => e.id === id);
      g = {
        employee: id,
        name: person
          ? person.name + (person.active ? "" : " (former)")
          : "Former or temporary specialist",
        calls: 0,
        known: 0,
        verified: 0,
        verifiedCount: 0,
        unreported: 0,
        older: 0,
        running: 0,
        tokens: 0,
        samples: [],
      };
      groups.set(id, g);
    }
    const recent = Number(row.stamp) > since;
    const provider =
      (row.path === "simulation" ? "Practice · " : "") +
      (row.engine==="ollama" ? "Ollama" : row.engine === "lmstudio"
        ? "LM Studio"
        : row.engine === "codex"
          ? "Codex"
          : row.engine === "antigravity"
            ? "Antigravity"
            : "Unknown");
    const account = String(row.account ?? "Unattributed");
    const pool = poolLabel(String(row.pool));
    const key = JSON.stringify([provider, account, pool]);
    const entry = accounts.get(key) ?? blank(account, pool, provider);
    accounts.set(key, entry);
    const until = isLocalPool(row.pool)
      ? (localUntil ??= localCooldown(db))
      : Number(row.until_ms ?? 0);
    entry.until = Math.max(entry.until, until);
    if (row.tokens === null) {
      entry.reserved += perAttempt;
      if (!recent) entry.older++;
    }
    if (recent) {
      entry.calls++;
      if (row.status === "ok") entry.succeeded++;
      if (row.status === "running" && row.state === "Running") entry.running++;
      if (Number(row.stamp) >= entry.latest) {
        entry.latest = Number(row.stamp);
        entry.auth = row.status === "auth";
      }
      if (row.tokens !== null) {
        entry.known++;
        entry.tokens += Number(row.tokens);
        if (row.verified) entry.verified += Number(row.tokens);
      }
      if (row.input !== null && row.output !== null) {
        entry.input += Number(row.input);
        entry.output += Number(row.output);
        entry.reports++;
        if (row.cached !== null) {
          entry.cached += Number(row.cached);
          entry.cacheReports++;
        }
      }
      if (row.elapsed !== null) {
        entry.elapsed += Number(row.elapsed);
        entry.timed++;
      }
      g.calls++;
    }
    if (row.tokens === null) {
      g.unreported++;
      if (!recent) g.older++;
      if (row.state === "Running" && row.status === "running") g.running++;
    } else {
      const n = Number(row.tokens);
      g.tokens += n;
      g.known++;
      if (row.verified) {
        g.verified += n;
        g.verifiedCount++;
      }
      if (!row.trial && row.status === "ok" && n > 0) g.samples.push(n);
    }
  }
  const people = Array.from(groups.values(), ({ samples, ...g }) => {
    samples.sort((a, b) => a - b);
    const mid = Math.floor(samples.length / 2);
    const estimate =
      samples.length < 3
        ? null
        : Math.round(
            (samples[mid] + samples[Math.floor((samples.length - 1) / 2)]) / 2,
          );
    return {
      ...g,
      estimate,
      sampleCount: samples.length,
      reserved: g.unreported * perAttempt,
    };
  }).sort(
    (a, b) =>
      b.tokens - a.tokens ||
      b.reserved - a.reserved ||
      a.name.localeCompare(b.name),
  );
  return {
    at,
    people,
    accounts: Array.from(accounts.values()).sort((a, b) => b.latest - a.latest),
    perAttempt,
    reserved: people.reduce((sum, p) => sum + p.reserved, 0),
    older: people.reduce((sum, p) => sum + p.older, 0),
    running: people.reduce((sum, p) => sum + p.running, 0),
  };
}
