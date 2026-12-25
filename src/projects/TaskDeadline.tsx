import { useRef, useState } from "react";
import { CalendarClock } from "lucide-react";
import type { WorkProject } from "./taskHandoff";
import type { OfficeService } from "../../server/operations/officeService";
import "./taskDeadline.css";

export function displayTime(at: number) {
  return new Date(at).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "shortOffset",
  });
}
function local(at: number) {
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
// A wall-clock time may occur twice, or not at all, during zone transitions.
export function instants(value: string) {
  const utc = Date.parse(value + "Z");
  if (!Number.isFinite(utc)) return [];
  const offsets = new Set(
    [-1, 0, 1].map((d) => new Date(utc + d * 86400000).getTimezoneOffset()),
  );
  return [...offsets]
    .map((offset) => utc + offset * 60000)
    .filter((t) => t >= 0 && t <= 253402300799999 && local(t) === value)
    .sort((a, b) => a - b);
}
type Props = {
  p: WorkProject;
  ticket: WorkProject["tickets"][number];
  busy: boolean;
  send: (
    action: object,
  ) => Promise<ReturnType<OfficeService["view"]> | undefined>;
};
export function TaskDeadline({ p, ticket, busy, send }: Props) {
  const saved = p.deadlines[ticket.id];
  const due = saved?.due ?? null;
  const version = saved?.version ?? 0;
  const [edit, set] = useState<{
    value: string;
    chosen?: number;
    revision: number;
    version: number;
  }>();
  const [message, notify] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const locked = ticket.accepted || ["Canceled", "Complete"].includes(p.state);
  const changed =
    edit && (edit.revision !== p.revision || edit.version !== version);
  const options = edit ? instants(edit.value) : [];
  const selected =
    options.length === 1 ? options[0] : options.find((t) => t === edit?.chosen);
  function begin() {
    notify("");
    set({
      value: due === null ? "" : local(due),
      chosen: due ?? undefined,
      version,
      revision: p.revision,
    });
  }
  function close() {
    set(undefined);
    requestAnimationFrame(() => button.current?.focus());
  }
  async function commit(at: number | null) {
    if (!edit || busy || changed || locked || at === due) return;
    const next = await send({
      kind: "taskDeadline",
      project: p.id,
      ticket: ticket.id,
      revision: edit.revision,
      version: edit.version,
      due: at,
    });
    if (!next) {
      notify(
        "Could not confirm the change. Check the latest deadline before trying again.",
      );
      return;
    }
    notify(at === null ? "Task deadline removed." : "Task deadline saved.");
    close();
  }
  if (locked && !saved && !edit) return null;
  return (
    <div className="taskDeadline" data-late={saved?.late}>
      <div>
        <CalendarClock size={17} />
        <strong>Task deadline</strong>
        {!locked && !edit && (
          <button type="button" ref={button} disabled={busy} onClick={begin}>
            {due === null ? "Set deadline" : "Edit deadline"}
          </button>
        )}
      </div>
      {due !== null && (
        <time dateTime={new Date(due).toISOString()}>
          {saved?.late ? "Overdue · " : ""}
          {displayTime(due)}
        </time>
      )}
      {edit && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (selected !== undefined) void commit(selected);
          }}
        >
          <label>
            Due in {Intl.DateTimeFormat().resolvedOptions().timeZone}
            <input
              type="datetime-local"
              min={local(0)}
              autoFocus
              required
              value={edit.value}
              disabled={busy || locked}
              onChange={(e) =>
                set({ ...edit, value: e.target.value, chosen: undefined })
              }
            />
          </label>
          {edit.value && !options.length && (
            <p role="alert">
              This local time does not exist. Choose another time.
            </p>
          )}
          {options.length > 1 && (
            <label>
              This time occurs twice. Choose an offset
              <select
                value={selected ?? ""}
                required
                onChange={(e) =>
                  set({ ...edit, chosen: Number(e.target.value) })
                }
              >
                <option value="">Choose time</option>
                {options.map((at) => (
                  <option key={at} value={at}>
                    {displayTime(at)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {selected !== undefined && (
            <small>
              {displayTime(selected)}
              {selected <= Date.now() ? " · Already past" : ""}
            </small>
          )}
          <small>
            Only flags overdue work in Decisions. The project target and
            scheduled runs stay the same.
          </small>
          {locked ? (
            <p role="alert">This task is closed.</p>
          ) : changed ? (
            <p role="alert">
              The task changed. Check the latest deadline.{" "}
              <button type="button" onClick={begin}>
                Load latest
              </button>
            </p>
          ) : (
            <>
              <button
                className="btn"
                disabled={busy || selected === undefined || selected === due}
              >
                Save deadline
              </button>
              {due !== null && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void commit(null)}
                >
                  Remove deadline
                </button>
              )}
            </>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              notify("");
              close();
            }}
          >
            Cancel edit
          </button>
        </form>
      )}
      {saved && !edit && (
        <details className="dueHistory">
          <summary>Deadline history</summary>
          {saved.history.map((entry) => (
            <div key={entry.version}>
              <small>
                Change {entry.version} · {displayTime(entry.changed)}
              </small>
              {entry.due === null
                ? "Deadline removed"
                : "Due " + displayTime(entry.due)}
            </div>
          ))}
        </details>
      )}
      {message && <small role="status">{message}</small>}
    </div>
  );
}
