import { MetricInput } from "./MetricInput";
import { useState, useMemo, useEffect } from "react";
import { CalendarDays } from "lucide-react";
import {
  insideHours,
  reportWindow,
  type ReportHours,
  yearOffsets,
  upcoming,
  type CalendarRule,
} from "../../server/operations/calendar";
import type { Routines } from "../../server/operations/routines";
import {
  missedReportNotice,
  policies,
  policyLabels,
  recovery,
  describeRecovery,
  type Policy,
} from "../../server/reports/reportRecovery";
import "./reports.css";
type Entry = ReturnType<Routines["list"]>[string];
const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
const zones = [
  ...new Set([local, "UTC", ...Intl.supportedValuesOf("timeZone")]),
];
export function ReportSchedule({
  person,
  onCalendar,
  entry,
  send,
  busy,
}: {
  person: string;
  onCalendar?: (rule: CalendarRule, editing: boolean, stamp: number) => void;
  entry?: Entry;
  send: (a?: object) => Promise<unknown>;
  busy: boolean;
}) {
  const [previewed, preview] = useState("");
  const [rule, set] = useState<CalendarRule>(
    entry?.rule ?? {
      zone: local,
      time: "09:00",
      days: onCalendar ? [1] : [1, 2, 3, 4, 5],
    },
  );
  const [inquiries, watchReplies] = useState(!!entry?.inquiries);
  const [metric, pick] = useState<string>(entry?.source?.metric ?? "");
  const [trigger, when] = useState<string>(entry?.source?.trigger ?? "arrival");
  const [keyText, key] = useState(entry?.source?.publicKey ?? "");
  const publicKey = keyText.trim();
  const invalidKey =
    !!metric &&
    !!publicKey &&
    !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----$/.test(
      publicKey,
    );
  const source = metric
    ? { metric, trigger, publicKey: publicKey || undefined }
    : undefined;
  const [hoursRule, limit] = useState<ReportHours | undefined>(entry?.hours);
  const invalidHours =
    (inquiries && !hoursRule) ||
    (!!hoursRule && !insideHours(hoursRule, rule.time));
  const [policy, choose] = useState<Policy>(entry?.policy ?? "review");
  const [hours, delay] = useState(48);
  const [stamp, refresh] = useState(Date.now);
  const [notice, say] = useState("");
  const [editing, edit] = useState(!entry);
  useEffect(() => {
    if (entry && !editing) {
      set(entry.rule);
      choose(entry.policy);
      limit(entry.hours);
      watchReplies(!!entry.inquiries);
      pick(entry.source?.metric ?? "");
      when(entry.source?.trigger ?? "arrival");
      key(entry.source?.publicKey ?? "");
    }
  }, [entry?.revision, editing]);
  const dates = useMemo(() => {
    try {
      return upcoming(rule, stamp);
    } catch {
      return [];
    }
  }, [rule, stamp]);
  function buildFingerprint(nextStamp: number): string {
    return JSON.stringify([
      rule,
      policy,
      inquiries,
      source,
      hoursRule,
      nextStamp,
      entry?.revision,
    ]);
  }
  const fingerprint = buildFingerprint(stamp);
  useEffect(() => {
    onCalendar?.(rule, editing, stamp);
  }, [rule, editing, stamp, onCalendar]);
  const format = (n: number) =>
    new Date(n).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: rule.zone,
    });
  const enabled = entry?.status === "Scheduled",
    archived = entry?.status === "Archived";
  if (entry?.status === "Employee inactive")
    return (
      <section className="reportSchedule">
        <p role="alert">This employee is inactive. Reports have stopped.</p>
        <button disabled={busy} onClick={() => run("archive")}>
          Archive schedule
        </button>
      </section>
    );
  const windowState = invalidHours
    ? undefined
    : reportWindow(rule.zone, hoursRule, stamp);
  const changed =
    policy !== entry?.policy ||
    JSON.stringify(rule) !== JSON.stringify(entry?.rule);
  const displayedDates =
    enabled && entry
      ? [entry.due, ...upcoming(entry.rule, entry.due, 2)]
      : dates;
  const seasonal =
    entry &&
    entry.zoneOffsets !== yearOffsets(entry.rule.zone, entry.checkedAt);
  const mismatch =
    !editing &&
    !changed &&
    entry &&
    !archived &&
    (seasonal ||
      JSON.stringify(entry.hostDates) !== JSON.stringify(displayedDates));
  const overdue = entry?.status === "Review overdue";
  const missed = overdue && entry.history.find(r =>
    r.slot !== null && r.slot > 0 && r.revision === entry.revision - 1 && r.report === missedReportNotice
  );
  async function run(op: string, receipt?: number) {
    say("");
    const result = await send({
      kind: "routine",
      person,
      revision: entry?.revision ?? 0,
      op,
      hours: op === "draft" ? hoursRule : undefined,
      inquiries:
        (op === "draft" || op === "enable") && inquiries ? true : undefined,
      source: op === "draft" ? source : undefined,
      installation: op === "enable" ? entry?.source?.installation : undefined,
      policy: op === "draft" ? policy : undefined,
      rule: op === "draft" ? rule : undefined,
      preview: op === "enable" ? dates : undefined,
      receipt,
    });
    refresh(Date.now());
    if (result) {
      edit(false);
      say(
        (
          {
            draft: "Draft saved. Review the dates before enabling.",
            once: metric
              ? "Checked for new reports. See history."
              : "Report created for your review.",
            review: "Marked as reviewed.",
            acknowledge: "Missed report acknowledged. Reports remain paused.",
            enable: "Schedule enabled.",
            pause: "Schedule paused.",
            skip: "Next report skipped.",
            archive: "Schedule archived.",
          } as Record<string, string>
        )[op],
      );
    } else
      say(
        onCalendar
          ? ""
          : "Could not save. Refresh Team and check run controls.",
      );
  }
  return (
    <details
      open={onCalendar ? true : undefined}
      className="reportSchedule"
      onToggle={(e) => {
        if (e.target === e.currentTarget && e.currentTarget.open && !onCalendar)
          refresh(Date.now());
      }}
    >
      <summary>
        <CalendarDays size={16} />{" "}
        {inquiries
          ? "Inquiry reviews and digest"
          : metric
            ? metric + " report"
            : "Assignment report"}{" "}
        · {entry?.status ?? "Off"}
      </summary>
      {inquiries && (
        <p>
          Local Sales · New recorded replies are grouped at the next host check
          during working hours. A separate digest runs on your chosen days even
          with no new replies. You review both in history. Enable Sales before
          activation. No inbox access, AI calls or sends.{" "}
          {entry?.pendingReplies
            ? entry.pendingReplies + " replies queued."
            : ""}
        </p>
      )}
      {!onCalendar && !metric && !inquiries && (
        <p>
          See open work and blockers in this profile. Only local project details
          are used. No AI calls or outgoing messages.
        </p>
      )}
      {!enabled && (!onCalendar || entry) && (
        <p className="reportOff">
          {archived
            ? "Archived."
            : entry?.status === "Paused"
              ? "Reports paused."
              : "Reports off."}{" "}
          No scheduled reports will run. Direct assignments still work.
        </p>
      )}
      {enabled && entry && entry.due <= stamp && (
        <p role="status">
          A report is due. Refresh history after the next host check. Paused
          employees and offices wait until resumed.
        </p>
      )}
      {overdue && (
        <section className="missedReport" aria-label="Missed report">
          <strong>Report missed</strong>
          <p>{missed && missed.slot ? "First missed deadline · " +
            new Date(missed.slot).toLocaleString(undefined, { timeZone: entry.rule.zone, dateStyle: "medium", timeStyle: "short" }) +
            " (" + entry.rule.zone + ")." : "Deadline unavailable. Refresh history."}</p>
          <p>The recovery window closed. No draft was created. Acknowledging this keeps reports paused and skips the missed dates.</p>
          <div className="reportActions">
            <button className="hot" disabled={busy || !missed} onClick={() => missed && run("acknowledge", missed.id)}>
              Acknowledge and keep paused
            </button>
            <button disabled={busy} onClick={() => run("archive")}>Archive schedule</button>
          </div>
        </section>
      )}
      {editing && !enabled ? (
        <fieldset disabled={busy}>
          <legend>Report settings</legend>
          <label>
            Report type
            <select
              value={inquiries ? "inquiries" : metric}
              onChange={(e) => {
                const inquiry = e.target.value === "inquiries";
                watchReplies(inquiry);
                if (inquiry) {
                  pick("");
                  key("");
                  choose("review");
                  limit({ start: "09:00", end: "17:00" });
                  set({ ...rule, days: [5], time: "16:00" });
                  return;
                }
                pick(e.target.value);
                if (e.target.value && policy === "replay") choose("merge");
                if (e.target.value !== metric) key("");
              }}
            >
              <option value="">Open assignments</option>
              <option value="inquiries">
                Sales · Inquiry reviews and digest
              </option>
              {["Visits", "Leads", "Orders", "Tickets"].map((m) => (
                <option key={m} value={m}>
                  {m} · Monthly comparison
                </option>
              ))}
            </select>
          </label>
          {metric && (
            <>
              <label>
                When to compare
                <select value={trigger} onChange={(e) => when(e.target.value)}>
                  <option value="arrival">On arrival + scheduled check</option>
                  <option value="scheduled">At the scheduled check only</option>
                </select>
              </label>
              <details
                className="metricKey"
                open={publicKey ? true : undefined}
              >
                <summary>Connect a signed source (optional)</summary>
                <label>
                  Ed25519 public key
                  <textarea
                    rows={4}
                    maxLength={200}
                    autoComplete="off"
                    value={keyText}
                    onChange={(e) => key(e.target.value)}
                  />
                </label>
                <small>
                  Public PEM only. Leave empty for manual entry. Saving a new
                  draft replaces the connector ID.
                </small>
                {invalidKey && (
                  <p role="alert">
                    Enter a public key only. Never paste a private key.
                  </p>
                )}
              </details>
            </>
          )}
          <p>
            {metric && trigger === "arrival"
              ? "Safety check days"
              : "Report days"}
          </p>
          <div className="reportDays">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d, i) => (
              <button
                type="button"
                key={d}
                aria-pressed={rule.days.includes(i)}
                onClick={() =>
                  set({
                    ...rule,
                    days: rule.days.includes(i)
                      ? rule.days.filter((x) => x !== i)
                      : [...rule.days, i].sort(),
                  })
                }
              >
                {d}
              </button>
            ))}
          </div>
          <label>
            Local time
            <input
              type="time"
              value={rule.time}
              onChange={(e) => set({ ...rule, time: e.target.value })}
            />
          </label>
          <label>
            Time zone
            <select
              value={rule.zone}
              onChange={(e) => set({ ...rule, zone: e.target.value })}
            >
              {[...new Set([rule.zone, ...zones])].map((z) => (
                <option key={z}>{z}</option>
              ))}
            </select>
          </label>
          <label>
            Automatic working hours
            <select
              value={hoursRule ? "limited" : "all"}
              onChange={(e) =>
                limit(
                  e.target.value === "all"
                    ? undefined
                    : { start: "09:00", end: "17:00" },
                )
              }
            >
              <option value="all">All day</option>
              <option value="limited">Set daily hours</option>
            </select>
          </label>
          {hoursRule && (
            <>
              <div className="shiftTimes">
                <label>
                  Opens
                  <input
                    type="time"
                    value={hoursRule.start}
                    onChange={(e) =>
                      limit({ ...hoursRule, start: e.target.value })
                    }
                  />
                </label>
                <label>
                  Closes
                  <input
                    type="time"
                    value={hoursRule.end}
                    onChange={(e) =>
                      limit({ ...hoursRule, end: e.target.value })
                    }
                  />
                </label>
              </div>
              {invalidHours ? (
                <p role="alert">
                  Use two different times and put the report check inside these
                  hours. Closing time is excluded.
                </p>
              ) : (
                <small>
                  Daily in {rule.zone}.{" "}
                  {hoursRule.end < hoursRule.start
                    ? "Overnight hours end the next day. Report days refer to the check time."
                    : ""}{" "}
                  Manual checks are still available.
                </small>
              )}
            </>
          )}
          {inquiries && !hoursRule && (
            <p role="alert">Set working hours for inquiry reviews.</p>
          )}
          <label>
            If the host misses a report
            <select
              value={policy}
              onChange={(e) => choose(e.target.value as Policy)}
            >
              {policies
                .filter((p) => !inquiries || p === "review")
                .filter((p) => !metric || p !== "replay")
                .map((p) => (
                  <option key={p} value={p}>
                    {policyLabels[p]}
                  </option>
                ))}
            </select>
          </label>
        </fieldset>
      ) : null}
      {!archived || editing ? (
        onCalendar && editing && previewed !== fingerprint ? (
          <button
            type="button"
            className="hot"
            disabled={busy || invalidKey || invalidHours || dates.length !== 3}
            onClick={() => {
              const now = Date.now();
              refresh(now);
              preview(buildFingerprint(now));
            }}
          >
            Preview schedule
          </button>
        ) : (
          <div className="reportPreview">
            <strong>
              {hoursRule
                ? "Daily · " +
                  hoursRule.start +
                  "–" +
                  hoursRule.end +
                  " · " +
                  rule.zone
                : "All day"}
            </strong>
            {windowState?.start && !windowState.open ? (
              <small>
                Outside working hours. Next opening {format(windowState.start)}.
                Automatic checks wait for this host.
              </small>
            ) : null}
            <small>Overdue reviews appear in Decisions for the owner.</small>
            {metric && (
              <section>
                <strong>
                  {metric} ·{" "}
                  {trigger === "arrival"
                    ? "Compare on arrival"
                    : "Scheduled comparison"}
                </strong>
                <p>
                  {trigger === "arrival"
                    ? hoursRule
                      ? "New totals wait until working hours. Pending edits combine by month."
                      : "Compare new monthly totals immediately, including outside check hours."
                    : "Use the newest revision per month at the next check."}{" "}
                  No new report means no draft. Local only, zero AI tokens.
                  Results stay here for owner review.
                </p>
                {publicKey ? (
                  <p>
                    Signed reports and owner entry.{" "}
                    {entry?.source?.fingerprint && !editing && (
                      <>
                        Key fingerprint <code>{entry.source.fingerprint}</code>
                        <br />
                        Installation <code>{entry.source.installation}</code>
                      </>
                    )}
                  </p>
                ) : (
                  <p>Owner entry only. No connector access.</p>
                )}
                {!!entry?.pendingMonths && entry.source?.metric === metric && (
                  <p>
                    {entry.pendingMonths} pending month(s).{" "}
                    {trigger === "arrival" && !enabled
                      ? "Enabling processes pending reports during working hours."
                      : ""}
                  </p>
                )}
              </section>
            )}
            <strong>
              {enabled ? "Next three dates" : "If enabled · Next three dates"} ·{" "}
              {rule.zone}
            </strong>
            {mismatch && (
              <p role="alert">
                The host and browser disagree{" "}
                {seasonal
                  ? "on time zone rules over the next year"
                  : "on upcoming dates"}
                . The host shows {entry.hostDates.map(format).join(" · ")} in
                your selected zone. Refresh history. If the difference persists,
                update the host and browser time zone data or choose UTC.
                {enabled
                  ? " Pause reports before changing the schedule."
                  : " Reports remain off."}
              </p>
            )}
            {(enabled && entry ? entry.hostDates : dates).map((n) => (
              <div key={n}>{format(n)}</div>
            ))}
            {!dates.length && <span>Choose a day and time.</span>}
            <small>
              Runs while this host is available. Clock changes use the first
              valid minute after a gap and the first occurrence of a repeated
              time.
            </small>
            <strong>{policyLabels[policy]}</strong>
            <small>
              {policy === "review" ? (
                "One current report if less than 24 hours late. Stop for review after 24 hours or when another date is due."
              ) : (
                <>
                  {policy === "skip"
                    ? "Skip reports at least 15 minutes late. Record the skipped dates in history."
                    : policy === "merge"
                      ? "After 15 minutes, create one current report listing all missed dates."
                      : "After 15 minutes, count recorded work events for each period and include current assignments once."}{" "}
                  Stop for review after 72 hours or when a fourth date is due.
                </>
              )}
            </small>
            {dates.length === 3 && (
              <details className="rehearsal">
                <summary>Test time offline</summary>
                {metric && (
                  <small>
                    Assumes a new report is waiting. Without an update the check
                    skips.
                  </small>
                )}
                <label>
                  Hours after the first due time
                  <select
                    value={hours}
                    onChange={(e) => delay(Number(e.target.value))}
                  >
                    {[1, 24, 48, 72].map((n) => (
                      <option key={n} value={n}>
                        {n === 1 ? "1 hour" : n + " hours"}
                      </option>
                    ))}
                  </select>
                </label>
                <p role="status">
                  {describeRecovery(
                    recovery(
                      rule,
                      policy,
                      enabled && entry ? entry.due : dates[0],
                      (enabled && entry ? entry.due : dates[0]) +
                        hours * 3600000,
                    ),
                  )}
                </p>
                <small>Preview only. Nothing runs or changes.</small>
              </details>
            )}
          </div>
        )
      ) : null}
      {enabled && entry?.source && (
        <MetricInput
          key={entry.source.installation}
          source={entry.source}
          busy={busy}
          submit={(input) =>
            send({
              kind: "routine",
              op: "submit",
              person,
              revision: entry.revision,
              installation: entry.source!.installation,
              input,
            })
          }
        />
      )}
      {!overdue && <div className="reportActions">
        {editing && !enabled ? (
          <>
            {(!onCalendar || previewed === fingerprint) && (
              <button
                className="hot"
                disabled={
                  busy || invalidKey || invalidHours || dates.length !== 3
                }
                onClick={() => run("draft")}
              >
                Save report draft
              </button>
            )}
            {entry && (
              <button
                disabled={busy}
                onClick={() => {
                  set(entry.rule);
                  choose(entry.policy);
                  limit(entry.hours);
                  watchReplies(!!entry.inquiries);
                  pick(entry.source?.metric ?? "");
                  when(entry.source?.trigger ?? "arrival");
                  key(entry.source?.publicKey ?? "");
                  edit(false);
                }}
              >
                Cancel edit
              </button>
            )}
          </>
        ) : (
          <>
            {enabled ? (
              <>
                <button disabled={busy} onClick={() => run("pause")}>
                  Pause reports
                </button>
                <button disabled={busy} onClick={() => run("skip")}>
                  Skip next
                </button>
              </>
            ) : (
              <>
                {!archived && (
                  <button
                    className="hot"
                    disabled={
                      busy || changed || !!mismatch || dates.length !== 3
                    }
                    onClick={() => run("enable")}
                  >
                    Enable reports
                  </button>
                )}
                <button
                  disabled={busy}
                  onClick={() => {
                    say("");
                    edit(true);
                  }}
                >
                  {archived ? "New report" : "Edit schedule"}
                </button>
              </>
            )}
            {!archived && (
              <button
                disabled={busy || (enabled && entry.due <= stamp)}
                onClick={() => run("once")}
              >
                Run once
              </button>
            )}
            {!archived && !enabled && (
              <button disabled={busy} onClick={() => run("archive")}>
                Archive schedule
              </button>
            )}
          </>
        )}
      </div>}
      {notice && <p role="status">{notice}</p>}
      {entry && (
        <button
          disabled={busy || editing}
          onClick={async () => {
            await send();
            refresh(Date.now());
          }}
        >
          Refresh history
        </button>
      )}
      {entry?.history.map((r) => (
        <article key={r.id} id={"report-receipt-" + r.id} tabIndex={-1}>
          <ReportEvidence r={r} />
          {!r.reviewed ? (
            <button
              disabled={busy || editing}
              onClick={() => run("review", r.id)}
            >
              Mark reviewed
            </button>
          ) : (
            <small>
              {r.report.startsWith("Skipped") ||
              r.report.includes("No draft generated.") || r.report.startsWith("Schedule archived")
                ? "Recorded"
                : "Reviewed"}
            </small>
          )}
        </article>
      ))}
    </details>
  );
}

export function ReportEvidence({ r }: { r: Entry["history"][number] }) {
  return (
    <>
      {" "}
      <small>
        {new Date(r.created).toLocaleString()} ·{" "}
        {r.snapshot?.trigger === "arrival"
          ? "Report arrived"
          : r.slot
            ? "Scheduled"
            : "Manual"}
      </small>
      {r.snapshot && (
        <small>
          Saved rule ·{" "}
          {r.snapshot.hours &&
            r.snapshot.hours.start + "–" + r.snapshot.hours.end + " daily · "}
          {r.snapshot.rule.time} · {r.snapshot.rule.zone} ·{" "}
          {policyLabels[r.snapshot.policy]} ·{" "}
          {r.snapshot.rule.days
            .map((d) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d])
            .join(", ")}
          {r.snapshot.slots.map((slot) => (
            <span key={slot}>
              {" "}
              · Due{" "}
              {new Date(slot).toLocaleString(undefined, {
                dateStyle: "medium",
                timeStyle: "short",
                timeZone: r.snapshot!.rule.zone,
              })}
            </span>
          ))}
        </small>
      )}
      <p>{r.report}</p>
      {!r.snapshot && <small>Saved schedule unavailable.</small>}
    </>
  );
}
