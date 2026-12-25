import type { Run } from "../contracts";
export function LearningReport({
  report,
}: {
  report: NonNullable<NonNullable<Run["evaluation"]>["report"]>;
}) {
  const { control, trial, total, spec, stop, rejected } = report;
  return (
    <section aria-label="Held-out checks">
      <h3>
        Held-out checks · {control.passed}/{total} → {trial.passed}/{total}
      </h3>
      <p>
        {stop}. These sample records were kept out of training. The first number
        is the current rule and the second is the proposed rule.
      </p>
      <p>
        False positives · {control.falsePositives} → {trial.falsePositives}
        <br />
        Missed opportunities · {control.missed} → {trial.missed}
        <br />
        Local check time · {control.microseconds} → {trial.microseconds} µs
      </p>
      <p>
        Local simulation · {spec.modelCalls} AI calls · {spec.tokens} tokens.
        Rework in real projects is unmeasured.
      </p>
      {rejected.map((reason) => (
        <p key={reason}>Rejected · {reason}</p>
      ))}
      <small>
        {spec.executor} · dataset {spec.dataset.slice(0, 12)} · up to{" "}
        {spec.maxTrials} trials
      </small>
    </section>
  );
}
