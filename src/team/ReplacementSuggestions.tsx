import "./replacement.css";
import { useEffect, useRef, useState } from "react";
type Suggestion = { id: string; name: string; reason: string; active: number };
type Props = {
  load: () => Promise<Suggestion[]>;
  eligible: string[];
  choose: (id: string) => void;
};

export function ReplacementSuggestions({ load, eligible, choose }: Props) {
  const [status, setStatus] = useState<"idle" | "pending" | "ready" | "error">(
    "idle",
  );
  const [items, setItems] = useState<Suggestion[]>([]);
  const [error, setError] = useState("");
  const req = useRef(0);
  useEffect(
    () => () => {
      req.current += 1;
    },
    [],
  );

  const compare = async () => {
    const id = ++req.current;
    setStatus("pending");
    setError("");
    try {
      const next = await load();
      if (req.current === id) {
        setItems(next);
        setStatus("ready");
      }
    } catch (e) {
      if (req.current === id) {
        setError(e instanceof Error ? e.message : "Unable to load.");
        setStatus("error");
      }
    }
  };

  const allowed = new Set(eligible);
  const matches = items.filter((s) => allowed.has(s.id));
  return (
    <section
      className="replacementChoices"
      aria-label="Replacement suggestions"
      aria-busy={status === "pending"}
    >
      <button type="button" onClick={compare} disabled={status === "pending"}>
        Compare specialists
      </button>
      <small>
        Uses team records only. Choosing someone fills the form for your review.
      </small>
      {status === "pending" && (
        <p role="status" aria-live="polite">
          Loading specialists…
        </p>
      )}
      {status === "error" && (
        <div role="alert">
          {error}{" "}
          <button type="button" onClick={compare}>
            Retry
          </button>
        </div>
      )}
      {status === "ready" &&
        (matches.length ? (
          <ul aria-label="Top matches">
            {matches.map((s) => (
              <li key={s.id}>
                <strong>{s.name} · {s.active} active</strong>
                <span>{s.reason}</span>
                <button type="button" onClick={() => choose(s.id)}>
                  Use {s.name}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status" aria-live="polite">
            No clear match for this task. Choose someone below.
          </p>
        ))}
    </section>
  );
}
