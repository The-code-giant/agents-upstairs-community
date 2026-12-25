import { useState, useEffect } from "react";
import { api } from "../api";
import type { MemoryEvidence } from "../../server/knowledge/chatMemory";
import type { Office } from "../contracts";
export function MemoryReceipt({
  office,
  person,
  message,
  work,
  warned,
  project,
  statuses,
}: {
  office: Office;
  person: string;
  message: string;
  work?: number;
  warned?: boolean;
  project?: string;
  statuses: MemoryEvidence["status"][];
}) {
  const [open, set] = useState(false);
  const [notes, show] = useState<MemoryEvidence[]>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    api("/api/" + office + "/notes", {
      signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        work
          ? { kind: "workEvidence", event: message }
          : project
            ? { kind: "projectEvidence", project, event: message }
            : { kind: "chatEvidence", person, message },
      ),
    })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const data = await r.json();
        if (!signal.aborted) show(data);
      })
      .catch(() => {
        if (!signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [open, office, person, message, project, work]);
  useEffect(() => {
    if (!notes) return;
    const until = Math.min(
      ...notes.map((n) =>
        n.status === "Unavailable" ? Infinity : (n.expires ?? Infinity),
      ),
    );
    if (!isFinite(until)) return;
    const timer = setTimeout(
      () => {
        set(false);
        show(undefined);
      },
      Math.min(2147483647, Math.max(0, until - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [notes]);
  return (
    <div className="memoryReceipt">
      {!warned &&
        (notes?.map((n) => n.status) ?? statuses).some(
          (s) => s !== "Current",
        ) && (
          <strong>
            {work ? (
              "One or more sources changed or became unavailable."
            ) : (
              <>
                Check this {project ? "step" : "reply"}. A saved note changed or
                became unavailable.
              </>
            )}
          </strong>
        )}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          show(undefined);
          fail(false);
          set(!open);
        }}
      >
        {open ? "Hide" : "Review"} {work ? "source history" : "saved notes"} ·{" "}
        {work || statuses.length}
      </button>
      {open && (
        <div role="status">
          {failed ? (
            "Couldn’t check notes. Close and reopen to retry."
          ) : !notes ? (
            "Checking access…"
          ) : (
            <>
              <small>
                {work ? (
                  "Notes and lessons behind this result, including earlier sources."
                ) : (
                  <>
                    Context supplied for this {project ? "step" : "reply"}.
                    Verify facts before acting.
                  </>
                )}
              </small>
              {notes.map((n, i) =>
                n.status === "Unavailable" ? (
                  <p key={i}>
                    {work
                      ? "Source no longer available for reuse"
                      : "Note unavailable"}
                  </p>
                ) : (
                  <div className="memorySource" key={n.revision}>
                    <b>
                      {n.source} · {n.status}
                    </b>
                    <small>
                      {n.scope}
                      {n.recorded &&
                        " · " + new Date(n.recorded).toLocaleDateString()}
                      {n.expires
                        ? " · Available until " +
                          new Date(n.expires).toLocaleString()
                        : n.scope === "lesson"
                          ? " · Until withdrawn"
                          : " · Until removed"}
                    </small>
                    <p>{n.excerpt}</p>
                  </div>
                ),
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
