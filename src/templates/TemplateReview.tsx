import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import type { manageTemplate } from "../../server/templates/templateLifecycle";
import "./templateReview.css";
type Mode = "update" | "rollback" | "detach";
type Review = ReturnType<typeof manageTemplate>;
export function TemplateReview({
  office,
  name,
  installed,
  reload,
}: {
  office: string;
  name: string;
  installed: { name: string; version: string; rollback: boolean };
  reload: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    run = useRef(0);
  const [preview, show] = useState<Review>(),
    [error, warn] = useState(""),
    [mode, select] = useState<Mode>("update"),
    [choices, choose] = useState<Record<string, string>>({}),
    [busy, lock] = useState(false),
    [status, note] = useState("");
  const draft = useRef<unknown>(undefined);
  function reset() {
    run.current++;
    show(undefined);
    warn("");
    choose({});
    lock(false);
  }
  async function review(action: Mode, apply = false, file?: File) {
    const generation = ++run.current;
    lock(true);
    warn("");
    select(action);
    if (!apply) {
      show(undefined);
      choose({});
      draft.current = undefined;
    }
    try {
      if (file) {
        if (file.size > 65536) throw Error("Choose a JSON file up to 64 KB.");
        const data = JSON.parse(await file.text());
        if (run.current !== generation) return;
        draft.current = data;
      }
      const res = await api("/api/" + office + "/company-template", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: action,
          draft: draft.current,
          ...(apply ? { receipt: preview?.receipt, choices } : {}),
        }),
      });
      if (!res.ok) throw Error(await res.text());
      const response = await res.json();
      if (run.current !== generation) return;
      if (apply) {
        dialog.current?.close();
        note(
          action === "detach"
            ? "Template detached."
            : "Template changes saved. The office remains paused.",
        );
        reload();
      } else show(response);
    } catch (e) {
      if (run.current === generation) {
        if (!(
          apply &&
          e instanceof Error &&
          e.message.startsWith("Check reporting lines")
        ))
          show(undefined);
        warn(
          e instanceof SyntaxError
            ? "Choose a valid JSON template."
            : e instanceof Error
              ? e.message
              : "Could not review this version.",
        );
      }
    } finally {
      if (run.current === generation) lock(false);
    }
  }
  const pending =
    preview?.changes.filter((c) => c.conflict && !choices[c.key]).length ?? 0;
  return (
    <>
      <button
        className="btn"
        onClick={() => {
          reset();
          note("");
          dialog.current?.showModal();
        }}
      >
        Manage template · {installed.version}
      </button>
      {status && <p role="status">{status}</p>}
      {createPortal(
        <dialog
          className="templateReview"
          ref={dialog}
          aria-label="Manage template"
          onClose={reset}
        >
          <header>
            <strong>{name}</strong>
            <button className="btn" onClick={() => dialog.current?.close()}>
              Close
            </button>
          </header>
          <p>
            {installed.name} · Installed {installed.version}
          </p>
          <fieldset disabled={busy}>
            <label>
              Review newer JSON file
              <input
                type="file"
                accept=".json"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void review("update", false, file);
                }}
              />
            </label>
            {installed.rollback && (
              <button className="btn" onClick={() => review("rollback")}>
                Review rollback
              </button>
            )}
            <button className="btn" onClick={() => review("detach")}>
              Review detachment
            </button>
          </fieldset>
          {busy && <p role="status">Checking workspace…</p>}
          {error && <p role="alert">{error}</p>}
          {preview && (
            <>
              <h3>
                {mode === "detach"
                  ? "Detach this template?"
                  : (mode === "rollback" ? "Rollback" : "Update") +
                    " · " +
                    preview.from +
                    " → " +
                    preview.to}
              </h3>
              <p>
                {preview.open} open projects · {preview.running} running tasks
              </p>
              <p>
                Keep all {preview.projects} projects, {preview.jobs} work
                records, {preview.missions} workflows and their evidence.
              </p>
              {mode === "detach" ? (
                <p>
                  Remove the template link and pending skill requests for{" "}
                  {preview.remove} employees, plus {preview.removedTimers}{" "}
                  untouched routine suggestions. This cannot be undone here.
                  Your team, independent permissions and edited or active
                  schedules stay in place.
                </p>
              ) : (
                <p>
                  Review each difference. Skill requests stay inactive. No
                  hiring, access grants or schedules will start.
                </p>
              )}
              <fieldset disabled={busy}>
                {preview.changes.map((c) => (
                  <section key={c.key}>
                    <strong>{c.label}</strong>
                    <div>
                      {[
                        ["Installed", c.base],
                        ["Your office", c.current],
                        ["Proposed", c.next],
                      ].map(([label, value]) => (
                        <span key={label}>
                          <small>{label}</small>
                          {value || "None"}
                        </span>
                      ))}
                    </div>
                    {c.supervisor && !c.manual && (
                      <p>
                        Choose the supervisor by their current office name.
                        Review department changes separately.
                      </p>
                    )}
                    {c.department && !c.manual && (
                      <p>
                        Choose where this person belongs. This choice leaves
                        their supervisor unchanged. Future notes shared with
                        that department will be visible to its members.
                      </p>
                    )}
                    {c.manual ? (
                      <p>
                        {c.reason ?? "Keep current. Review separately in Team."}
                      </p>
                    ) : (
                      <label>
                        {c.department
                          ? "Choose department"
                          : c.supervisor
                            ? "Choose supervisor"
                            : c.conflict
                              ? "Resolve conflict"
                              : "Choose value"}
                        <select
                          aria-label={c.label}
                          value={
                            choices[c.key] ??
                            (c.conflict
                              ? ""
                              : c.supervisor || c.department
                                ? "keep"
                                : c.base === c.current
                                  ? "use"
                                  : "keep")
                          }
                          onChange={(e) =>
                            choose({ ...choices, [c.key]: e.target.value })
                          }
                        >
                          {c.conflict && <option value="">Choose one</option>}
                          <option value="keep">
                            {c.supervisor || c.department
                              ? "Keep " + c.current
                              : "Keep my value"}
                          </option>
                          <option value="use">
                            {c.department
                              ? "Use " + c.next
                              : c.supervisor
                                ? "Report to " + c.next
                                : "Use proposed value"}
                          </option>
                        </select>
                      </label>
                    )}
                  </section>
                ))}
                {preview.manual.map((s, i) => (
                  <p key={i}>{s}</p>
                ))}
                {preview.holdReason && <p role="alert">{preview.holdReason}</p>}
                {!!pending && <p role="status">{pending} unresolved</p>}
                <button
                  className="primary"
                  disabled={!!preview.holdReason || !!pending}
                  onClick={() => review(mode, true)}
                >
                  {mode === "detach"
                    ? "Detach and keep history"
                    : "Apply reviewed changes"}
                </button>
              </fieldset>
            </>
          )}
        </dialog>,
        document.body,
      )}
    </>
  );
}
