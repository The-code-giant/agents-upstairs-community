import { useRef, useState, useEffect } from "react";
import { api } from "../api";
import type { Office } from "../contracts";
import type { reviewNotes } from "../../server/knowledge/recallReview";
import "./recallReview.css";
type Matches = ReturnType<typeof reviewNotes>;
export type Choice = {
  digest: string;
  stale?: boolean;
  ids: string[];
  text: string;
  person: string;
  office: Office;
};
export function RecallReview({
  office,
  person,
  name,
  text,
  choice,
  save,
}: {
  office: Office;
  person: string;
  name: string;
  text: string;
  choice?: Choice;
  save: (choice: Choice) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [matches, set] = useState<Matches>();
  const [ids, pick] = useState<string[]>([]);
  const [error, warn] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function preview() {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    warn("");
    set(undefined);
    dialog.current?.showModal();
    try {
      const res = await api("/api/" + office + "/notes", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "reviewNotes", person, text }),
      });
      if (!res.ok) throw Error();
      const data: Matches = await res.json();
      if (controller.signal.aborted) return;
      set(data);
      pick(
        choice
          ? choice.ids.filter((ref) =>
              data.items.some((n) => n.reference === ref),
            )
          : data.items.filter((n) => !n.linkedFrom).map((n) => n.reference),
      );
    } catch {
      if (!controller.signal.aborted)
        warn("Couldn’t check saved notes. Close and try again.");
    }
  }
  return (
    <section className="recallTools">
      {!choice && (
        <small>
          Matching notes are included automatically. Quote a name like “Orion
          North” to include only notes with that phrase.
        </small>
      )}
      <button type="button" disabled={!text} onClick={() => void preview()}>
        {choice
          ? choice.stale
            ? "Notes changed · Review again"
            : choice.text === text
              ? idsLabel(choice.ids.length)
              : "Message edited · Review again"
          : "Preview matching notes"}
      </button>
      <dialog
        ref={dialog}
        aria-label="Notes for this message"
        onClose={(event) => {
          // A previous close event may arrive after a quick keyboard reopen.
          if (!event.currentTarget.open) active.current?.abort();
        }}
      >
        <header>
          <strong>Notes for {name}</strong>
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
        </header>
        <p>
          Choose up to three excerpts for this message. Only selected text and
          its reference travel with your question.
        </p>
        {error ? (
          <p role="alert">{error}</p>
        ) : !matches ? (
          <p role="status">Checking this workspace…</p>
        ) : (
          <>
            {choice && choice.digest !== matches.digest && (
              <p role="status">
                Only notes you selected that still match are checked. Review any
                new versions before including them.
              </p>
            )}
            {!matches.items.length && (
              <p role="status">
                No matching notes. Check any quoted phrases or send without
                notes.
              </p>
            )}
            {matches.items.map((n) => {
              const parent = matches.items.find(
                (x) => x.reference === n.linkedFrom,
              );
              return (
                <label key={n.reference}>
                  <input
                    type="checkbox"
                    checked={ids.includes(n.reference)}
                    disabled={ids.length >= 3 && !ids.includes(n.reference)}
                    onChange={(e) =>
                      pick(
                        e.target.checked
                          ? [...ids, n.reference]
                          : ids.filter((i) => i !== n.reference),
                      )
                    }
                  />
                  <span>
                    <strong>{n.source}</strong> · {n.scope}
                    <small>
                      {parent
                        ? "Related · cited with " +
                          parent.source +
                          " in accepted work by " +
                          name
                        : "Matches your message"}
                    </small>
                    <span>{n.text}</span>
                  </span>
                </label>
              );
            })}
            <footer>
              <button
                type="button"
                onClick={() => {
                  save({ office, person, text, digest: matches.digest, ids });
                  dialog.current?.close();
                }}
              >
                {ids.length
                  ? "Use " +
                    ids.length +
                    (ids.length === 1 ? " note" : " notes")
                  : "Use no notes"}
              </button>
            </footer>
          </>
        )}
      </dialog>
    </section>
  );
}
function idsLabel(n: number) {
  return n === 1 ? "Review 1 selected note" : "Review " + n + " selected notes";
}
