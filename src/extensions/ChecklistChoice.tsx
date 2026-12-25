import { matchChecklists, type ChecklistOption } from "./checklistMatch";
import "./checklistChoice.css";

export function ChecklistChoice({
  items,
  employee,
  task,
  choice,
  choose,
  disabled,
  project = false,
}: {
  items: ChecklistOption[];
  employee: string;
  task: string;
  choice?: string;
  choose: (nonce?: string) => void;
  disabled: boolean;
  project?: boolean;
}) {
  const options = items.filter((x) => x.employee === employee);
  const stale = !!choice && !options.some((x) => x.nonce === choice);
  const picks = stale ? [] : matchChecklists(options, task, choice);
  return (
    <div className="checklistChoice">
      {employee && (
        <label>
          Checklist for this assignment
          <select
            disabled={disabled}
            value={choice || ""}
            onChange={(e) => choose(e.target.value || undefined)}
          >
            <option value="">Match by task</option>
            {stale && (
              <option value={choice} disabled>
                Access changed
              </option>
            )}
            {options.map((x) => (
              <option key={x.nonce} value={x.nonce}>
                {x.title} · {x.id}
              </option>
            ))}
          </select>
        </label>
      )}
      {stale ? (
        <span role="alert">Choose again. This assignment changed.</span>
      ) : !employee ? (
        <p>
          Each specialist can use up to two matching checklists once assigned.
          Only current grants are eligible.
        </p>
      ) : picks.length ? (
        <>
          <strong>
            {picks.length} selected · {options.length - picks.length} skipped
          </strong>
          {picks.map((x) => (
            <div key={x.nonce}>
              <b>{x.title}</b> · {x.version}
              <small>{x.reason}</small>
              {x.title !== x.description && <p>{x.description}</p>}
            </div>
          ))}
        </>
      ) : (
        <p>
          {options.length
            ? "No matches yet. Choose a checklist above or add more detail to the task."
            : "No checklists assigned. Assign one in Extensions."}
        </p>
      )}
      {project && employee && (
        <small>
          {choice
            ? "Only this employee and checklist are approved."
            : "If the work changes hands, each specialist matches their own approved checklists to their task."}
        </small>
      )}
    </div>
  );
}
