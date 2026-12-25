import { useState } from "react";
import { api } from "../api";
import type { rehearseHandoff } from "../../server/templates/handoffPractice";
import { ArrowRightLeft, Check, Pause } from "lucide-react";

type Result = Awaited<ReturnType<typeof rehearseHandoff>>;
const names = { codex: "Codex", antigravity: "Antigravity" };
const cases = {
  quota: [
    "Primary reaches its limit",
    "The alternate finishes the draft using the same evidence.",
  ],
  partial: [
    "A reply was interrupted",
    "The provider started an answer before reaching its limit. The unfinished reply was discarded. Check provider activity before starting a new request.",
  ],
  shared: [
    "Both share a quota",
    "Both use the same allowance. Wait for capacity before starting a new run.",
  ],
  revoked: [
    "Access is withdrawn",
    "Permission changed. Review access before trying again.",
  ],
  budget: [
    "Only one attempt fits",
    "The original allowance cannot cover another attempt. Review the budget.",
  ],
  denied: [
    "Permission is denied",
    "Switching providers cannot override a refusal. Review permissions.",
  ],
  exhausted: [
    "Both reach their limits",
    "Both approved routes were tried once. Wait for capacity before starting again.",
  ],
  unknown: [
    "Usage is missing",
    "The first attempt keeps its reservation. Enough remains for a second attempt.",
  ],
} as const;
export function HandoffPractice() {
  const [primary, pick] = useState<Result["primary"]>("codex");
  const [scenario, select] = useState<Result["scenario"]>("quota");
  const [result, show] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const [error, warn] = useState(false);
  async function run() {
    if (busy) return;
    setBusy(true);
    show(undefined);
    warn(false);
    try {
      const response = await api("/api/handoff-practice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ primary, scenario }),
      });
      if (!response.ok) throw Error();
      show(await response.json());
    } catch {
      warn(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="handoffPractice">
      <summary>
        <ArrowRightLeft size={16} />
        Practice a provider switch
      </summary>
      <p>
        Try a fictional bakery’s sales draft. This simulation uses no AI,
        changes no settings and never contacts a customer.
      </p>
      <div className="practiceControls">
        <label>
          Start with
          <select
            disabled={busy}
            value={primary}
            onChange={(e) => {
              pick(e.target.value as Result["primary"]);
              show(undefined);
              warn(false);
            }}
          >
            {Object.entries(names).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          What happens?
          <select
            disabled={busy}
            value={scenario}
            onChange={(e) => {
              select(e.target.value as Result["scenario"]);
              show(undefined);
              warn(false);
            }}
          >
            {Object.entries(cases).map(([k, v]) => (
              <option key={k} value={k}>
                {v[0]}
              </option>
            ))}
          </select>
        </label>
        <button className="btn" type="button" disabled={busy} onClick={run}>
          {busy ? "Running…" : "Run practice"}
        </button>
      </div>
      {error && <p role="alert">Couldn’t run the exercise. Try again.</p>}
      <div role="status" aria-live="polite">
        {result && (
          <div className="routeStory">
            <strong>
              {result.output ? (
                <>
                  <Check size={16} />
                  Draft ready for review
                </>
              ) : (
                <>
                  <Pause size={16} />
                  Stopped safely
                </>
              )}
            </strong>
            <p>{cases[result.scenario][1]}</p>
            <ol>
              {result.attempts.map((a) => (
                <li key={a.provider}>
                  <b>{a.provider==="ollama"?"Ollama":a.provider==="lmstudio"?"LM Studio":names[a.provider]}</b>
                  <span>
                    {a.status === "quota-partial" ? "Interrupted" : a.status === "quota"
                      ? "At limit"
                      : a.status === "ok"
                        ? "Drafted"
                        : "Refused"}
                  </span>
                  <span>
                    {a.tokens == null ? "Usage unknown" : a.tokens + " tokens"}
                  </span>
                </li>
              ))}
            </ol>
            <p>
              <b>Saved evidence</b> · {result.evidence}
            </p>
            {result.output && (
              <p>
                <b>Internal draft</b> · {result.output}
              </p>
            )}
            <small>
              Simulated usage · {result.reported} reported
              {result.reserved
                ? " · " + result.reserved.toLocaleString("en-US") + " reserved"
                : ""}{" "}
              · No live runs
            </small>
          </div>
        )}
      </div>
    </details>
  );
}
