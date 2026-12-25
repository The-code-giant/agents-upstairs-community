import { useState, useRef, useEffect } from "react";
import { api } from "../api";
import type { Notebook } from "../../server/knowledge/notebook";
type Impact = ReturnType<Notebook["preview"]>;
function countLabel(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}
export function CorrectNote({
  original,
  audience,
  busy,
  office,
  id,
  commit,
}: {
  original: string;
  audience: string;
  busy: boolean;
  office: string;
  id: string;
  commit: (text: string, digest: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(original);
  const [impact, setImpact] = useState<Impact>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const launch = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const locked = busy || pending;
  useEffect(() => {
    if (open) (impact ? heading.current : field.current)?.focus();
  }, [open, impact]);
  function cancel() {
    setImpact(undefined);
    setText(original);
    setOpen(false);
    setError("");
    requestAnimationFrame(() => launch.current?.focus());
  }
  if (!open)
    return (
      <button
        ref={launch}
        className="subtle"
        disabled={busy}
        onClick={() => setOpen(true)}
      >
        Correct note
      </button>
    );
  const next = text.trim();
  async function submit() {
    if (locked || next === original.trim() || next.length < 2) return;
    setPending(true);
    setError("");
    try {
      if (impact) {
        if (!(await commit(next, impact.digest))) throw Error();
      } else {
        const res = await api("/api/" + office + "/desk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "previewNoteCorrection",
            id,
            text: next,
          }),
        });
        if (!res.ok) throw Error();
        const result: Impact = await res.json();
        if (
          !/^[a-f0-9]{64}$/.test(result.digest) ||
          ![result.chats, result.projects, result.copies].every(
            (n) => Number.isSafeInteger(n) && n >= 0,
          )
        )
          throw Error();
        setImpact(result);
      }
    } catch {
      setImpact(undefined);
      setError(
        impact
          ? "Couldn’t confirm this change. Check the current note and review again."
          : "Couldn’t check this correction. Check the text and that the note is still available.",
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <section
      className="noteCorrection"
      aria-label="Correct note"
      aria-busy={pending}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !locked) {
          e.preventDefault();
          impact ? setImpact(undefined) : cancel();
        }
      }}
    >
      {impact ? (
        <>
          <h3 tabIndex={-1} ref={heading}>
            Before you save
          </h3>
          <div className="replacement">{next}</div>
          <p>
            <strong>
              {countLabel(impact.chats, "reply", "replies")} ·{" "}
              {countLabel(impact.projects, "project", "projects")}
            </strong>{" "}
            linked directly to the old note.
          </p>
          {!!(impact.chats || impact.projects) && (
            <p>
              Check those replies in Chat. Start affected briefs again in Work.
              Their old evidence will be unavailable.
            </p>
          )}
          {!!impact.copies && (
            <p>
              <strong>
                {countLabel(impact.copies, "shared copy", "shared copies")}
              </strong>{" "}
              will stay unchanged. Review separately in the shared library.
            </p>
          )}
          <p>Check any exported files separately.</p>
        </>
      ) : (
        <label>
          Corrected note
          <textarea
            ref={field}
            maxLength={800}
            value={text}
            disabled={locked}
            onChange={(e) => {
              setText(e.target.value);
              setError("");
            }}
          />
        </label>
      )}
      <p>Same audience and expiry · {audience}</p>
      {error && <p role="alert">{error}</p>}
      <div className="kActions">
        <button
          className="btn"
          disabled={locked || next.length < 2 || next === original.trim()}
          onClick={submit}
        >
          {pending
            ? impact
              ? "Saving…"
              : "Checking…"
            : impact
              ? "Confirm correction"
              : "Review impact"}
        </button>
        {impact && (
          <button
            className="subtle"
            disabled={locked}
            onClick={() => setImpact(undefined)}
          >
            Back to edit
          </button>
        )}
        <button className="subtle" disabled={locked} onClick={cancel}>
          Cancel correction
        </button>
      </div>
    </section>
  );
}
