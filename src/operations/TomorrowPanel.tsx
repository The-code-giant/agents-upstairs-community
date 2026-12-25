import { useLayoutEffect, useRef, useState } from "react";
import { rehearse } from "./tomorrow";
import type { Row } from "./dutyLookup";
export function TomorrowPanel({
  data,
  zone,
  busy,
  stale,
  close,
  select,
}: {
  data: Parameters<typeof rehearse>[0];
  zone: string;
  busy: boolean;
  stale: boolean;
  close: () => void;
  select: (row: Row) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [offline, set] = useState(false);
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  const { start, lines } = rehearse(data, Date.now(), zone, offline);
  const format = (ms: number, time = false) =>
    new Date(ms).toLocaleString(undefined, {
      timeZone: zone,
      ...(time
        ? { weekday: "short", hour: "numeric", minute: "2-digit" }
        : { dateStyle: "full" }),
    });
  return (
    <dialog
      ref={dialog}
      className="dayPreview"
      aria-labelledby="dayTitle"
      onCancel={close}
    >
      <header>
        <h2 id="dayTitle">Preview tomorrow</h2>
        <button onClick={close}>Close</button>
      </header>
      <p>
        {format(start)} · {zone.replaceAll("_", " ")}
      </p>
      {stale ? (
        <p role="alert">
          Schedule unavailable. Close and refresh the office before previewing.
        </p>
      ) : (
        <>
          <label>
            <input
              type="checkbox"
              checked={offline}
              onChange={(e) => set(e.target.checked)}
            />{" "}
            What if the office stays offline until 11:59 pm tomorrow?
          </label>
          <p role="status">
            {offline ? "On return" : "Normal day"} ·{" "}
            {lines.filter((x) => x.attention).length} for review · 0 AI tokens
          </p>
          {!lines.length && (
            <p>
              No saved routines yet. Choose a teammate and save a report or
              heartbeat to see it here.
            </p>
          )}
          {lines.map(({ row, time, note, attention }) => (
            <button
              key={row.person + row.kind}
              className="dayLine"
              disabled={busy}
              data-alert={attention}
              onClick={() => select(row)}
            >
              <strong>
                {row.name} · {row.kind}
              </strong>
              <span>
                {time
                  ? format(time, true)
                  : row.status === "Active"
                    ? ""
                    : row.status}
              </span>
              <small>{note}</small>
            </button>
          ))}
          <p>
            Saved routines only. Times assume the current rules and no new
            arrivals. This preview sends nothing and starts no work.
          </p>
        </>
      )}
    </dialog>
  );
}
