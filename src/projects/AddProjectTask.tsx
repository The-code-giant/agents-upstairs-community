import { taskScopeIssue } from "./taskScope";
import { useRef, useState } from "react";
import { Plus } from "lucide-react";
import type { WorkProject } from "./taskHandoff";
import type { OfficeService } from "../../server/operations/officeService";
import "./addProjectTask.css";

type Props = {
  p: WorkProject;
  name: (id: string) => string;
  busy: boolean;
  send?: (
    action: object,
  ) => Promise<ReturnType<OfficeService["view"]> | undefined>;
};
export function AddProjectTask({ p, name, busy, send }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const [employee, choose] = useState("");
  const [example, show] = useState("");
  const [error, report] = useState("");
  const [scope, preview] = useState("");
  const [sending, pending] = useState(false);
  const options = p.taskOptions;
  if (!options || !p.reviewDigest || p.running) return null;
  const option = options.choices.find((c) => c.employee === employee);
  const stale = scope && scope !== option?.scope;
  return (
    <>
      <button
        type="button"
        className="addProjectTask"
        aria-haspopup="dialog"
        onClick={() => {
          report("");
          modal.current?.showModal();
        }}
      >
        <Plus size={15} /> Add task
      </button>
      <dialog
        ref={modal}
        aria-labelledby="appendTitle"
        className="appendDialog"
        onCancel={(e) => {
          if (sending) e.preventDefault();
        }}
      >
        <form
          onInput={() => {
            report("");
            show("");
          }}
          onSubmit={async (e) => {
            e.preventDefault();
            if (!option || busy || sending || stale) return;
            const fields = new FormData(e.currentTarget);
            const issue = taskScopeIssue(
              p.goal,
              p.tickets,
              String(fields.get("task")),
              String(fields.get("criteria")),
            );
            if (issue) {
              report(issue);
              return;
            }
            if (!send) {
              show(
                "Practice only. " +
                  name(employee) +
                  " would draft task " +
                  (p.tickets.length + 1) +
                  ". Review by " +
                  option.reviewers.map(name).join(" → ") +
                  ". Nothing was started or saved.",
              );
              return;
            }
            pending(true);
            report("");
            try {
              const next = await send({
                kind: "change",
                op: "appendTask",
                id: p.id,
                revision: p.revision,
                digest: p.reviewDigest,
                scope: option.scope,
                employee,
                task: fields.get("task"),
                criteria: fields.get("criteria"),
                extra: option.extra,
                confirm: true,
              });
              if (next) modal.current?.close();
              else
                report(
                  "Assignment not confirmed. Check the task list before trying again.",
                );
            } catch {
              report(
                "Could not confirm this assignment. Check the project and try again.",
              );
            } finally {
              pending(false);
            }
          }}
        >
          <h2 id="appendTitle">Add task</h2>
          {!send && <p>Practice only · No AI calls or saved changes</p>}
          <p>
            After task {p.tickets.length} · {p.tickets.at(-1)?.task}
          </p>
          {options.reason ? (
            <p>{options.reason}</p>
          ) : (
            <>
              <label>
                What should they deliver?
                <textarea
                  name="task"
                  required
                  maxLength={1500}
                  rows={2}
                  placeholder="Write three recommendations from the traffic findings"
                />
              </label>
              <label>
                How will you check it?
                <input
                  name="criteria"
                  required
                  maxLength={1500}
                  placeholder="Cite a finding for each recommendation"
                />
              </label>
              <label>
                Assign to
                <select
                  required
                  value={employee}
                  onChange={(e) => {
                    choose(e.target.value);
                    preview(
                      options.choices.find((c) => c.employee === e.target.value)
                        ?.scope || "",
                    );
                    report("");
                  }}
                >
                  <option value="">Choose a specialist</option>
                  {options.choices.map((c) => (
                    <option key={c.employee} value={c.employee}>
                      {name(c.employee)}
                    </option>
                  ))}
                </select>
              </label>
              {stale && (
                <p role="alert">The team changed. Choose a specialist again.</p>
              )}
              {option && !stale && (
                <section aria-live="polite" key={option.scope}>
                  <strong>
                    {[employee, ...option.reviewers].map(name).join(" → ")}
                  </strong>
                  <p>
                    {option.runs} runs for a draft and review ·{" "}
                    {p.limit - p.used} left in this project. Daily limits still
                    apply.
                  </p>
                  <p>
                    Shares the project brief, owner instructions
                    {p.attachment ? ", shared reference" : ""} and excerpts from
                    up to three recent results. The whole project will need
                    fresh review. No email or publishing.
                  </p>
                  {option.extra > 0 && (
                    <label className="grantExtra">
                      <input type="checkbox" required />
                      Allow {option.extra} extra{" "}
                      {option.extra === 1 ? "run" : "runs"} for this step ·{" "}
                      {p.limit + option.extra} total
                    </label>
                  )}
                </section>
              )}
            </>
          )}
          {example && <p role="status">{example}</p>}
          {error && <p role="alert">{error}</p>}
          <footer>
            <button
              type="button"
              disabled={sending}
              onClick={() => modal.current?.close()}
            >
              Close
            </button>
            {!options.reason && (
              <button
                className="btn"
                type="submit"
                disabled={busy || sending || !option || !!stale}
              >
                {send ? "Assign task" : "Preview assignment"}
              </button>
            )}
          </footer>
        </form>
      </dialog>
    </>
  );
}
