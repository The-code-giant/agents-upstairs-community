import { TomorrowPanel } from "./TomorrowPanel";
import {
  RecurringOperationsPanel,
  type GmailSenderState,
} from "./RecurringOperationsPanel";
import { missedHeartbeat } from "./reviewRules";
import { useCallback, useState, useLayoutEffect } from "react";
import {
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Activity,
  RefreshCw,
  ClipboardList,
  ShieldCheck,
  Layers,
  CirclePause,
  CircleAlert,
  PlayCircle,
  Repeat,
  Clock3,
  Database,
  Mail,
} from "lucide-react";
import type { CalendarRule } from "../../server/operations/calendar";
import type { OfficeService } from "../../server/operations/officeService";
import type { RecurringInterval } from "../../server/operations/recurringOperations";
import { dateKey, draftWeek, scheduleWeek, weekSlots } from "./scheduleWeek";
import { ReportSchedule } from "../reports/ReportSchedule";
import { Heartbeat } from "../team/TeamCanvas";
import { roleDisplayTitle } from "../team/roleLabels";
import { Face } from "../office/Face";
import { usePanelWidths } from "../app/PanelWidths";
import "./automations.css";

type View = ReturnType<OfficeService["view"]>;
type Mode = "recurring" | "heartbeat" | "report";

export function scheduleReviews(data: View) {
  return data.people.flatMap((p) => {
    const h = data.heartbeats[p.id];
    return [
      ...(data.routines[p.id]?.status === "Review overdue"
        ? [{ p, timer: false }]
        : []),
      ...(missedHeartbeat(h) ? [{ p, timer: true }] : []),
    ];
  });
}

export function scheduleVersions(data: View) {
  return JSON.stringify(
    data.people.map((p) => [
      p.id,
      data.routines[p.id]?.revision,
      data.heartbeats[p.id]?.revision,
    ]),
  );
}

type Props = {
  seen: number;
  stale: boolean;
  changed?: View;
  generation: number;
  accept: () => void;
  office: string;
  data: View;
  send: (a?: object) => Promise<View | undefined>;
  busy: boolean;
  error: string;
  open: (page: number) => void;
};

type CalendarEvent = {
  id: string;
  kind: "report" | "heartbeat" | "recurring";
  key: string;
  time: number;
  label: string;
  sublabel: string;
  tone: number;
  preview?: boolean;
  personId?: string;
  opId?: string;
};

type SavedRoutineItem =
  | {
      key: string;
      kind: "recurring";
      status: "Active" | "Needs attention" | "Paused";
      label: string;
      sublabel: string;
      portrait: number;
      opId: string;
      assigneeId: string;
    }
  | {
      key: string;
      kind: "heartbeat" | "report";
      status: "Active" | "Paused" | "Needs attention" | "Draft";
      label: string;
      sublabel: string;
      portrait: number;
      personId: string;
    };

type ActivityLog =
  | {
      key: string;
      kind: "report" | "heartbeat";
      receipt?: number;
      time: number;
      report: string;
      portrait: number;
      title: string;
      personId: string;
    }
  | {
      key: string;
      kind: "recurring";
      time: number;
      report: string;
      portrait: number;
      title: string;
      opId: string;
    };

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

const dayName = (key: string) =>
  new Date(key + "T00:00Z").toLocaleDateString(undefined, {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  });

function formatCadence(minutes: RecurringInterval | number): string {
  switch (minutes) {
    case 60:
      return "Every hour";
    case 240:
      return "Every 4 hours";
    case 1440:
      return "Daily";
    default:
      return `Every ${minutes} min`;
  }
}

function formatNextRelative(nextDue: number, tz: string): string {
  if (!nextDue || !Number.isFinite(nextDue)) return "Scheduled";
  const diffMs = nextDue - Date.now();
  if (diffMs <= 30_000) return "Due now";
  if (diffMs < 3_600_000) {
    const mins = Math.max(1, Math.round(diffMs / 60_000));
    return `in ${mins} min`;
  }
  if (diffMs < 86_400_000) {
    return new Date(nextDue).toLocaleTimeString(undefined, {
      timeZone: tz,
      hour: "numeric",
      minute: "2-digit",
    });
  }
  return new Date(nextDue).toLocaleString(undefined, {
    timeZone: tz,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function Automations({
  office,
  data,
  send,
  busy: loading,
  error,
  open,
  seen,
  stale,
  changed,
  generation,
  accept,
}: Props) {
  const [previewDay, setPreviewDay] = useState(false);
  const [filter, setFilter] = useState("All routines");
  const [createTrigger, setCreateTrigger] = useState(0);
  const busy = loading || stale || !!changed;
  const panels = usePanelWidths("automations-" + office, [20, 67]);
  const params = new URLSearchParams(location.search);
  const linked = data.people.find((p) => p.id === params.get("person"));
  const recurringOps = data.recurringOperations ?? [];

  const [employee, choose] = useState(
    () =>
      linked?.id ??
      data.people.find((p) => data.routines[p.id])?.id ??
      data.people[0]?.id,
  );

  const [mode, setMode] = useState<Mode>(() => {
    const review = params.get("review");
    if (review === "heartbeat") return "heartbeat";
    if (review === "report") return "report";
    if (review === "recurring") return "recurring";
    const hasScheduledInit = data.people.some(
      (p) => data.routines[p.id]?.status === "Scheduled",
    );
    if (recurringOps.length > 0 && !hasScheduledInit) return "recurring";
    return "report";
  });

  const [selectedOpId, setSelectedOpId] = useState<string>(
    () => params.get("op") ?? recurringOps[0]?.id ?? "",
  );

  const [target, inspect] = useState<{ receipt?: number }>();
  useLayoutEffect(() => {
    if (!target) return;
    const panel = document.querySelector<HTMLElement>(".autoDetail");
    const details = panel?.querySelector<HTMLDetailsElement>("details");
    if (details) details.open = true;
    const el =
      (target.receipt &&
        document.getElementById("report-receipt-" + target.receipt)) ||
      panel;
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  }, [target]);

  const [manualWeek, move] = useState<number>();
  const [draft, show] = useState<{
    id: string;
    rule: CalendarRule;
    editing: boolean;
    stamp: number;
  }>();

  const person =
    data.people.find((p) => p.id === employee) ??
    data.people.find((p) => data.routines[p.id]) ??
    data.people[0];
  const id = person?.id;

  const onCalendar = useCallback(
    (rule: CalendarRule, editing: boolean, stamp: number) =>
      show({ id, rule, editing, stamp }),
    [id],
  );

  if (!person)
    return <button onClick={() => open(3)}>Add a teammate first</button>;

  const staff = new Map(data.people.map((p) => [p.id, p]));
  const entry = data.routines[id];
  const heartbeat = data.heartbeats[id];
  const selectedOp =
    recurringOps.find((op) => op.id === selectedOpId) ?? recurringOps[0];

  const active = mode === "report" && draft?.id === id ? draft : undefined;
  const tz = active?.rule.zone ?? zone;
  const now = active?.stamp ?? Date.now();
  const previewWeek = active?.editing ? draftWeek(active.rule, now) : undefined;
  const hasScheduled = data.people.some(
    (p) => data.routines[p.id]?.status === "Scheduled",
  );
  const offset =
    manualWeek ??
    (mode === "report" && !entry && !hasScheduled
      ? (previewWeek?.offset ?? 0)
      : 0);
  const days = scheduleWeek(now, tz, offset);
  const todayKey = dateKey(now, tz);

  const clock = (time: number) =>
    new Date(time).toLocaleTimeString(undefined, {
      timeZone: tz,
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
    });

  const shortClock = (time: number) =>
    new Date(time).toLocaleTimeString(undefined, {
      timeZone: tz,
      hour: "numeric",
      minute: "2-digit",
    });

  const localHour = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    hourCycle: "h23",
  });

  const dutySaved: SavedRoutineItem[] = data.dutyRows.flatMap((row) => {
    const p = staff.get(row.person);
    if (!p) return [];
    return [
      {
        key: row.person + String(row.kind === "heartbeat"),
        kind: row.kind,
        status: row.status,
        label: p.name,
        sublabel: `${row.kind === "heartbeat" ? "Heartbeat" : "Report"} · ${row.status}`,
        portrait: p.portrait,
        personId: p.id,
      },
    ];
  });

  const recurringSaved: SavedRoutineItem[] = recurringOps.map((op) => {
    const status: "Active" | "Needs attention" | "Paused" =
      op.lastStatus === "error" || op.consecutiveFailures > 0
        ? "Needs attention"
        : op.status === "paused"
          ? "Paused"
          : "Active";
    const assigneePerson = staff.get(op.assignee);
    return {
      key: "recurring:" + op.id,
      kind: "recurring",
      status,
      label: op.title,
      sublabel: `Workflow · Every ${op.intervalMinutes} min · ${status}`,
      portrait: assigneePerson?.portrait ?? 0,
      opId: op.id,
      assigneeId: op.assignee,
    };
  });

  const saved: SavedRoutineItem[] = [...recurringSaved, ...dutySaved];
  const selectedDuty = data.dutyRows.find(
    (r) =>
      r.person === id &&
      ((mode === "heartbeat" && r.kind === "heartbeat") ||
        (mode === "report" && r.kind === "report")),
  );
  const pausedReports = new Set(
    data.dutyRows
      .filter((r) => r.kind === "report" && r.status === "Paused")
      .map((r) => r.person),
  );
  const matching = saved.filter(
    (r) => filter === "All routines" || r.status === filter,
  );

  // Build unified calendar events (reports + heartbeats + recurring workflows)
  const reportEvents: CalendarEvent[] = data.people.flatMap((p) => {
    const savedRoutine = data.routines[p.id];
    const preview = active?.editing && p.id === id;
    const rule = preview
      ? active.rule
      : savedRoutine?.status === "Scheduled"
        ? savedRoutine.rule
        : undefined;
    if (!rule) return [];
    return weekSlots(
      rule,
      days,
      tz,
      preview ? now : Math.max(now, savedRoutine.due - 1),
    ).map((slot) => ({
      id: `report:${p.id}:${slot.time}`,
      kind: "report" as const,
      key: slot.key,
      time: slot.time,
      label: p.name,
      sublabel: preview
        ? "Preview"
        : pausedReports.has(p.id)
          ? "Paused"
          : "Scheduled",
      tone: p.portrait % 4,
      preview,
      personId: p.id,
    }));
  });

  const heartbeatEvents: CalendarEvent[] = data.people.flatMap((p) => {
    const h = data.heartbeats[p.id];
    if (!h || h.minutes <= 0) return [];
    const plotted = new Set<string>();
    const out: CalendarEvent[] = [];

    const dueKey =
      h.due && Number.isFinite(h.due) ? dateKey(h.due, tz) : undefined;
    if (dueKey && days.includes(dueKey)) {
      const hour = Number(localHour.format(h.due));
      plotted.add(`${dueKey}:${hour}`);
      out.push({
        id: `hb-due:${p.id}:${h.due}`,
        kind: "heartbeat",
        key: dueKey,
        time: h.due,
        label: `${p.name} · Heartbeat`,
        sublabel: `Every ${h.minutes} min · Next`,
        tone: p.portrait % 4,
        personId: p.id,
      });
    } else if (
      mode === "heartbeat" &&
      offset === 0 &&
      h.minutes <= 60 &&
      days.includes(todayKey)
    ) {
      const fallbackTime =
        h.due && Number.isFinite(h.due) && h.due > now
          ? h.due
          : now + h.minutes * 60_000;
      const fallbackKey = dateKey(fallbackTime, tz);
      if (days.includes(fallbackKey)) {
        const hour = Number(localHour.format(fallbackTime));
        plotted.add(`${fallbackKey}:${hour}`);
        out.push({
          id: `hb-now:${p.id}:${fallbackTime}`,
          kind: "heartbeat",
          key: fallbackKey,
          time: fallbackTime,
          label: `${p.name} · Heartbeat`,
          sublabel: `Every ${h.minutes} min · Next`,
          tone: p.portrait % 4,
          personId: p.id,
        });
      }
    }

    if (h.checked && Number.isFinite(h.checked)) {
      const checkedKey = dateKey(h.checked, tz);
      if (days.includes(checkedKey)) {
        const checkedHour = Number(localHour.format(h.checked));
        const cellKey = `${checkedKey}:${checkedHour}`;
        if (!plotted.has(cellKey)) {
          plotted.add(cellKey);
          out.push({
            id: `hb-chk:${p.id}:${h.checked}`,
            kind: "heartbeat",
            key: checkedKey,
            time: h.checked,
            label: `${p.name} · Heartbeat`,
            sublabel: "Checked",
            tone: p.portrait % 4,
            personId: p.id,
          });
        }
      }
    }

    return out;
  });

  const recurringEvents: CalendarEvent[] = recurringOps.flatMap((op) => {
    const plotted = new Set<string>();
    const out: CalendarEvent[] = [];
    const assigneePortrait = staff.get(op.assignee)?.portrait ?? 0;

    if (
      op.status === "active" &&
      op.nextDue &&
      Number.isFinite(op.nextDue)
    ) {
      const dueKey = dateKey(op.nextDue, tz);
      if (days.includes(dueKey)) {
        const dueHour = Number(localHour.format(op.nextDue));
        plotted.add(`${dueKey}:${dueHour}`);
        out.push({
          id: `rec-due:${op.id}:${op.nextDue}`,
          kind: "recurring",
          key: dueKey,
          time: op.nextDue,
          label: `${op.assigneeName} · ${op.title}`,
          sublabel: `Every ${op.intervalMinutes} min · Next`,
          tone: assigneePortrait % 4,
          opId: op.id,
        });
      }
    }

    for (const run of op.recentRuns.slice(0, 6)) {
      if (!run.startedAt || !Number.isFinite(run.startedAt)) continue;
      const runKey = dateKey(run.startedAt, tz);
      if (!days.includes(runKey)) continue;
      const runHour = Number(localHour.format(run.startedAt));
      const cellKey = `${runKey}:${runHour}`;
      if (plotted.has(cellKey)) continue;
      plotted.add(cellKey);
      out.push({
        id: `rec-run:${op.id}:${run.id}`,
        kind: "recurring",
        key: runKey,
        time: run.startedAt,
        label: `${op.assigneeName} · ${op.title}`,
        sublabel:
          run.status === "ok"
            ? `${run.leadsStaged} leads · ${run.draftsStaged} drafts`
            : run.status === "running"
              ? "Running"
              : run.status === "error"
                ? "Error"
                : "Skipped",
        tone: assigneePortrait % 4,
        opId: op.id,
      });
    }

    return out;
  });

  const calendarEvents: CalendarEvent[] = [
    ...reportEvents,
    ...heartbeatEvents,
    ...recurringEvents,
  ].sort((a, b) => a.time - b.time);

  const hours = [
    ...new Set([
      8,
      9,
      10,
      11,
      12,
      13,
      14,
      15,
      16,
      17,
      ...calendarEvents.map((i) => Number(localHour.format(i.time))),
    ]),
  ].sort((a, b) => a - b);

  const visibleDays =
    calendarEvents.some((i) => days.indexOf(i.key) > 4) ||
    active?.rule.days.some((d) => d === 0 || d === 6)
      ? days
      : days.slice(0, 5);

  const activeHeartbeats = data.people.filter(
    (p) => (data.heartbeats[p.id]?.minutes ?? 0) > 0,
  );
  const activeRecurringOps = recurringOps.filter(
    (op) => op.status === "active",
  );
  const scheduledReportCount = data.people.filter(
    (p) => data.routines[p.id]?.status === "Scheduled",
  ).length;

  const attention = scheduleReviews(data);
  const portrait = person.portrait % 12;

  const logs: ActivityLog[] = [
    ...data.people.flatMap((p) => {
      const h = data.heartbeats[p.id];
      const out: ActivityLog[] = [
        ...(data.routines[p.id]?.history ?? []).map((r) => ({
          key: `rep:${p.id}:${r.id}`,
          kind: "report" as const,
          receipt: r.id,
          time: r.created,
          report: r.report,
          portrait: p.portrait,
          title: `${p.name} · Report`,
          personId: p.id,
        })),
        ...(h?.checked
          ? [
              {
                key: `hb:${p.id}:${h.checked}`,
                kind: "heartbeat" as const,
                receipt: undefined,
                time: h.checked,
                report: h.report,
                portrait: p.portrait,
                title: `${p.name} · Heartbeat`,
                personId: p.id,
              },
            ]
          : []),
      ];
      return out;
    }),
    ...recurringOps.flatMap((op) => {
      const assigneePortrait = staff.get(op.assignee)?.portrait ?? 0;
      return op.recentRuns.slice(0, 4).map((run) => ({
        key: `rec:${op.id}:${run.id}`,
        kind: "recurring" as const,
        time: run.startedAt,
        report:
          run.summary ||
          `${run.leadsStaged} leads · ${run.draftsStaged} drafts`,
        portrait: assigneePortrait,
        title: `${op.assigneeName} · ${op.title}`,
        opId: op.id,
      }));
    }),
  ]
    .sort((a, b) => b.time - a.time)
    .slice(0, 8);

  function select(personId: string, nextMode: "heartbeat" | "report") {
    const url = new URL(location.href);
    url.searchParams.set("person", personId);
    url.searchParams.set("review", nextMode);
    url.searchParams.delete("op");
    history.replaceState(history.state, "", url);

    if (personId !== id || nextMode !== mode) {
      show(undefined);
      move(undefined);
      choose(personId);
      setMode(nextMode);
    }
  }

  function selectRecurring(opId?: string) {
    const nextOpId = opId ?? selectedOp?.id ?? "";
    const targetOp = recurringOps.find((op) => op.id === nextOpId);
    const url = new URL(location.href);
    url.searchParams.set("review", "recurring");
    if (nextOpId) url.searchParams.set("op", nextOpId);
    else url.searchParams.delete("op");
    history.replaceState(history.state, "", url);

    if (mode !== "recurring") {
      show(undefined);
      move(undefined);
      setMode("recurring");
    }
    if (nextOpId) setSelectedOpId(nextOpId);
    if (targetOp && staff.has(targetOp.assignee)) {
      choose(targetOp.assignee);
    }
  }

  const gmailSender = (data as View & { gmailSender?: GmailSenderState })
    .gmailSender;
  const opAssignee = selectedOp ? staff.get(selectedOp.assignee) : undefined;
  const opPortrait = (opAssignee?.portrait ?? portrait) % 12;

  const calendarSection = (
    <section className="autoCalendarSection" aria-label="Weekly schedule">
      <div className="calendarHeading">
        <div>
          <h2>Weekly schedule</h2>
          <small>
            {tz.replaceAll("_", " ")}
            {manualWeek === undefined &&
              offset !== 0 &&
              " · Next preview week"}
          </small>
        </div>
        <div className="weekBar">
          <button
            aria-label="Previous week"
            onClick={() => move(offset - 1)}
          >
            <ChevronLeft />
          </button>
          <b>
            {dayName(days[0])} – {dayName(days[6])} · {days[6].slice(0, 4)}
          </b>
          <button aria-label="Next week" onClick={() => move(offset + 1)}>
            <ChevronRight />
          </button>
          <button onClick={() => move(0)}>This week</button>
        </div>
      </div>

      {(activeHeartbeats.length > 0 || activeRecurringOps.length > 0) && (
        <div
          className="cadenceStrip"
          role="region"
          aria-label="Active cadences"
        >
          {activeHeartbeats.map((p) => {
            const h = data.heartbeats[p.id];
            return (
              <button
                type="button"
                key={"hb:" + p.id}
                className="cadencePill"
                data-kind="heartbeat"
                data-selected={mode === "heartbeat" && id === p.id}
                disabled={busy}
                onClick={() => {
                  select(p.id, "heartbeat");
                  inspect({});
                }}
              >
                <span className="cadenceDot" aria-hidden="true" />
                <Activity size={13} aria-hidden="true" />
                <b>{p.name}</b>
                <span>
                  {p.role === "Manager" ? "CEO Heartbeat" : "Heartbeat"} ·{" "}
                  {formatCadence(h.minutes)}
                  {h.due ? ` · Next ${shortClock(h.due)}` : ""}
                </span>
              </button>
            );
          })}
          {activeRecurringOps.map((op) => (
            <button
              type="button"
              key={"rec:" + op.id}
              className="cadencePill"
              data-kind="recurring"
              data-selected={mode === "recurring" && selectedOp?.id === op.id}
              disabled={busy}
              onClick={() => {
                selectRecurring(op.id);
                inspect({});
              }}
            >
              <span className="cadenceDot" aria-hidden="true" />
              <Repeat size={13} aria-hidden="true" />
              <b>{op.assigneeName}</b>
              <span>
                {op.title} · {formatCadence(op.intervalMinutes)}
                {op.nextDue
                  ? ` · Next ${formatNextRelative(op.nextDue, tz)}`
                  : ""}
              </span>
            </button>
          ))}
        </div>
      )}

      {previewWeek && previewWeek.offset !== offset && (
        <button className="jumpDraft" onClick={() => move(previewWeek.offset)}>
          <CalendarDays />
          Show next preview · {dayName(dateKey(previewWeek.next, tz))} at{" "}
          {clock(previewWeek.next)}
          <ChevronRight />
        </button>
      )}

      {data.schedulerPaused && (
        <p className="autoHint" role="status">
          Office paused. Timers wait until the office resumes.
        </p>
      )}

      {attention.length > 0 && (
        <section className="needsReview">
          <h3>Needs attention</h3>
          {attention.map((item) => (
            <button
              key={item.p.id + item.timer}
              disabled={busy}
              onClick={() => {
                select(item.p.id, item.timer ? "heartbeat" : "report");
                inspect({});
              }}
            >
              {item.p.name} · Review missed{" "}
              {item.timer ? "heartbeat" : "reports"}
            </button>
          ))}
        </section>
      )}

      <div
        className="weekDays"
        style={
          {
            "--columns": visibleDays.length,
            "--rows": hours.length,
          } as React.CSSProperties
        }
      >
        <div className="hourScale" aria-hidden="true">
          <strong />
          {hours.map((hour) => (
            <small key={hour}>{hour.toString().padStart(2, "0")}:00</small>
          ))}
        </div>
        {visibleDays.map((key) => (
          <div className="dayColumn" key={key}>
            <strong
              id={"column-" + key}
              data-today={key === todayKey ? "true" : undefined}
            >
              {dayName(key)}
            </strong>
            {hours.map((hour) => (
              <div className="hourCell" key={hour}>
                {calendarEvents
                  .filter(
                    (ev) =>
                      ev.key === key &&
                      Number(localHour.format(ev.time)) === hour,
                  )
                  .map((ev) => (
                    <button
                      disabled={busy}
                      data-kind={ev.kind}
                      data-preview={
                        ev.kind === "report" ? !!ev.preview : undefined
                      }
                      data-tone={ev.tone}
                      key={ev.id}
                      aria-describedby={"column-" + key}
                      onClick={() => {
                        if (ev.kind === "recurring" && ev.opId) {
                          selectRecurring(ev.opId);
                        } else if (ev.personId) {
                          select(
                            ev.personId,
                            ev.kind === "heartbeat" ? "heartbeat" : "report",
                          );
                        }
                        inspect({});
                      }}
                    >
                      <b className="slotTime">
                        {ev.kind === "heartbeat" && (
                          <Activity size={11} aria-hidden="true" />
                        )}
                        {ev.kind === "recurring" && (
                          <Repeat size={11} aria-hidden="true" />
                        )}
                        {clock(ev.time)}
                      </b>
                      <span className="slotLabel">{ev.label}</span>
                      <span>{ev.sublabel}</span>
                    </button>
                  ))}
              </div>
            ))}
          </div>
        ))}
      </div>

      {!calendarEvents.length && (
        <p className="autoEmptyCalendar">
          {mode === "heartbeat"
            ? "No active heartbeats scheduled this week. Choose an interval on the right to start checking work."
            : mode === "recurring"
              ? "No scheduled workflow runs this week. Create or resume a recurring workflow above to plot its cadence."
              : "No upcoming reports this week. Try the next week or change the report days."}
        </p>
      )}

      {active?.editing && (
        <p className="autoHint">
          Preview for {person.name} · Nothing starts until you save a draft and
          enable it.
        </p>
      )}
    </section>
  );

  return (
    <div className="autoDesk">
      {(stale || changed) && (
        <div className="hostWarning" role="alert">
          {changed ? (
            <>
              <span>
                The saved schedule changed. Your old form is shown for
                comparison. Loading the latest settings discards unsaved edits.{" "}
                {changed.routines[id] &&
                  "Host report status · " + changed.routines[id].status}{" "}
                {changed.heartbeats[id] &&
                  " · Heartbeat " +
                    (changed.heartbeats[id].minutes
                      ? changed.heartbeats[id].minutes + " min"
                      : "off")}
              </span>
              <button onClick={accept}>Load latest settings</button>
            </>
          ) : (
            <>
              <span>
                {error || "Checking host…"} Last seen{" "}
                {new Date(seen).toLocaleString()}
              </span>
              <button disabled={loading} onClick={() => void send()}>
                Retry connection
              </button>
            </>
          )}
        </div>
      )}

      {previewDay && (
        <TomorrowPanel
          data={data}
          zone={zone}
          busy={busy}
          stale={stale || !!changed}
          close={() => setPreviewDay(false)}
          select={(row) => {
            setPreviewDay(false);
            select(
              row.person,
              row.kind === "heartbeat" ? "heartbeat" : "report",
            );
            inspect({});
          }}
        />
      )}

      <div className="autoGrid" style={panels.style}>
        <div className="autoMenu">
          <div className="menuTitle">
            <h1>Automations</h1>
            <button
              className="mobileJump"
              onClick={() => {
                const calendar =
                  document.querySelector<HTMLElement>(".autoMain");
                calendar?.focus({ preventScroll: true });
                calendar?.scrollIntoView({ block: "start" });
              }}
            >
              View week <ChevronRight />
            </button>
          </div>
          <p>Schedule workflows, heartbeats, and weekly reports.</p>

          <div
            className="autoNav"
            role="group"
            aria-label="Automation views"
          >
            <div
              className="autoNavRow"
              data-active={mode === "recurring" ? "true" : undefined}
              data-has-count={recurringOps.length > 0 ? "true" : undefined}
            >
              <button
                type="button"
                disabled={busy}
                aria-pressed={mode === "recurring"}
                onClick={() => selectRecurring()}
              >
                <Repeat aria-hidden="true" />
                <span className="autoNavLabel">Recurring workflows</span>
              </button>
              {recurringOps.length > 0 && (
                <span className="autoNavCount" aria-hidden="true">
                  {recurringOps.length}
                </span>
              )}
            </div>
            <div
              className="autoNavRow"
              data-active={mode === "heartbeat" ? "true" : undefined}
              data-has-count={activeHeartbeats.length > 0 ? "true" : undefined}
            >
              <button
                type="button"
                disabled={busy}
                aria-pressed={mode === "heartbeat"}
                onClick={() => select(id, "heartbeat")}
              >
                <Activity aria-hidden="true" />
                <span className="autoNavLabel">Heartbeats</span>
              </button>
              {activeHeartbeats.length > 0 && (
                <span className="autoNavCount" aria-hidden="true">
                  {activeHeartbeats.length}
                </span>
              )}
            </div>
            <div
              className="autoNavRow"
              data-active={mode === "report" ? "true" : undefined}
              data-has-count={scheduledReportCount > 0 ? "true" : undefined}
            >
              <button
                type="button"
                disabled={busy}
                aria-pressed={mode === "report"}
                onClick={() => select(id, "report")}
              >
                <CalendarDays aria-hidden="true" />
                <span className="autoNavLabel">Weekly reports</span>
              </button>
              {scheduledReportCount > 0 && (
                <span className="autoNavCount" aria-hidden="true">
                  {scheduledReportCount}
                </span>
              )}
            </div>
          </div>

          <hr />

          <label className="autoPickerLabel">
            Employee
            <span className="autoSelectWrap">
              <select
                disabled={busy}
                value={id}
                onChange={(e) => {
                  const nextId = e.target.value;
                  if (mode === "recurring") {
                    const matchingOp = recurringOps.find(
                      (op) => op.assignee === nextId,
                    );
                    if (matchingOp) {
                      choose(nextId);
                      selectRecurring(matchingOp.id);
                    } else {
                      select(nextId, "report");
                    }
                  } else {
                    select(nextId, mode);
                  }
                }}
              >
                {data.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="autoSelectChevron"
                size={14}
                aria-hidden="true"
              />
            </span>
          </label>

          <section className="routineList" aria-label="Saved routines">
            <h3>Saved routines</h3>
            <div role="group" aria-label="Filter saved routines">
              {(
                ["All routines", "Active", "Needs attention", "Paused"] as const
              ).map((label, i) => {
                const Icon = [Layers, PlayCircle, CircleAlert, CirclePause][i];
                return (
                  <button
                    key={label}
                    aria-pressed={filter === label}
                    onClick={() => setFilter(label)}
                  >
                    <Icon />
                    {label}
                    <span>
                      {label === "All routines"
                        ? saved.length
                        : saved.filter((r) => r.status === label).length}
                    </span>
                  </button>
                );
              })}
            </div>
            {!matching.length && (
              <small role="status">
                {!saved.length
                  ? "No saved routines yet. Preview a report to get started."
                  : "No matching routines."}
              </small>
            )}
            {matching.map((r) => {
              const isSelected =
                r.kind === "recurring"
                  ? mode === "recurring" && selectedOp?.id === r.opId
                  : mode === r.kind && id === r.personId;
              return (
                <button
                  key={r.key}
                  className="savedDuty"
                  data-selected={isSelected ? "true" : undefined}
                  disabled={busy}
                  onClick={() => {
                    if (r.kind === "recurring") {
                      selectRecurring(r.opId);
                    } else {
                      select(r.personId, r.kind);
                    }
                    inspect({});
                  }}
                >
                  <Face index={r.portrait} />
                  <span>
                    {r.label}
                    <small>{r.sublabel}</small>
                  </span>
                </button>
              );
            })}
          </section>

          <div className="autoMenuFooter">
            <hr />
            <div className="autoUtilGroup">
              <button
                type="button"
                className="autoUtilBtn"
                onClick={() => setPreviewDay(true)}
                aria-haspopup="dialog"
                title="Simulate tomorrow's scheduled checks and reports · 0 AI"
              >
                <Clock3 aria-hidden="true" />
                Preview tomorrow
              </button>
              <small className="autoUtilHint">
                Simulate checks &amp; reports · 0 AI
              </small>
            </div>
            <button
              type="button"
              className="autoUtilBtn"
              onClick={() => open(5)}
            >
              <ClipboardList aria-hidden="true" />
              Report packages ↗
            </button>
          </div>
        </div>

        {panels.first}

        <div className="autoMain" tabIndex={-1}>
          <button className="mobileJump" onClick={() => inspect({})}>
            <ChevronLeft />
            Back to settings
          </button>

          {mode === "recurring" && (
            <RecurringOperationsPanel
              integrated
              operations={recurringOps}
              people={data.people}
              busy={busy}
              send={send}
              gmailSender={gmailSender}
              openTools={() => open(18)}
              selectedId={selectedOp?.id}
              onSelect={(opId) => selectRecurring(opId)}
              createTrigger={createTrigger}
            />
          )}

          {calendarSection}

          <div className="weekBar recentBar">
            <h2>Recent checks &amp; runs</h2>
            <button disabled={busy} onClick={() => void send()}>
              <RefreshCw />
              Refresh
            </button>
          </div>
          {logs.length === 0 && (
            <p>
              Workflow runs, heartbeat checks, and report receipts will appear
              here after they run.
            </p>
          )}
          {logs.map((l) => (
            <button
              disabled={busy}
              className="autoLog"
              key={l.key}
              onClick={() => {
                if (l.kind === "recurring") {
                  selectRecurring(l.opId);
                  inspect({});
                } else {
                  select(l.personId, l.kind);
                  inspect({ receipt: l.receipt });
                }
              }}
            >
              <Face index={l.portrait} />
              <span>
                <b>{l.title}</b>
                {l.report}
              </span>
              <small>
                {new Date(l.time).toLocaleString(undefined, { timeZone: tz })}
              </small>
            </button>
          ))}
        </div>

        {panels.second}

        <div className="autoDetail" tabIndex={-1}>
          <div className="autoArt" aria-hidden="true">
            <span
              className="dutyPortrait"
              style={{
                backgroundPosition:
                  ((mode === "recurring" ? opPortrait : portrait) % 6) * 20 +
                  "% " +
                  ((mode === "recurring" ? opPortrait : portrait) >= 6
                    ? 100
                    : 0) +
                  "%",
              }}
            />
          </div>

          {mode === "recurring" ? (
            selectedOp ? (
              <>
                <div className="dutyTitle">
                  <h2>Recurring workflow</h2>
                  <span
                    className="dutyStatusPill"
                    data-tone={
                      selectedOp.lastStatus === "running"
                        ? "running"
                        : selectedOp.status === "paused"
                          ? "paused"
                          : "active"
                    }
                  >
                    {selectedOp.lastStatus === "running"
                      ? "Running"
                      : selectedOp.status === "paused"
                        ? "Paused"
                        : "Active"}
                  </span>
                </div>

                <div className="autoPerson">
                  <Face index={opAssignee?.portrait ?? 0} />
                  <span className="autoPersonInfo">
                    <span>
                      <b>{selectedOp.assigneeName}</b>
                      {selectedOp.department
                        ? ` · ${selectedOp.department}`
                        : ""}
                    </span>
                    <small>Set up by {selectedOp.createdByName}</small>
                  </span>
                </div>

                {error && !stale && <p role="alert">{error}</p>}

                <div className="autoInspectorBox">
                  <strong>{selectedOp.title}</strong>
                  <div className="autoInspectorStats">
                    <span>{formatCadence(selectedOp.intervalMinutes)}</span>
                    <span>
                      {selectedOp.status === "active"
                        ? `Next run ${formatNextRelative(selectedOp.nextDue, tz)}`
                        : "Paused"}
                    </span>
                    <span>Runs: {selectedOp.runCount}</span>
                  </div>
                  {selectedOp.lastSummary && (
                    <p className="autoInspectorSummary">
                      {selectedOp.lastSummary}
                    </p>
                  )}
                </div>

                <p className="localNote">
                  <ShieldCheck /> External sends stay gated until owner
                  approval. Internal research and CRM staging run on your local
                  host.
                  <small className="hostStamp">
                    Last seen {new Date(seen).toLocaleString()} · Refresh to
                    check again
                  </small>
                </p>

                <div className="autoInstructions">
                  <h3>Instructions</h3>
                  <p>{selectedOp.prompt}</p>
                </div>

                <div className="autoQuickLinks">
                  <button type="button" onClick={() => open(19)}>
                    <Database aria-hidden="true" />
                    Open Local CRM ↗
                  </button>
                  <button type="button" onClick={() => open(18)}>
                    <Mail aria-hidden="true" />
                    Connect Gmail in Tools ↗
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="dutyTitle">
                  <h2>Recurring workflow</h2>
                  <span>Off</span>
                </div>

                {error && !stale && <p role="alert">{error}</p>}

                <div className="autoGuideBox">
                  <p>
                    Run repeatable team operations on a fixed interval — like
                    30-minute lead research, Local CRM staging, and owner-gated
                    outreach drafts.
                  </p>
                  <p>
                    External messages always wait for your approval before
                    leaving the office.
                  </p>
                </div>

                <button
                  type="button"
                  className="hot"
                  disabled={busy}
                  onClick={() => setCreateTrigger((n) => n + 1)}
                >
                  + New recurring workflow
                </button>

                <div className="autoQuickLinks">
                  <button type="button" onClick={() => open(19)}>
                    <Database aria-hidden="true" />
                    Open Local CRM ↗
                  </button>
                  <button type="button" onClick={() => open(18)}>
                    <Mail aria-hidden="true" />
                    Connect Gmail in Tools ↗
                  </button>
                </div>
              </>
            )
          ) : (
            <>
              <div className="dutyTitle">
                <h2>{mode === "heartbeat" ? "Heartbeat" : "Weekly report"}</h2>
                <span>
                  {selectedDuty?.status === "Paused"
                    ? "Paused"
                    : mode === "heartbeat"
                      ? heartbeat?.minutes
                        ? "On"
                        : "Off"
                      : (entry?.status ?? "Off")}
                </span>
              </div>
              <div className="autoPerson">
                <Face index={person.portrait} />
                <b>{person.name}</b> ·{" "}
                {roleDisplayTitle(person, {
                  departmentLeads: data.departmentLeads,
                  seats: data.seats,
                })}
              </div>
              {error && !stale && <p role="alert">{error}</p>}
              {selectedDuty?.reason === "Held in Run controls" && (
                <p role="status">
                  Held in Run controls. Review recovery before expecting this
                  check to run.
                </p>
              )}
              {person.availability.held && (
                <p role="status">
                  Employee paused. Scheduled checks wait for resume.
                </p>
              )}
              <p className="localNote">
                <ShieldCheck /> Local host ·{" "}
                {mode === "heartbeat" && person.role === "Manager"
                  ? "Idle checks use no AI. Recovered work uses its existing budget."
                  : "0 AI tokens · No messages."}{" "}
                Checks wait while the host sleeps.
                <small className="hostStamp">
                  Last seen {new Date(seen).toLocaleString()} · Refresh to check
                  again
                </small>
              </p>
              {mode === "heartbeat" ? (
                <Heartbeat
                  expanded
                  key={generation + "-" + id + "-" + heartbeat?.revision}
                  person={id}
                  manager={data.people.find((p) => p.role === "Manager")}
                  current={heartbeat}
                  busy={busy}
                  send={send}
                />
              ) : (
                <ReportSchedule
                  key={generation + "-" + id}
                  person={id}
                  entry={entry}
                  send={send}
                  busy={busy}
                  onCalendar={onCalendar}
                />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
