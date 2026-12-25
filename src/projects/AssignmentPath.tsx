import { handoff, type WorkProject } from "./taskHandoff";
import { GitBranch } from "lucide-react";
import type { Project } from "../../server/projects/projects";
import "./assignmentPath.css";

export function PlanningPath({
  briefs,
  name,
}: {
  briefs: NonNullable<Project["briefing"]>;
  name: (id: string) => string;
}) {
  const last = briefs.at(-1);
  if (!last) return null;
  return (
    <details className="assignmentPath">
      <summary>
        <GitBranch size={16} aria-hidden />
        Planning brief<span>{name(last.to)}</span>
      </summary>
      <div className="pathBody">
        {briefs.map((b, i) => (
          <div key={i}>
            <small>
              {name(b.from)} → {name(b.to)}
            </small>
            <strong>{b.task}</strong>
            <p>{b.criteria}</p>
          </div>
        ))}
        <p>No writer assigned yet. The lead can choose a direct report.</p>
      </div>
    </details>
  );
}
export function AssignmentPath({
  project: p,
  index,
  limit,
  name,
}: {
  project: WorkProject;
  limit: string;
  index: number;
  name: (id: string) => string;
}) {
  const t = p.tickets[index];
  const briefs = index === 0 ? p.briefing : undefined;
  const assigned =
    t.assignedBy ??
    p.log.find((e) => e.kind === "assignment" && e.ticket === t.id)?.person;
  const route = t.reviewRoute ?? t.reviewers;
  const closed = p.state === "Canceled" || p.state === "Complete";
  const show = (id: string) => (id === "Owner" ? "You" : name(id));
  const { evidence, next } = handoff(p, index, name, limit);
  return (
    <>
      <dl
        className="taskHandoff"
        aria-label={"Task " + (index + 1) + " handoff"}
      >
        <div>
          <dt>Writer</dt>
          <dd>{name(t.employee)}</dd>
        </div>
        <div>
          <dt>Project target</dt>
          <dd>{p.due || "No date set"}</dd>
        </div>
        <div>
          <dt>Evidence</dt>
          <dd>{evidence}</dd>
        </div>
        <div>
          <dt>Next step</dt>
          <dd>{next}</dd>
        </div>
      </dl>
      <details className="assignmentPath">
        <summary>
          <GitBranch size={16} aria-hidden />
          Assignment and review order
        </summary>
        <div className="pathBody">
          <div>
            <small>Parent project</small>
            <strong>{p.goal}</strong>
          </div>
          {briefs?.map((b, i) => (
            <div key={i}>
              <small>
                {name(b.from)} → {name(b.to)} · Planning
              </small>
              <strong>{b.task}</strong>
              <p>{b.criteria}</p>
            </div>
          ))}
          <div>
            <small>Original assignment</small>
            <strong>
              {assigned ? show(assigned) : "Not recorded"} →{" "}
              {t.firstWriter ? name(t.firstWriter) : "Writer not recorded"}
            </strong>
          </div>
          <div>
            <small>{closed ? "Writer" : "Responsible writer"}</small>
            <strong>{name(t.employee)}</strong>
            <p>{t.criteria}</p>
          </div>
          {route?.length ? (
            <div>
              <small>
                {t.reviewRoute
                  ? "Review order for this draft"
                  : "Recorded reviewers"}
              </small>
              <strong>{route.map(name).join(" → ")}</strong>
            </div>
          ) : null}
          {!closed && (
            <p>
              Reviewers can return work for changes. You can choose a different
              writer when requesting a revision. Only the manager can assign an
              approved follow-up.
            </p>
          )}
        </div>
      </details>
    </>
  );
}
