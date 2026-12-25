import { AnswerComparison } from "../conversation/AnswerComparison";
import { useState } from "react";
import type { OfficeService } from "../../server/operations/officeService";
import type { Office } from "../contracts";
import { api } from "../api";
import "./lessonReview.css";

type View = ReturnType<OfficeService["view"]>;
type Project = View["projects"][number];
type Proposal = Project["lessons"][number];
type Trial = ReturnType<OfficeService["lessonTrial"]>;
type Props = {
  data: View;
  office: Office;
  p: Project;
  l: Proposal;
  busy: boolean;
  send: (a: object) => Promise<View | undefined>;
};

export function LessonReview(props: Props) {
  const { data, l, p } = props;
  const prior = data.lessons.find((x) => x.binding === l.binding);
  if (l.state === "Rejected") return <small>Lesson declined · {l.task}</small>;
  return (
    <Editor
      key={[
        props.office,
        p.id,
        l.ticket,
        l.revision,
        prior?.id,
        prior?.ended,
      ].join("/")}
      {...props}
      prior={prior}
    />
  );
}
function Editor({
  data,
  office,
  p,
  l,
  busy,
  send,
  prior,
}: Props & { prior?: View["lessons"][number] }) {
  const [retainPrevious, retain] = useState(false);
  const [wording, write] = useState(l.draft);
  const [result, show] = useState<Trial>();
  const [testing, wait] = useState(false);
  const [error, report] = useState("");
  const replacing = prior && !prior.ended;
  const person = data.people.find((e) => e.id === l.employee)?.name;
  const input = {
    id: p.id,
    ticket: l.ticket,
    revision: l.revision,
    proof: p.approval?.digest,
    wording,
    previous: prior?.id ?? null,
    retainPrevious,
  };
  async function check() {
    wait(true);
    report("");
    show(undefined);
    try {
      const res = await api("/api/" + office + "/desk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, kind: "lessonTrial" }),
      });
      if (!res.ok) {
        report(
          res.status === 400
            ? await res.text()
            : "Reopen the project to check access.",
        );
        return;
      }
      show(await res.json());
    } catch {
      report("Couldn’t run checks. Try again when connected.");
    } finally {
      wait(false);
    }
  }
  async function decide(state: "Deferred" | "Rejected" | "Approved") {
    if (state === "Approved" && !result) return;
    if (
      state === "Approved" &&
      replacing &&
      !confirm("Replace this version? Work that used it will need review.")
    )
      return;
    if (
      state === "Rejected" &&
      !confirm(
        "Decline this suggestion permanently and remove its draft? Saved lessons stay unchanged.",
      )
    )
      return;
    report("");
    const updated = await send(
      state === "Approved"
        ? { ...input, kind: "learn", pin: result!.pin, confirm: true }
        : {
            ...input,
            kind: "lessonDecision",
            state,
            confirm: true,
            wording: state === "Rejected" ? "" : wording,
          },
    );
    if (!updated) {
      show(undefined);
      report("Couldn’t confirm this change. Refresh before trying again.");
    }
  }
  return (
    <article className="lessonEditor lessonReview">
      <strong>What should {person} remember?</strong>
      <small>Correction from the accepted assignment</small>
      <p>{l.correction}</p>
      <small>
        More words from this correction appeared in the final draft. Decide
        whether the rule belongs in future work.
      </small>
      <details>
        <summary>When this applies</summary>
        <p>
          Only {person} can use this when you select it for a matching
          assignment.
        </p>
        <small>Goal · {p.goal}</small>
        <small>Task · {l.task}</small>
        <small>Criteria · {l.criteria}</small>
        {p.success && <small>Done when · {p.success}</small>}
        {p.followUp && <small>Follow-up · {p.followUp}</small>}
      </details>
      {replacing && (
        <p>
          Current lesson · v{prior.version} · {prior.wording}
        </p>
      )}
      {l.state === "Deferred" && (
        <small role="status">Deferred · Only you can see this draft.</small>
      )}
      <label>
        Reusable guidance
        <textarea
          value={wording}
          disabled={testing || busy}
          onChange={(e) => {
            write(e.target.value);
            show(undefined);
            report("");
          }}
          maxLength={240}
          rows={3}
          placeholder="Write one general rule without names, dates or private details."
        />
      </label>
      <small>Proposed audience · {person} on matching work you select</small>
      {replacing && prior.usable && (
        <label className="retainRule">
          <input
            type="checkbox"
            checked={retainPrevious}
            disabled={testing || busy}
            onChange={(e) => {
              retain(e.target.checked);
              show(undefined);
            }}
          />
          <span>
            Keep a recovery copy for up to 7 days
            <small>
              Only you can restore it. Leaving this off deletes the old wording.
              Replacing also deletes any earlier recovery copy.
            </small>
          </span>
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      {result && (
        <div className="scopeResult">
          <strong role="status">
            {result.checks.length} scope checks passed
          </strong>
          <small>
            Rule size · {result.before} → {result.after} bytes · No AI calls
          </small>
          <small>
            These checks test assignment matching. You judge the quality of the
            advice.
          </small>
          <details>
            <summary>See test cases</summary>
            {result.checks.map((x) => (
              <div key={x.label}>
                <span>{x.label}</span>
                <b>{x.applies ? "Included" : "Excluded"}</b>
              </div>
            ))}
          </details>
        </div>
      )}
      {result && (
        <AnswerComparison
          office={office}
          request={{ ...input, pin: result.pin }}
          busy={busy}
          pending={wait}
        />
      )}
      <div className="lessonActions">
        {!result && (
          <button
            type="button"
            className="btn"
            disabled={busy || testing || wording.trim().length < 6}
            onClick={() => void check()}
          >
            {testing ? "Checking…" : "Check scope"}
          </button>
        )}
        <button
          type="button"
          className={result ? "btn" : undefined}
          disabled={busy || testing || !result}
          onClick={() => void decide("Approved")}
        >
          {replacing ? "Replace lesson" : "Save lesson"}
        </button>
        {l.state !== "Approved" && (
          <>
            <button
              type="button"
              disabled={
                busy ||
                testing ||
                (l.state === "Deferred" && wording === l.draft)
              }
              onClick={() => void decide("Deferred")}
            >
              Defer
            </button>
            <button
              type="button"
              disabled={busy || testing}
              onClick={() => void decide("Rejected")}
            >
              Decline
            </button>
          </>
        )}
      </div>
      {l.state !== "Approved" && (
        <small>
          Defer saves your wording privately in the notebook. It stays out of AI
          recall.
        </small>
      )}
    </article>
  );
}
