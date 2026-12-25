import { assignmentSummary } from "../team/capacity.ts";
import { inquirySummary, salesAvailable } from "../../plugins/outreach/inquiryEvents.ts";
import {
  MetricReports,
  bindSource,
  metricSource,
  totals,
  destination,
  signedReport,
  type Source,
} from "../reports/metricReports.ts";
import { missedReportNotice, policies, recovery, type Policy } from "../reports/reportRecovery.ts";
import { z } from "zod";
import {
  reportWindow,
  insideHours,
  type ReportHours,
  yearOffsets,
  upcoming,
  type CalendarRule,
} from "./calendar.ts";
import type { Office } from "../../src/contracts.ts";
import type { Runner } from "../runtime/runner.ts";
const rule = z
  .object({
    zone: z.string().max(80),
    time: z.string().length(5),
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  })
  .strict();
const command = z
  .object({
    kind: z.literal("routine"),
    person: z.string().min(1),
    revision: z.number().int().nonnegative(),
    op: z.enum([
      "draft",
      "enable",
      "pause",
      "skip",
      "once",
      "archive",
      "review",
      "acknowledge",
      "submit",
    ]),
    installation: z.string().uuid().optional(),
    source: metricSource.optional(),
    inquiries: z.boolean().optional(),
    hours: z
      .object({ start: z.string().length(5), end: z.string().length(5) })
      .strict()
      .optional(),
    input: totals.optional(),
    rule: rule.optional(),
    policy: z.enum(policies).optional(),
    preview: z.array(z.number().int()).length(3).optional(),
    receipt: z.number().int().optional(),
  })
  .strict();
type Schedule = {
  person: string;
  source?: Source;
  inquiries?: boolean;
  pendingReplies?: number;
  digestReplies?: number;
  hours?: ReportHours;
  rule: CalendarRule;
  policy: Policy;
  since?: number;
  revision: number;
  status:
    | "Draft"
    | "Scheduled"
    | "Paused"
    | "Review overdue"
    | "Archived"
    | "Employee inactive";
  due: number;
};
type Receipt = {
  snapshot?: {
    hours?: ReportHours;
    trigger?: "arrival" | "scheduled" | "manual";
    rule: CalendarRule;
    policy: Policy;
    slots: number[];
  };
  person: string;
  created: number;
  id: number;
  slot: number | null;
  report: string;
  reviewed: number;
  revision: number;
};
export class Routines {
  private metrics: MetricReports;
  constructor(private r: Runner) {
    this.metrics = new MetricReports(r.db);
    r.db
      .exec(`CREATE TABLE IF NOT EXISTS report_schedules(office TEXT,person TEXT,revision INTEGER,status TEXT,due INTEGER,rule TEXT,PRIMARY KEY(office,person));
 CREATE INDEX IF NOT EXISTS report_due ON report_schedules(status,due);
 CREATE TABLE IF NOT EXISTS report_receipts(id INTEGER PRIMARY KEY,office TEXT,person TEXT,revision INTEGER,slot INTEGER,created INTEGER,report TEXT,reviewed INTEGER DEFAULT 0,UNIQUE(office,person,revision,slot));
 CREATE TABLE IF NOT EXISTS report_snapshots(receipt INTEGER PRIMARY KEY,body TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS pending_reports ON report_receipts(office,created,id) WHERE reviewed=0;
 CREATE INDEX IF NOT EXISTS report_history ON report_receipts(office,person,id);`);
  }
  private get(o: Office, person: string): Schedule | undefined {
    const row = this.r.db
      .prepare("SELECT * FROM report_schedules WHERE office=? AND person=?")
      .get(o, person);
    if (row) {
      const {
        policy = "review",
        since,
        source,
        inquiries,
        pendingReplies,
        digestReplies,
        hours,
        ...rule
      } = JSON.parse(String(row.rule));
      return {
        person,
        revision: Number(row.revision),
        status: row.status as Schedule["status"],
        due: Number(row.due),
        rule,
        policy,
        source,
        inquiries,
        pendingReplies,
        digestReplies,
        hours,
        since,
      };
    }
  }
  pendingCount(o: Office) {
    return Number(this.r.db.prepare("SELECT count(*) n FROM report_receipts WHERE office=? AND reviewed=0").get(o)?.n);
  }
  detached(o: Office) {
    return this.r.db.prepare(
      "SELECT id,person,revision,slot,created,report,reviewed,(SELECT body FROM report_snapshots WHERE receipt=r.id) snapshot FROM report_receipts r WHERE office=? AND reviewed=0 AND NOT EXISTS(SELECT 1 FROM report_schedules s WHERE s.office=r.office AND s.person=r.person)"
    ).all(o).map(row=>({...row,snapshot:row.snapshot?JSON.parse(String(row.snapshot)):undefined}) as Receipt);
  }
  list(o: Office) {
    const checkedAt = Date.now();
    return Object.fromEntries(
      this.r.db
        .prepare("SELECT person FROM report_schedules WHERE office=?")
        .all(o)
        .map((row) => {
          const person = String(row.person);
          const schedule = this.get(o, person)!;
          const hostDates =
            schedule.status === "Scheduled"
              ? [schedule.due, ...upcoming(schedule.rule, schedule.due, 2)]
              : upcoming(schedule.rule, checkedAt);
          return [
            person,
            {
              ...schedule,
              pendingMonths: schedule.source
                ? this.metrics.pending(o, person, schedule.source).length
                : 0,
              hostDates,
              checkedAt,
              zoneOffsets: yearOffsets(schedule.rule.zone, checkedAt),
              history: this.r.db
                .prepare(
                  "SELECT id,person,revision,slot,created,report,reviewed,(SELECT body FROM report_snapshots WHERE receipt=report_receipts.id) snapshot FROM report_receipts WHERE office=? AND person=? AND (reviewed=0 OR id IN (SELECT id FROM report_receipts WHERE office=? AND person=? ORDER BY id DESC LIMIT 12)) ORDER BY id DESC",
                )
                .all(o, person, o, person)
                .map(
                  (row) =>
                    ({
                      ...row,
                      snapshot: row.snapshot
                        ? JSON.parse(String(row.snapshot))
                        : undefined,
                    }) as Receipt,
                ),
            },
          ];
        }),
    );
  }
  private locked<T>(fn: () => T) {
    const db = this.r.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  private write(o: Office, s: Schedule) {
    this.r.db
      .prepare("INSERT OR REPLACE INTO report_schedules VALUES(?,?,?,?,?,?)")
      .run(
        o,
        s.person,
        s.revision,
        s.status,
        s.due,
        JSON.stringify({
          ...s.rule,
          policy: s.policy,
          since: s.since,
          source: s.source,
          inquiries: s.inquiries,
          pendingReplies: s.pendingReplies,
          digestReplies: s.digestReplies,
          hours: s.hours,
        }),
      );
  }
  private record(
    o: Office,
    s: Schedule,
    slot: number,
    now: number,
    notice?: string,
    slots: number[] = slot ? [slot] : [],
    prefix = "",
    arrival = false,
  ) {
    let report = notice;
    if (s.inquiries && !notice) {
      report = inquirySummary(
        this.r.db,
        o,
        arrival ? (s.pendingReplies ?? 0) : (s.digestReplies ?? 0),
        arrival,
      );
      if (arrival) s.pendingReplies = 0;
      else if (slot) s.digestReplies = 0;
    }
    const metric =
      s.source && !notice
        ? this.metrics.describe(o, s.person, s.source)
        : undefined;
    if (s.source && !notice) {
      report = metric ?? "Skipped · No new report received. Zero AI tokens.";
      if (!metric) notice = report;
    }
    if (!report) {
      report=assignmentSummary(this.r,o,s.person,true);
    }
    const receipt = this.r.db
      .prepare(
        "INSERT INTO report_receipts(office,person,revision,slot,created,report,reviewed) VALUES(?,?,?,?,?,?,?)",
      )
      .run(
        o,
        s.person,
        s.revision,
        arrival ? null : slot,
        now,
        prefix + report,
        notice ? now : 0,
      );
    if (metric && s.source)
      this.metrics.consume(o, s.person, s.source, receipt.lastInsertRowid);
    this.r.db.prepare("INSERT INTO report_snapshots VALUES (?,?)").run(
      receipt.lastInsertRowid,
      JSON.stringify({
        rule: s.rule,
        policy: s.policy,
        slots,
        hours: s.hours,
        ...(s.source || s.inquiries
          ? { trigger: arrival ? "arrival" : slot ? "scheduled" : "manual" }
          : {}),
      }),
    );
  }
  private replay(o: Office, s: Schedule, slots: number[]) {
    // Only operational activity counts. No chat, project text or inferred past state.
    let from = s.since;
    if (from === undefined || from >= slots[0])
      throw Error("Missing report interval");
    const lines = ["Recorded activity by due date · " + s.rule.zone];
    for (const end of slots) {
      const totals = this.r.db
        .prepare(
          `SELECT count(*) events,count(distinct p.id) projects FROM projects p,json_each(p.body,'$.log') item
       WHERE p.office=? AND json_extract(item.value,'$.person')=? AND json_extract(item.value,'$.at')>? AND json_extract(item.value,'$.at')<=?
       AND json_extract(item.value,'$.kind') IN ('research','draft','review','assignment','planning')`,
        )
        .get(o, s.person, from, end)!;
      lines.push(
        new Date(end).toLocaleDateString("en-CA", { timeZone: s.rule.zone }) +
          " · " +
          totals.events +
          (totals.events === 1
            ? " work event across "
            : " work events across ") +
          totals.projects +
          (totals.projects === 1 ? " project" : " projects"),
      );
      from = end;
    }
    return lines.join("\n") + "\nCurrent assignments at recovery\n";
  }
  private receive(
    o: Office,
    s: Schedule,
    input: z.infer<typeof totals>,
    now: number,
    delivery?: string,
  ) {
    if (
      !s.source ||
      s.status !== "Scheduled" ||
      this.r.holds.state(o).held ||
      !this.r.team.get(o).employees.some((p) => p.active && p.id === s.person)
    )
      throw Error("Reports unavailable");
    this.r.holds.requireAvailable(o, s.person);
    if (
      s.due <= now &&
      recovery(s.rule, s.policy, s.due, now).kind === "review"
    )
      throw Error("Review missed dates before accepting reports.");
    if (!this.metrics.ingest(o, s.person, s.source, input, now, delivery))
      return "Duplicate";
    if (
      s.source.trigger === "scheduled" ||
      !reportWindow(s.rule.zone, s.hours, now).open
    )
      return "Pending";
    this.record(o, s, 0, now, undefined, [], "", true);
    return "Recorded";
  }
  signed(raw: unknown) {
    const target = destination(raw);
    const o = target.office as Office;
    return this.locked(() => {
      const row = this.r.db
        .prepare(
          "SELECT person FROM report_schedules WHERE office=? AND status='Scheduled' AND json_extract(rule,'$.source.installation')=?",
        )
        .get(o, target.installation);
      if (!row) throw Error("Unknown report installation");
      const s = this.get(o, String(row.person));
      if (!s?.source) throw Error("Missing report source");
      const event = signedReport(raw, s.source);
      return this.receive(o, s, event.input, Date.now(), event.delivery);
    });
  }
  act(o: Office, input: unknown, now = Date.now()) {
    const a = command.parse(input);
    return this.locked(() => {
      const old = this.get(o, a.person);
      if ((old?.revision ?? 0) !== a.revision)
        throw Error("Schedule changed. Refresh before continuing.");
      if (a.op === "submit") {
        if (
          !old ||
          !a.input ||
          !old.source ||
          old.source.installation !== a.installation
        )
          throw Error("Check the report source.");
        return this.receive(o, old, a.input, now);
      }
      if (a.op === "review") {
        if (
          !a.receipt ||
          !this.r.db
            .prepare(
              "UPDATE report_receipts SET reviewed=? WHERE office=? AND person=? AND id=? AND reviewed=0",
            )
            .run(now, o, a.person, a.receipt).changes
        )
          throw Error("Review unavailable.");
        return;
      }
      if (
        a.op !== "pause" &&
        a.op !== "archive" &&
        !this.r.team.get(o).employees.some((p) => p.active && p.id === a.person)
      )
        throw Error("Select an active employee.");
      if (old?.status === "Review overdue") {
        // The tick persists the scheduled notice and increments the schedule
        // revision in one transaction. Older installations have this same pair.
        const missed = this.r.db.prepare(
          "SELECT id,slot FROM report_receipts WHERE office=? AND person=? AND revision=? AND slot>0 AND report=?",
        ).get(o, old.person, old.revision - 1, missedReportNotice);
        const archive = a.op === "archive";
        if (!archive && (a.op !== "acknowledge" || !missed || a.receipt !== missed.id))
          throw Error("Review the missed report before continuing.");
        const outcome = archive ? "Schedule archived" : "Missed report acknowledged";
        this.record(o, old, 0, now, outcome + (missed ? " · notice #" + missed.id : "") +
          (archive ? "." : ". Reports remain paused."), missed ? [Number(missed.slot)] : []);
        this.write(o, { ...old, revision: old.revision + 1, status: archive ? "Archived" : "Paused", due: 0 });
        return;
      }
      if (a.op === "acknowledge") throw Error("No missed report to acknowledge.");
      if (a.op === "draft") {
        if (!a.rule || old?.status === "Scheduled")
          throw Error("Pause before editing.");
        upcoming(a.rule, now);
        if (
          a.inquiries &&
          (a.source || !a.hours || (a.policy && a.policy !== "review"))
        )
          throw Error(
            "Set working hours and owner review for missed inquiries.",
          );
        if (
          old?.inquiries &&
          !a.inquiries &&
          (old.pendingReplies || old.digestReplies)
        )
          throw Error("Review pending inquiries before changing sources.");
        if (a.hours && !insideHours(a.hours, a.rule.time))
          throw Error("Choose a check time inside working hours.");
        if (a.source && a.policy === "replay")
          throw Error("Choose combine, skip or review for metric reports.");
        this.write(o, {
          person: a.person,
          rule: a.rule,
          inquiries: a.inquiries || undefined,
          pendingReplies: a.inquiries ? (old?.pendingReplies ?? 0) : undefined,
          digestReplies: a.inquiries ? (old?.digestReplies ?? 0) : undefined,
          source: a.source ? bindSource(a.source) : undefined,
          hours: a.hours,
          policy: a.policy ?? "review",
          revision: a.revision + 1,
          status: "Draft",
          due: 0,
        });
        return;
      }
      if (!old || old.status === "Archived")
        throw Error("Save a new draft first.");
      const next = { ...old, revision: old.revision + 1 };
      if (a.op === "enable" || a.op === "once") {
        this.r.holds.requireAvailable(o, a.person);
        if (old.inquiries) {
          if (!salesAvailable(this.r.db, o))
            throw Error("Enable Sales for this company first.");
          if (a.op === "enable" && !a.inquiries)
            throw Error("Confirm the inquiry source.");
          if (
            a.op === "once" &&
            !reportWindow(old.rule.zone, old.hours, now).open
          )
            throw Error("Check inquiries during working hours.");
        }
        if (this.r.holds.state(o).held) throw Error("Run controls are paused.");
        if (a.op === "enable") {
          if (old.source?.installation !== a.installation)
            throw Error("Review the report source before enabling.");
          const times = upcoming(old.rule, now);
          if (
            old.status === "Scheduled" ||
            JSON.stringify(times) !== JSON.stringify(a.preview)
          )
            throw Error("Review the upcoming dates again.");
          next.status = "Scheduled";
          next.due = times[0];
          next.since = now;
          if (
            next.source?.trigger === "arrival" &&
            reportWindow(next.rule.zone, next.hours, now).open &&
            this.metrics.pending(o, next.person, next.source).length
          )
            this.record(o, next, 0, now, undefined, [], "Resumed · ", true);
        } else {
          if (old.status === "Scheduled" && old.due <= now)
            throw Error(
              "A scheduled report is due. Refresh after the next check.",
            );
          this.record(o, old, 0, now);
        }
      } else if (a.op === "skip") {
        if (old.status !== "Scheduled" || old.due <= now)
          throw Error("Refresh the next due time.");
        this.record(o, old, old.due, now, "Skipped by owner.");
        next.due = upcoming(old.rule, old.due)[0];
        next.since = old.due;
      } else {
        next.status = a.op === "archive" ? "Archived" : "Paused";
        next.due = 0;
      }
      this.write(o, next);
    });
  }
  tick(now = Date.now()) {
    const due = this.r.db
      .prepare(
        `SELECT office,person FROM report_schedules s WHERE status='Scheduled' AND (due<=? OR json_extract(rule,'$.pendingReplies')>0 OR (
        json_extract(rule,'$.source.trigger')='arrival' AND EXISTS (
          SELECT 1 FROM metric_inputs i WHERE i.office=s.office AND i.person=s.person
          AND i.metric=json_extract(s.rule,'$.source.metric') AND i.receipt IS NULL))) ORDER BY due`,
      )
      .all(now);
    let count = 0;
    for (const row of due) {
      const o = String(row.office) as Office;
      this.locked(() => {
        const s = this.get(o, String(row.person));
        if (
          !s ||
          s.status !== "Scheduled" ||
          this.r.holds.recovery.blocked(o, "report", s.person) ||
          this.r.holds.employee(o, s.person).held ||
          this.r.holds.state(o).held
        )
          return;
        const active = this.r.team
          .get(o)
          .employees.some((p) => p.active && p.id === s.person);
        const open = reportWindow(s.rule.zone, s.hours, now).open;
        if (s.inquiries) {
          if (!salesAvailable(this.r.db, o)) {
            this.write(o, {
              ...s,
              status: "Paused",
              due: 0,
              revision: s.revision + 1,
            });
            return;
          }
          if (
            active &&
            open &&
            s.pendingReplies &&
            (s.due > now ||
              recovery(s.rule, s.policy, s.due, now).kind !== "review")
          ) {
            this.record(o, s, 0, now, undefined, [], "", true);
            this.write(o, s);
            count++;
          }
        }
        if (s.due > now) {
          if (
            active &&
            open &&
            s.source?.trigger === "arrival" &&
            this.metrics.pending(o, s.person, s.source).length
          ) {
            this.record(
              o,
              s,
              0,
              now,
              undefined,
              [],
              "Held until working hours · ",
              true,
            );
            count++;
          }
          return;
        }
        const decision = recovery(s.rule, s.policy, s.due, now);
        if (active && !open && decision.kind !== "review") return;
        if (!active || decision.kind === "review") {
          s.status = active ? "Review overdue" : "Employee inactive";
          this.record(o, s, s.due, now, active ? missedReportNotice : "Employee inactive. No draft generated.");
          s.due = 0;
        } else {
          const { slots } = decision;
          if (decision.kind === "skip") {
            this.record(
              o,
              s,
              s.due,
              now,
              "Skipped " +
                decision.late.length +
                " late report" +
                (decision.late.length === 1 ? "" : "s") +
                " by schedule rule.",
              decision.late,
            );
            if (slots.length > decision.late.length)
              this.record(o, s, slots.at(-1)!, now);
          } else {
            const prefix =
              decision.kind === "replay"
                ? this.replay(o, s, slots)
                : decision.kind === "merge"
                  ? "Combined " +
                    slots.length +
                    " due date" +
                    (slots.length === 1 ? "" : "s") +
                    (s.source
                      ? " · Latest reports at recovery\n"
                      : " · Current assignments at recovery\n")
                  : "";
            this.record(o, s, s.due, now, undefined, slots, prefix);
          }
          s.since = slots.at(-1);
          s.due = decision.next;
        }
        s.revision++;
        this.write(o, s);
        count++;
      });
    }
    return count;
  }
}
