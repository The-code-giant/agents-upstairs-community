import { useEffect, useId, useState } from "react";
import { api } from "../api";
import type { Office } from "../contracts";
export function ProjectChecklist({
  office,
  name,
  items,
  value,
  change,
  approved,
  approve,
}: {
  office: Office;
  name: string;
  items: Array<{ hash: string; title: string; version: string; id: string }>;
  value: string;
  change: (hash: string) => void;
  approved: string;
  approve: (hash: string) => void;
}) {
  const [result, set] = useState<{
    hash: string;
    steps?: string;
    error?: string;
  }>();
  const [retry, again] = useState(0);
  const selected = items.find((x) => x.hash === value);
  const exists = Boolean(selected);
  const identityId = useId();
  useEffect(() => {
    if (!value || !exists) return;
    const controller = new AbortController();
    set(undefined);
    void (async () => {
      try {
        const res = await api("/api/" + office + "/extensions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind: "previewLoan", hash: value }),
          signal: controller.signal,
        });
        if (!res.ok) throw Error(await res.text());
        const { steps } = await res.json();
        if (!controller.signal.aborted) set({ hash: value, steps });
      } catch (e) {
        if (!controller.signal.aborted)
          set({
            hash: value,
            error:
              e instanceof Error ? e.message : "Could not load this checklist.",
          });
      }
    })();
    return () => controller.abort();
  }, [office, value, exists, retry]);
  return (
    <div className="checklistChoice projectLoan">
      <label>
        Checklist for this project only
        <select value={value} onChange={(e) => change(e.target.value)}>
          <option value="">No temporary access</option>
          {value && !exists && (
            <option disabled value={value}>
              Access changed
            </option>
          )}
          {items.map((x) => (
            <option key={x.hash} value={x.hash}>
              {x.title} · {x.version} · {x.id}
            </option>
          ))}
        </select>
      </label>
      {value ? (
        !selected ? (
          <span role="alert">
            Choose again. The installation or assignment changed.
          </span>
        ) : result?.hash !== value ? (
          <small role="status">Loading checklist…</small>
        ) : result.error ? (
          <span role="alert">
            {result.error}{" "}
            <button
              type="button"
              className="btn"
              onClick={() => again((x) => x + 1)}
            >
              Try again
            </button>
          </span>
        ) : (
          <>
            <p id={identityId} className="checklistIdentity">
              <strong>{selected.title}</strong> · {selected.version} ·{" "}
              {selected.id}
            </p>
            <p style={{ whiteSpace: "pre-wrap" }}>{result.steps}</p>
            <small>
              Only {name} receives these instructions for drafts and revisions
              here. No automatic matching. Access ends when this project closes
              or you revoke it.
            </small>
            <label>
              <input
                type="checkbox"
                checked={approved === value}
                aria-describedby={identityId}
                onChange={(e) => approve(e.target.checked ? value : "")}
              />{" "}
              Allow {name} to use this checklist here
            </label>
          </>
        )
      ) : (
        <small>
          Give {name} temporary instructions without changing their regular
          access.
        </small>
      )}
    </div>
  );
}
