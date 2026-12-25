import { useState, useEffect, useRef } from "react";
import type { Office } from "../contracts";
import type { reviewPage } from "../../server/operations/workflowReviews";
import { api } from "../api";
import "./workflowReviews.css";
type Page = ReturnType<typeof reviewPage>;
export function WorkflowReviews({
  office,
  people,
}: {
  office: Office;
  people: { id: string; name: string }[];
}) {
  const [open, toggle] = useState(location.search === "?review=workflows");
  const [page, set] = useState<Page>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [message, notify] = useState("");
  const [cursor, move] = useState(0);
  const flight = useRef<AbortController | null>(null);
  const heading = useRef<HTMLButtonElement>(null);
  const url = "/api/" + office + "/workflow-reviews";
  async function load(after: number, input?: object) {
    if (flight.current) return;
    const request = new AbortController();
    flight.current = request;
    wait(true);
    fail("");
    notify("");
    let saved = false;
    try {
      if (input) {
        const response = await api(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(12000)]),
        });
        if (!response.ok) throw Error();
        saved = true;
        notify("Decision saved.");
      }
      const res = await api(url + "?after=" + after, {
        cache: "no-store",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)]),
      });
      if (!res.ok) throw Error();
      const data: Page = await res.json();
      if (request.signal.aborted) return;
      set(data);
      move(after);
      if (input || after !== cursor) heading.current?.focus();
    } catch {
      if (request.signal.aborted) return;
      set(undefined);
      fail(
        input && !saved
          ? "Couldn’t confirm this decision. Refresh to check for changed or already reviewed results before trying again."
          : "Couldn’t load workflow results. Refresh to try again.",
      );
    } finally {
      if (flight.current === request) {
        flight.current = null;
        wait(false);
      }
    }
  }
  useEffect(() => {
    if (open) void load(0);
    return () => {
      flight.current?.abort();
      flight.current = null;
    };
  }, [open]);
  return (
    <section className="flowQueue" aria-label="Workflow reviews">
      <div>
        <button
          ref={heading}
          type="button"
          aria-expanded={open}
          onClick={() => {
            if (!busy) toggle(!open);
          }}
          aria-disabled={busy}
        >
          Workflow reviews {open ? "−" : "+"}
        </button>
        {open && (
          <button type="button" disabled={busy} onClick={() => load(0)}>
            Refresh
          </button>
        )}
      </div>
      {open && (
        <>
          <p role="status">{busy ? "Checking results…" : message}</p>
          {error && <p role="alert">{error}</p>}
          {page && !page.items.length && (
            <p>
              {cursor
                ? "No more results on this page."
                : "No workflow results need review."}
            </p>
          )}
          {page?.items.map((m) => (
            <article key={m.id}>
              <small>Started {new Date(m.created).toLocaleString()}</small>
              <h3>{m.objective}</h3>
              {m.steps.map(({ title, event, employee, answer, revision }) => (
                <details key={revision}>
                  <summary>
                    {title} ·{" "}
                    {people.find((p) => p.id === employee)?.name ?? employee}
                  </summary>
                  <p>{answer.deliverable}</p>
                  <b>Uncertainty</b>
                  <p>{answer.uncertainty}</p>
                  <b>Next step</b>
                  <p>{answer.nextStep}</p>
                  <b>Suggested lesson</b>
                  <p>{answer.lesson}</p>
                  <div>
                    {(["reject", "accept", "learn"] as const).map(
                      (choice, i) => (
                        <button
                          type="button"
                          key={choice}
                          disabled={busy}
                          onClick={() =>
                            load(cursor, { id: m.id, event, revision, choice })
                          }
                        >
                          {
                            ["Reject", "Accept only", "Accept and save lesson"][
                              i
                            ]
                          }
                        </button>
                      ),
                    )}
                  </div>
                </details>
              ))}
            </article>
          ))}
          <div>
            {cursor > 0 && (
              <button type="button" disabled={busy} onClick={() => load(0)}>
                Back to first
              </button>
            )}
            {page?.next != null && (
              <button
                type="button"
                disabled={busy}
                onClick={() => load(page.next!)}
              >
                Next workflows →
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
