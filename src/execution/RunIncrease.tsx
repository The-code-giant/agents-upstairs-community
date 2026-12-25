import { useEffect, useState } from "react";
import type { OfficeService } from "../../server/operations/officeService";
type Project = ReturnType<OfficeService["view"]>["projects"][number];
type Offer = NonNullable<Project["runOffer"]>;
export function useRunIncrease(project?: Project) {
  const offer = project?.runOffer;
  const id =
    offer && project
      ? JSON.stringify([
          project.id,
          project.revision,
          offer.stage,
          offer.amount,
          offer.scope,
        ])
      : "";
  const [accepted, set] = useState<{ id: string; offer: Offer }>();
  const selected = accepted?.id === id ? accepted.offer : undefined;
  useEffect(() => {
    set(undefined);
  }, [id]);
  useEffect(() => {
    if (!selected) return;
    const timeout = setTimeout(
      () => set(undefined),
      Math.max(0, selected.expires - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [selected]);
  const agreed =
    selected && selected.expires > Date.now() ? selected : undefined;
  const increase = agreed && {
    amount: agreed.amount,
    expires: agreed.expires,
    signature: agreed.signature,
  };
  if (!offer || !project)
    return { increase: undefined, blocked: false, control: null };
  const { used, limit } = project;
  const shortfall = Math.max(0, used + offer.needed - limit);
  const correctionRuns = offer.amount - shortfall;
  const count = (n: number) => n + " " + (n === 1 ? "run" : "runs");
  return {
    increase,
    blocked: !increase || offer.ceiling || project.checkpointWaiting,
    control: (
      <div
        className="runShortfall"
        role="group"
        aria-label="Project run allowance"
      >
        <strong>
          {count(shortfall)} short for {offer.stage}
        </strong>
        <p>
          {used} of {limit} used · {count(offer.needed)} needed for this step
          {offer.needed > 1 ? " and its reviews" : ""}.
          {correctionRuns > 0 && <> The increase includes {count(correctionRuns)} for corrections if needed.</>}
        </p>
        {offer.ceiling ? (
          <p role="status">
            This would exceed 20 runs. Keep the work here and start a smaller
            project.
          </p>
        ) : project.checkpointWaiting ? (
          <p>Resolve the missed checkpoint first.</p>
        ) : (
          <>
            <label>
              <input
                type="checkbox"
                checked={!!increase}
                disabled={offer.expires <= Date.now()}
                onChange={(e) =>
                  set(e.target.checked ? { id, offer } : undefined)
                }
              />
              Allow {offer.amount} more {offer.amount === 1 ? "run" : "runs"} ·{" "}
              {limit + offer.amount} total
            </label>
            <small>
              Only this project. Unused extra runs expire when it next stops for
              input, reaches final review or is canceled. Daily limits stay in
              place.
            </small>
            <small>
              {agreed
                ? "Confirm by " +
                  new Date(agreed.expires).toLocaleTimeString() +
                  "."
                : offer.expires <= Date.now()
                  ? "This offer expired. Refresh to review it again."
                  : "Check the box, then confirm before the offer expires."}
            </small>
          </>
        )}
      </div>
    ),
  };
}
