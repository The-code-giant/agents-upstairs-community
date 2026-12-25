import { Director } from "../../server/operations/director.ts";
import type { DatabaseSync } from "node:sqlite";
import { createHash, createHmac } from "node:crypto";
import type { Runner } from "../../server/runtime/runner.ts";
import {
  lanes,
  ids,
  summary,
  type Lane,
  type credentials,
} from "./crm.ts";
import type { Plan } from "../../server/operations/objectives.ts";
type Stats = Awaited<ReturnType<typeof summary>>;
type Account = ReturnType<typeof credentials>[Lane];
export type Monitor = {
  name: string;
  expires: number;
  checked: number;
  success?: number;
  stats?: Stats;
  prior?: Stats;
  revision: number;
  state: string;
  lastRun: number;
  event?: string;
  priorities?: { stage: string; count: number; action: string }[];
  movement?: {
    at: number;
    firstSeen: number;
    removed: number;
    changes: Record<string, number>;
  }[];
};
export function setup(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS duty(office TEXT PRIMARY KEY,business TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS snapshots(office TEXT PRIMARY KEY,body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS duty_control(id INTEGER PRIMARY KEY,paused INTEGER NOT NULL DEFAULT 0);
INSERT OR IGNORE INTO duty_control(id) VALUES(1);
CREATE TABLE IF NOT EXISTS profiles(office TEXT PRIMARY KEY,name TEXT,objective TEXT);`);
}
export function monitor(db: DatabaseSync, o: string) {
  const row = db.prepare("SELECT body,enabled FROM duty WHERE office=?").get(o);
  if (!row) return undefined;
  const m = JSON.parse(String(row.body)) as Monitor;
  if (m.event && m.state === "Awaiting review") {
    const job = db
      .prepare("SELECT body FROM work WHERE office=? AND event=?")
      .get(o, m.event);
    if (job) m.state = JSON.parse(String(job.body)).state;
  }
  return { ...m, enabled: !!row.enabled };
}
export function running(db: DatabaseSync, o: string) {
  return !!db
    .prepare(
      "SELECT 1 FROM duty,duty_control WHERE office=? AND enabled=1 AND paused=0",
    )
    .get(o);
}
function assignment(r: Runner, o: Lane, m: Monitor): Plan {
  const employee = o + "-researcher";
  const goal = lanes[o].task;
  const prompt = [
    "Act as an internal pipeline analyst. No tools, contact, commitments or external action. Use only these aggregate stage counts. Distinguish changes from net new registrations. Give two specific prioritized steps with measurable outcomes. No invented details. Under 140 words.",
    "Return only JSON with four nonempty string fields: deliverable (15-1800 characters), nextStep (5-350), uncertainty (2-350), lesson (1-250).",
    JSON.stringify({ goal, current: m.stats, previous: m.prior ?? null }),
  ].join("\n");
  const digest = createHash("sha256")
    .update(JSON.stringify([o, m.revision, prompt]))
    .digest("hex");
  return {
    digest,
    event: "crm-" + digest.slice(0, 32),
    goal,
    prompt,
    employee,
    sources: ["CRM stage totals"],
    version: r.lab.get(o).history.at(-1)!.id,
    options: { recall: false, skills: false, approved: false },
  };
}
const rules: Record<Lane, Record<string, string>> = {
  studio: {
    Contract: "Confirm scope and approval authority before signature.",
    Proposal: "Check decision dates and unresolved objections.",
    Qualified: "Prepare discovery notes for a proposal.",
    Inquiry: "Verify fit, timeline and budget before quoting.",
    Discovery: "Document requirements and success criteria.",
  },
  cloud: {
    Demo: "Identify the first product milestone after the demo.",
    Trial: "Check whether the first activation milestone was reached.",
    Signup:
      "Separate imports from eligible signups before measuring conversion.",
    "Tool user": "Review repeat use separately from paid adoption.",
    Activated: "Compare activation and subscription outcomes.",
  },
  gateway: {
    Quote: "Review dependencies and exclusions before committing.",
    Assessment: "Confirm assets, service hours and support requirements.",
    Request: "Check urgency and affected systems.",
    "Solution design": "Validate the proposed service scope.",
  },
  local: {
    "Claim pending": "Verify ownership independently of contact details.",
    Prospect: "Check listing accuracy and duplicates.",
    Contacted: "Check for replies and suppression flags.",
    Verified: "Check listing completeness before publication.",
  },
};
function track(
  db: DatabaseSync,
  o: Lane,
  m: Monitor,
  rows: Record<string, string>,
) {
  const previous = db
    .prepare("SELECT body FROM snapshots WHERE office=?")
    .get(o);
  if (previous) {
    const old: Record<string, string> = JSON.parse(String(previous.body));
    const changes: Record<string, number> = {};
    let firstSeen = 0;
    for (const [key, stage] of Object.entries(rows)) {
      if (!old[key]) firstSeen++;
      else if (old[key] !== stage) {
        const move = old[key] + " → " + stage;
        changes[move] = (changes[move] ?? 0) + 1;
      }
    }
    const removed = Object.keys(old).filter((k) => !rows[k]).length;
    if (removed || firstSeen || Object.keys(changes).length)
      m.movement = [
        { at: Date.now(), firstSeen, removed, changes },
        ...(m.movement ?? []),
      ].slice(0, 10);
  }
  db.prepare("INSERT OR REPLACE INTO snapshots VALUES(?,?)").run(
    o,
    JSON.stringify(rows),
  );
}
export async function cycle(
  r: Runner,
  accounts: Partial<Record<Lane, Account>>,
  read = summary,
) {
  const db = r.db;
  setup(db);
  const director = new Director(r);
  r.recover();
  const save = (o: Lane, m: Monitor) =>
    db
      .prepare("UPDATE duty SET body=? WHERE office=?")
      .run(JSON.stringify(m), o);
  const queue: { o: Lane; m: Monitor; epoch:number }[] = [];
  const available = (o:Lane,epoch:number) => {
    const state = r.holds.state(o);
    return !state.held && state.revision===epoch && !r.holds.recovery.blocked(o,"monitor",o) && running(db,o);
  };
  for (const o of ids) {
    const a = accounts[o];
    const epoch=r.holds.state(o).revision;
    if (!a || r.holds.state(o).held) continue;
    const seed: Monitor = {
      name: a.name,
      expires: a.expires,
      checked: 0,
      state: "Starting",
      revision: 0,
      lastRun: 0,
    };
    db.prepare(
      "INSERT OR IGNORE INTO duty(office,business,body) VALUES(?,?,?)",
    ).run(o, a.business, JSON.stringify(seed));
    if (!available(o,epoch) || r.hours.read(o).quiet) continue;
    const row = db
      .prepare("SELECT business,body FROM duty WHERE office=?")
      .get(o)!;
    const m: Monitor = JSON.parse(String(row.body));
    m.checked = Date.now();
    m.expires = a.expires;
    if (row.business !== a.business || a.expires <= Date.now()) {
      m.state = "Reconnect required";
      save(o, m);
      continue;
    }
    db.prepare("INSERT OR IGNORE INTO profiles VALUES(?,?,?)").run(
      o,
      a.name,
      lanes[o].task,
    );
    try {
      const rows: Record<string, string> = {};
      const stats = await read(o, a.key, fetch, (id, stage) => {
        rows[createHmac("sha256", a.business).update(id).digest("hex")] = stage;
      });
      if (!available(o,epoch)) continue;
      if (JSON.stringify(stats) !== JSON.stringify(m.stats)) {
        if (m.event)
          db.prepare(
            "UPDATE work SET body=json_set(body,'$.state','Superseded') WHERE office=? AND event=? AND json_extract(body,'$.state') IN ('Waiting for quota','Budget paused')",
          ).run(o, m.event);
        m.prior = m.stats;
        m.stats = stats;
        m.revision++;
        delete m.event;
        m.state = stats.total ? "Queued" : "Empty pipeline";
        if (stats.total) {
          const flows = director
            .list(o)
            .grants.filter((g) => g.spec.trigger === "pipeline.changed");
          for (const g of flows) {
            try {
              const mission = director.plan(
                o,
                g.generation,
                JSON.stringify({ current: stats, previous: m.prior }),
                false,
                "pipeline.changed",
                String(m.revision),
              );
              director.enqueue(mission);
              m.state = "Delegated";
            } catch {
              m.state = "Check workflow grant";
            }
          }
        }
      }
      m.priorities = Object.entries(rules[o])
        .filter(([stage]) => stats.counts[stage])
        .map(([stage, action]) => ({
          stage,
          action,
          count: stats.counts[stage],
        }));
      if (Object.keys(rows).length === stats.total) {
        db.exec("BEGIN IMMEDIATE");
        try {
          track(db, o, m, rows);
          save(o, m);
          db.exec("COMMIT");
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
      }
      m.success = Date.now();
      if (m.state.startsWith("CRM "))
        m.state = stats.total ? "Queued" : "Empty pipeline";
      if (
        [
          "Queued",
          "Budget paused",
          "Waiting for quota",
          "Researcher inactive",
          "Running",
        ].includes(m.state)
      )
        queue.push({ o, m, epoch });
    } catch (e) {
      m.state =
        e instanceof Error && /^CRM HTTP \d{3}$/.test(e.message)
          ? e.message
          : "CRM unavailable";
    }
    if(available(o,epoch)) save(o, m);
  }
  for (const { o, m, epoch } of queue.sort((a, b) => a.m.lastRun - b.m.lastRun)) {
    if (!available(o,epoch) || r.hours.read(o).quiet) continue;
    const plan = assignment(r, o, m);
    if (!r.team.authorized(o, plan.employee)) {
      m.state = "Researcher inactive";
      save(o, m);
      continue;
    }
    const existing = db
      .prepare("SELECT body FROM work WHERE office=? AND event=?")
      .get(o, plan.event);
    const before = existing
      ? JSON.parse(String(existing.body)).attempts.length
      : 0;
    m.state = "Running";
    save(o, m);
    const check = setInterval(() => {
      if (!available(o,epoch) || !r.team.authorized(o, plan.employee))
        r.stop(o, plan.event);
    }, 500);
    try {
      const job = await r.run(
        o,
        { employee: plan.employee, event: plan.event, chain: ["codex"] },
        !!existing,
        plan,
      );
      m.event = job.event;
      m.state = job.state === "Quiet hours" ? "Queued" : job.state;
      if (job.attempts.length > before) m.lastRun = Date.now();
    } catch {
      m.state = "Check runner";
    } finally {
      clearInterval(check);
      if(available(o,epoch))save(o, m);
    }
  }
}
