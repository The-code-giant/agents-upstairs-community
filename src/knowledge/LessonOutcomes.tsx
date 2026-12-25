import type { OfficeService } from "../../server/operations/officeService";
import type { Office } from "../contracts";
import { lessonOutcomes } from "./lessonMetrics";
import { TaskLink } from "../projects/TaskLinks";
type View = ReturnType<OfficeService["view"]>;
export function LessonOutcomes({
  office,
  lesson,
  projects,
}: {
  office: Office;
  lesson: View["lessons"][number];
  projects: View["projects"];
}) {
  const rows = lessonOutcomes(lesson, projects);
  if (!rows.length)
    return (
      <p className="lessonNoUse">
        No recorded assignments used version {lesson.version} yet.
      </p>
    );
  return (
    <details className="lessonOutcomes">
      <summary>
        After reuse · v{lesson.version} · {rows.length}{" "}
        {rows.length === 1 ? "project" : "projects"}
      </summary>
      <p>
        These results show what happened when the writer used this version. They
        cannot tell us whether the lesson helped.
      </p>
      {rows.map((r) => (
        <article key={r.id}>
          <strong>{r.state}</strong>
          <TaskLink office={office} project={r.id}>
            {r.goal}
          </TaskLink>
          <small>{new Date(r.at).toLocaleString()}</small>
          <p>
            {r.drafts} {r.drafts === 1 ? "draft" : "drafts"} · {r.returned}{" "}
            returned for changes · {r.approved} passed review
          </p>
          {r.unverified > 0 && (
            <p>
              Review evidence unavailable or outdated for {r.unverified}{" "}
              {r.unverified === 1 ? "step" : "steps"}.
            </p>
          )}
          <small>
            Writer usage ·{" "}
            {r.unknown
              ? r.tokens.toLocaleString() +
                " known tokens · " +
                r.unknown +
                " unreported"
              : r.tokens.toLocaleString() + " tokens"}
          </small>
        </article>
      ))}
    </details>
  );
}
