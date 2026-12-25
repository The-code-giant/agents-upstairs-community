import { useEffect, useRef, useState } from "react";
import type { Score } from "../../server/knowledge/lessonScores";
import type { offlineComparison } from "../../server/knowledge/lessons";
import type { Office } from "../contracts";
import { api } from "../api";
type Reply = ReturnType<typeof offlineComparison>;
const marks = (items: boolean[]) => items.filter(Boolean).length;
export function ScoreCard({
  score,
  sample = false,
}: {
  score: Score;
  sample?: boolean;
}) {
  const { before, after, baseline, candidate } = score;
  return (
    <section tabIndex={-1} className="scoreCard" aria-label="Answer comparison">
      <strong>{sample ? "Scripted answers" : "Owner-entered answers"}</strong>
      <p role="status">
        {score.regressions
          ? "Regression detected"
          : score.gains
            ? "More matches on these two cases"
            : "No additional matches"}
      </p>
      <table>
        <thead>
          <tr>
            <th>Measure</th>
            <th>Before</th>
            <th>After</th>
          </tr>
        </thead>
        <tbody>
          {before.map((pass, i) => (
            <tr key={i}>
              <th scope="row">Case {i + 1}</th>
              <td>{pass ? "Match" : "Miss"}</td>
              <td>{after[i] ? "Match" : "Miss"}</td>
            </tr>
          ))}
          <tr>
            <th scope="row">Matches</th>
            <td>{marks(before)}/2</td>
            <td>{marks(after)}/2</td>
          </tr>
          <tr>
            <th scope="row">Tokens</th>
            <td>{baseline.tokens ?? "—"}</td>
            <td>{candidate.tokens ?? "—"}</td>
          </tr>
          <tr>
            <th scope="row">Seconds</th>
            <td>{baseline.seconds ?? "—"}</td>
            <td>{candidate.seconds ?? "—"}</td>
          </tr>
        </tbody>
      </table>
      <small>
        {sample
          ? "Fictional example."
          : "Reported totals for both cases. A dash means unknown."}{" "}
        Two cases cannot establish general improvement. No AI was run to score
        these answers.
      </small>
    </section>
  );
}
export function AnswerComparison({
  office,
  request,
  busy,
  pending,
}: {
  office: Office;
  request: object;
  busy: boolean;
  pending: (state: boolean) => void;
}) {
  const [locked, lock] = useState<{
    id: string;
    expires: number;
    examples: string[];
  }>();
  const panel = useRef<HTMLDetailsElement>(null);
  const [score, finish] = useState<Score>();
  const [error, report] = useState("");
  const [waiting, wait] = useState(false);
  useEffect(() => {
    if (!score && !locked) return;
    const target = panel.current?.querySelector<HTMLElement>(
      score ? ".scoreCard" : "input",
    );
    if (target && panel.current?.open) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center" });
    }
  }, [score, locked]);
  useEffect(() => {
    if (!locked) return;
    const timeout = setTimeout(
      () => {
        lock(undefined);
        report("Comparison expired. Use two fresh cases.");
      },
      Math.max(0, locked.expires - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [locked]);
  async function submit(form: HTMLFormElement, discard = false) {
    const values = new FormData(form);
    const value = (key: string) => String(values.get(key) ?? "").trim();
    const pair = (key: string) => [value(key + "0"), value(key + "1")];
    const usage = (side: string) => ({
      tokens: value(side + "Tokens") ? Number(value(side + "Tokens")) : null,
      seconds: value(side + "Seconds") ? Number(value(side + "Seconds")) : null,
    });
    const examples = pair("example");
    const comparison = locked
      ? discard
        ? { step: "discard", id: locked.id }
        : {
            step: "score",
            id: locked.id,
            before: pair("before"),
            after: pair("after"),
            baseline: usage("before"),
            candidate: usage("after"),
          }
      : {
          step: "lock",
          cases: examples.map((example, i) => ({
            example,
            expected: value("expected" + i),
          })),
        };
    report("");
    wait(true);
    pending(true);
    try {
      const r = await api("/api/" + office + "/desk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...request, kind: "scoreLesson", comparison }),
      });
      if (!r.ok) {
        report(
          r.status === 400 ? await r.text() : "Couldn’t verify these answers.",
        );
        return;
      }
      const out: Reply = await r.json();
      if (out.step === "locked") lock({ ...out, examples });
      else {
        lock(undefined);
        if (out.step === "scored") finish(out.summary);
      }
    } catch {
      report("Connection lost. Check your comparison before continuing.");
    } finally {
      wait(false);
      pending(false);
    }
  }
  return (
    <details className="answerCompare" ref={panel}>
      <summary>Compare answers offline</summary>
      {score ? (
        <ScoreCard score={score} />
      ) : (
        <>
          <small>
            Use two fresh fictional examples and short answers you already have.
            This checks exact wording after trimming spaces and normalizing
            Unicode. Capitalization matters.
          </small>
          <form
            autoComplete="off"
            key={locked?.id ?? "new"}
            onSubmit={(e) => {
              e.preventDefault();
              void submit(e.currentTarget);
            }}
          >
            {locked && (
              <small role="status">
                Answers locked until{" "}
                {new Date(locked.expires).toLocaleTimeString()}. Enter what you
                observed with each version.
              </small>
            )}
            {[0, 1].map((i) => (
              <fieldset key={i} disabled={busy || waiting}>
                <legend>Case {i + 1}</legend>
                {locked ? (
                  <>
                    <p>{locked.examples[i]}</p>
                    <label>
                      Before · Case {i + 1}
                      <input required maxLength={240} name={"before" + i} />
                    </label>
                    <label>
                      After · Case {i + 1}
                      <input required maxLength={240} name={"after" + i} />
                    </label>
                  </>
                ) : (
                  <>
                    <label>
                      Example {i + 1}
                      <input
                        name={"example" + i}
                        required
                        minLength={8}
                        maxLength={240}
                      />
                    </label>
                    <label>
                      Expected answer {i + 1}
                      <input required name={"expected" + i} maxLength={240} />
                    </label>
                  </>
                )}
              </fieldset>
            ))}
            {locked && (
              <details>
                <summary>Usage totals (optional)</summary>
                {["before", "after"].map((side) => (
                  <fieldset key={side}>
                    <legend>
                      {side === "before" ? "Before" : "After"} · both cases
                    </legend>
                    <label>
                      Tokens
                      <input
                        name={side + "Tokens"}
                        type="number"
                        min="0"
                        max="10000000"
                      />
                    </label>
                    <label>
                      Seconds
                      <input
                        name={side + "Seconds"}
                        type="number"
                        min="0"
                        step="any"
                        max="86400"
                      />
                    </label>
                  </fieldset>
                ))}
              </details>
            )}
            <small>
              {locked
                ? "Only scores and reported usage appear in the saved lesson."
                : "Locking reserves both cases for this company. They cannot be reused. Enter the results within 15 minutes."}
            </small>
            <button disabled={waiting || busy}>
              {locked ? "Score answers" : "Lock expected answers"}
            </button>
            {locked && (
              <button
                type="button"
                disabled={waiting || busy}
                onClick={(e) => void submit(e.currentTarget.form!, true)}
              >
                Discard comparison
              </button>
            )}
          </form>
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </details>
  );
}
