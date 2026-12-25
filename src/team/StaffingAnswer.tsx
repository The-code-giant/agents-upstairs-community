import type { Ranking } from "../../server/team/staffing";
import type { OfficeService } from "../../server/operations/officeService";
import { ArrowUpRight, BadgeCheck } from "lucide-react";
import { Face } from "../office/Face";
import "./staffingAnswer.css";
type People = ReturnType<OfficeService["view"]>["people"];

export function StaffingAnswer({
  ranking,
  people,
  assign,
  locked,
  linked,
}: {
  ranking: Ranking;
  people: People;
  locked: boolean;
  linked: boolean;
  assign: (id: string, button: HTMLButtonElement) => void;
}) {
  return (
    <div
      className="staffingAnswer"
      role="group"
      aria-label="Local team comparison"
    >
      <small>
        Local match · {ranking.topic} · {ranking.candidates.length} of{" "}
        {ranking.count}
      </small>
      <strong>{ranking.heading}</strong>
      <p>{ranking.note} No work has started.</p>
      {ranking.candidates.map((c) => {
        const live = people.find((p) => p.id === c.id);
        const unavailable = !live
          ? "Retired"
          : live.availability.held
            ? "Paused"
            : live.role !== "Researcher" || live.specialty !== c.specialty
              ? "Role changed"
              : "";
        return (
          <div
            className="staffingCandidate"
            key={c.id}
            data-best={c.recommended}
          >
            <div className="staffingName">
              {live && <Face index={live.portrait} />}
              <div>
                <strong>{c.name}</strong>
                <small>
                  {c.specialty ?? "Research"}
                  {c.duty ? " · Matching duties" : ""}
                </small>
              </div>
              {!linked &&
                (unavailable ? (
                  <small>{unavailable}</small>
                ) : (
                  <button
                    type="button"
                    aria-label={"Review assignment for " + c.name}
                    disabled={locked}
                    onClick={(e) => assign(c.id, e.currentTarget)}
                  >
                    Assign <ArrowUpRight size={13} />
                  </button>
                ))}
            </div>
            <p>
              {c.active} active {c.active === 1 ? "task" : "tasks"} ·{" "}
              {c.accepted
                ? c.firstPass +
                  " of " +
                  c.accepted +
                  " similar accepted drafts needed no revision"
                : "No comparable accepted drafts"}
            </p>
            {c.verified ? (
              <small>
                <BadgeCheck size={14} /> Tested · {c.verified.title} v
                {c.verified.version} · {c.verified.model} ·{" "}
                {new Date(c.verified.at).toLocaleDateString()}
              </small>
            ) : (
              <small>No matching verified checklist test</small>
            )}
          </div>
        );
      })}
      <details>
        <summary>How this was compared</summary>
        <p>
          This snapshot uses active specialists, their duties, skills and
          relevant checklist tests. Among equal matches, revision history counts
          only with at least three comparable accepted drafts each, up to ten
          per person. Lighter workload breaks remaining ties. Counts include active project assignments and pending workflow steps. Missing evidence
          stays unknown.
        </p>
        <p>
          Tests cover a specific checklist and model. Ask again for current
          availability and test results.
        </p>
      </details>
    </div>
  );
}
