import { Check, Route } from "lucide-react";
import type { assignmentCapacity } from "../projects/assignmentCapacity";
import "../projects/assignmentCapacity.css";

export function CapacityGuide({
  estimate,
  limit,
  choose,
  disabled = false,
}: {
  estimate: ReturnType<typeof assignmentCapacity>;
  limit: number;
  choose: (n: number) => void;
  disabled?: boolean;
}) {
  if (!estimate) return null;
  const {
    readers,
    firstPass,
    question,
    correction,
    secondPass,
    reviews,
    planning,
    total,
    cap,
  } = estimate;
  const enough = limit >= total;
  return (
    <div
      className="capacityGuide"
      role="group"
      tabIndex={-1}
      aria-label="Run estimate"
    >
      <div className="capacityCaption">
        <Route aria-hidden size={18} />
        <strong>
          {enough ? "Room for a correction" : "Plan for a correction"}
        </strong>
      </div>
      <p>
        {planning ? "Estimate for the longest available reporting line. " : ""}
        {planning > 1 ? "Includes planning by department leads. " : ""}
        {secondPass
          ? "Up to " + (correction - 1) + " reviewers per draft."
          : reviews === 1
            ? "One reviewer."
            : reviews + " reviewers."}
      </p>
      <dl>
        {readers > 0 && (
          <div>
            <dt>Independent readers</dt>
            <dd>{readers}</dd>
          </div>
        )}
        <div>
          <dt>{planning ? "Plan, draft and review" : "Draft and review"}</dt>
          <dd>{firstPass - readers}</dd>
        </div>
        {secondPass > 0 && (
          <div>
            <dt>Follow-up and review</dt>
            <dd>{secondPass}</dd>
          </div>
        )}
        {!!question && (
          <div>
            <dt>One question and manager reply</dt>
            <dd>+{question}</dd>
          </div>
        )}
        <div>
          <dt>One correction and recheck</dt>
          <dd>+{correction}</dd>
        </div>
      </dl>
      <p role="status">
        {total > 20
          ? "This route could take " +
            total +
            " runs. The maximum is 20. Choose a shorter route or split the work."
          : enough
            ? "Up to " + limit + " runs. Unused runs cost nothing."
            : "Your " +
              limit +
              "-run limit may pause this work before review is complete."}
      </p>
      {total <= 20 && limit < cap && (
        <button
          type="button"
          disabled={disabled}
          onClick={(event) => {
            event.currentTarget.parentElement?.focus({ preventScroll: true });
            choose(cap);
          }}
        >
          Set limit to {cap} runs
        </button>
      )}
      {enough && (
        <span>
          <Check size={16} aria-hidden />
          Estimate fits your limit
        </span>
      )}
    </div>
  );
}
