import { useState } from "react";
import { AlarmClock } from "lucide-react";
import type { OfficeService } from "../../server/operations/officeService";
import { milestoneLabel, type Milestone } from "./milestone";
import "./milestone.css";
type View = ReturnType<OfficeService["view"]>;
type Project = View["projects"][number];
export function readCheckpoint(form: FormData) {
  const target = form.get("milestoneTarget");
  if (!target) return;
  return {
    target,
    deadline: new Date(String(form.get("milestoneTime"))).getTime(),
  };
}
export function MilestoneFields({
  optional = false,
  draft = true,
  initial,
}: {
  optional?: boolean;
  draft?: boolean;
  initial?: Milestone["target"];
}) {
  const [target, choose] = useState<string>(
    optional ? "" : (initial ?? (draft ? "draft" : "ready")),
  );
  const [time, set] = useState("");
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <div className="milestoneFields">
      <label>
        Pause if the team misses
        <select
          name="milestoneTarget"
          value={target}
          onChange={(e) => choose(e.target.value)}
        >
          {optional && <option value="">Off · Reminders only</option>}
          {draft && <option value="draft">First shared draft</option>}
          <option value="ready">Ready for your review</option>
        </select>
      </label>
      {target && (
        <>
          <label>
            Checkpoint time · {zone}
            <input
              type="datetime-local"
              required
              name="milestoneTime"
              value={time}
              onChange={(e) => set(e.target.value)}
            />
          </label>
          {time && <small>{new Date(time).toString()}</small>}
          <small>
            The supervisor tracks this checkpoint. If it’s missed, one decision
            goes to you. A running step may finish. No new steps start until you
            decide.
          </small>
        </>
      )}
    </div>
  );
}
export function MilestoneControl({
  p,
  data,
  busy,
  send,
}: {
  p: Project;
  data: View;
  busy: boolean;
  send: (a: object) => Promise<View | undefined>;
}) {
  const w = p.watch;
  const lead = data.people.find((e) => e.id === w?.lead);
  const alert = p.checkpointWaiting;
  const closed = ["Complete", "Canceled"].includes(p.state);
  const [open, edit] = useState(false);
  const active = !!w && !w.released && (!w.delivered || alert);
  const canEdit = !closed && p.state !== "Ready" && !p.running && !p.afterStep;
  const stamp = (at: number) => new Date(at).toLocaleString();
  async function apply(watch?: ReturnType<typeof readCheckpoint>) {
    if (
      !window.confirm(
        (watch
          ? "Check " +
            (watch.target === "draft"
              ? "the first shared draft"
              : "the reviewed result") +
            " by " +
            new Date(watch.deadline).toString() +
            "?"
          : "Remove this checkpoint?") +
          " Eligible work may continue immediately within the existing limits.",
      )
    )
      return;
    if (
      await send({
        kind: "monitor",
        id: p.id,
        revision: p.revision,
        prior: w?.id ?? null,
        watch,
        confirm: true,
      })
    )
      edit(false);
  }
  if (!w && !canEdit) return null;
  const minutes = w
    ? Math.max(0, Math.floor((Date.now() - w.deadline) / 60000))
    : 0;
  return (
    <section
      className="milestone"
      data-alert={alert}
      aria-label="Delivery checkpoint"
    >
      {w && (
        <>
          <strong>
            <AlarmClock size={16} />
            {w.released
              ? "Checkpoint removed"
              : w.delivered
                ? w.raised || w.delivered > w.deadline
                  ? "Delivered late"
                  : "Milestone met"
                : closed
                  ? "Checkpoint closed"
                  : alert
                    ? "Missed checkpoint"
                    : "Monitoring delivery"}
          </strong>
          <p>
            {milestoneLabel(w.target)} · {stamp(w.deadline)}
          </p>
          <small>
            Recovery lead · {lead?.name ?? "Former employee"}
            {lead?.availability.held ? " (paused)" : ""}
            {w.delivered ? " · Delivered " + stamp(w.delivered) : null}
          </small>
          {alert && (
            <p role="status">
              {!w.delivered &&
                (minutes < 1
                  ? "Just due"
                  : minutes < 60
                    ? minutes + " min overdue"
                    : Math.floor(minutes / 60) + " h overdue") + " · "}
              Your decision is needed.{" "}
              {p.running
                ? "The current step can finish."
                : p.state === "Ready"
                  ? "Review the result below."
                  : w.delivered
                    ? "Check the late draft, then release the checkpoint."
                    : "Set a new time, remove this checkpoint or cancel the project."}{" "}
              {p.state !== "Ready" && "Further runs are on hold."}
            </p>
          )}
        </>
      )}
      {canEdit && (
        <div className="milestoneButtons">
          {!(alert && w?.delivered) && (
            <button type="button" disabled={busy} onClick={() => edit(!open)}>
              {open
                ? "Cancel edit"
                : active
                  ? "Change checkpoint"
                  : "Add checkpoint"}
            </button>
          )}
          {active && (
            <button type="button" disabled={busy} onClick={() => apply()}>
              Remove checkpoint
            </button>
          )}
        </div>
      )}
      {canEdit && open && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void apply(readCheckpoint(new FormData(e.currentTarget)));
          }}
        >
          <MilestoneFields
            initial={active ? w?.target : undefined}
            draft={!p.log.some((e) => e.kind === "draft")}
          />
          <button type="submit" disabled={busy}>
            Save checkpoint
          </button>
        </form>
      )}
    </section>
  );
}
