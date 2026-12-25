import { useState } from "react";
import type { Hours } from "../../server/operations/workflowHours";
import "./workflowHours.css";
export function WorkflowHours({
  hours,
  load,
}: {
  hours: Hours & { quiet: boolean };
  load: (body: object) => Promise<boolean>;
}) {
  const [saving, set] = useState(false),
    [message, notify] = useState("");
  return (
    <details className="workflowHours">
      <summary>
        Automatic workflow quiet hours ·{" "}
        {hours.enabled
          ? hours.start + "–" + hours.end + " " + hours.zone
          : "Off"}
      </summary>
      {hours.quiet && (
        <strong>Quiet hours are active. New automatic runs are waiting.</strong>
      )}
      <p>
        Hold incoming events and automatic pipeline checks each day. Manual work
        and employee reminders stay available. Running steps can finish.
      </p>
      <form
        key={hours.revision}
        onChange={() => notify("")}
        onSubmit={async (e) => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          const rule = {
            enabled: fields.has("enabled"),
            start: String(fields.get("start")),
            end: String(fields.get("end")),
            zone: String(fields.get("zone")).trim(),
            revision: hours.revision,
          };
          if (rule.start === rule.end) {
            notify("Choose two different times.");
            return;
          }
          if (
            !confirm(
              (rule.enabled
                ? "Hold automatic starts from " +
                  rule.start +
                  " to " +
                  rule.end +
                  " in " +
                  rule.zone +
                  "?"
                : "Turn off automatic workflow quiet hours?") +
                " Queued work may resume outside quiet hours.",
            )
          )
            return;
          set(true);
          try {
            notify(
              (await load({ kind: "hours", rule, confirm: true }))
                ? "Quiet hours saved."
                : "Could not save. Check the time zone or reload if another tab changed this setting.",
            );
          } finally {
            set(false);
          }
        }}
      >
        <label className="hoursToggle">
          <input
            type="checkbox"
            name="enabled"
            defaultChecked={hours.enabled}
          />
          Enable quiet hours
        </label>
        <label>
          Start quiet hours
          <input type="time" name="start" required defaultValue={hours.start} />
        </label>
        <label>
          End quiet hours
          <input type="time" name="end" required defaultValue={hours.end} />
        </label>
        <label>
          Time zone
          <input
            required
            name="zone"
            list="officeZones"
            defaultValue={hours.zone}
          />
        </label>
        <datalist id="officeZones">
          {["UTC", ...Intl.supportedValuesOf("timeZone")].map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
        <button className="primary" disabled={saving}>
          {saving ? "Saving…" : "Save quiet hours"}
        </button>
      </form>
      <small>
        Uses local clock time, including daylight saving changes. Queued work is
        checked again when the host is running.
      </small>
      {message && <p role="status">{message}</p>}
    </details>
  );
}
