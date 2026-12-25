import type { Seat } from "../../server/team/organization";
import type { Registry } from "../../server/extensions/extensions";
import { starter } from "./roleGuide";

export function HireReview({
  hires,
  paths,
  choices,
  blocked,
}: {
  hires: Seat[];
  paths: Map<string, string[]>;
  choices: ReturnType<Registry["access"]>["choices"];
  blocked: string;
}) {
  return (
    <section className="hireReview" aria-label="First assignment preview">
      <strong>First assignment preview</strong>
      <p>
        Local walkthrough · 0 AI runs. This shows the plan only. No one has been
        tested.
      </p>
      {hires.map((seat, i) => {
        const name = seat.name.trim();
        const role = seat.role ?? "Researcher";
        const profile = seat.hire ?? starter(role, seat.specialty);
        const settings = seat.settings ?? {};
        const tools = seat.requests?.map(
          (r) =>
            choices.find((c) => c.id === r.id && c.revision === r.revision)
              ?.title ?? "Needs review",
        );
        const line = paths.get(name);
        return (
          <details key={i} open={hires.length <= 3}>
            <summary>
              {name || "New hire " + (i + 1)} · {seat.specialty}{" "}
              {seat.department.trim() && " / " + seat.department.trim()}
            </summary>
            <dl>
              <dt>Reports to</dt>
              <dd>{line?.join(" → ") || "Check the reporting line"}</dd>
              <dt>
                {role === "Reviewer" ? "Review outcome" : "Expected draft"}
              </dt>
              <dd>{profile.deliverable}</dd>
              <dt>Access requested</dt>
              <dd>
                {tools?.length
                  ? tools.join(", ") + " · separate approval required"
                  : "None"}
              </dd>
              <dt>Agent settings</dt>
              <dd>
                {settings.model && settings.model !== "default"
                  ? settings.model
                  : "Codex default"}{" "}
                · {settings.effort || "low"} effort ·{" "}
                {settings.priority || "normal"} priority
                {!settings.model && !settings.effort && !settings.priority
                  ? " (defaults)"
                  : ""}
              </dd>
            </dl>
          </details>
        );
      })}
      <p>
        Hiring uses no AI allowance. Future runs share the office allowance.
        Exact usage depends on the assignment. Sending, publishing and spending
        stay blocked.
      </p>
      {blocked && <p>AI work is waiting. {blocked} You can still hire.</p>}
    </section>
  );
}
