import { useState, useEffect } from "react";
import { Users } from "lucide-react";
import type { GroupAccess } from "../../server/projects/groupAccess";
type Options = ReturnType<GroupAccess["choices"]>;
export function GroupAssignment({
  grants,
  options,
  id,
  hash,
  version,
  request,
  busy,
  run,
  updated,
}: {
  grants: string;
  options: Options;
  id: string;
  hash: string;
  version: string;
  request: (input?: object) => Promise<any>;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
  updated: (library: any) => void;
}) {
  const [choice, set] = useState(""),
    [plan, show] = useState<ReturnType<GroupAccess["preview"]>>(),
    [status, say] = useState(""),
    [error, warn] = useState("");
  useEffect(() => {
    show(undefined);
  }, [grants]);
  const count = plan?.review.filter((p) => p.status === "Add").length ?? 0;
  function change(value: string) {
    set(value);
    show(undefined);
    warn("");
    say("");
  }
  function review(apply = false) {
    if (!choice || (apply && (!plan || !count))) return;
    const [kind, target] = JSON.parse(choice);
    warn("");
    say(apply ? "Assigning…" : "Checking current access…");
    void run(async () => {
      try {
        const result = await request({
          kind: apply ? "assignGroup" : "previewGroup",
          input: {
            id,
            hash,
            kind,
            target,
            ...(apply ? { digest: plan?.digest, confirm: true } : {}),
          },
        });
        if (apply) {
          updated(result);
          show(undefined);
          say(
            "Assigned to " +
              count +
              (count === 1 ? " specialist." : " specialists."),
          );
        } else {
          show(result);
          say("");
        }
      } catch (e) {
        show(undefined);
        say("");
        warn(e instanceof Error ? e.message : "Unable to review this group.");
      }
    });
  }
  return (
    <details className="groupAssignment">
      <summary>
        <Users size={17} /> Assign to a group
      </summary>
      <p>
        Share version {version} with current specialists. Future hires need your
        approval. Leaving the selected group removes access granted here.
      </p>
      <label>
        Choose a group
        <select
          value={choice}
          disabled={busy}
          onChange={(e) => change(e.target.value)}
        >
          <option value="">Select a group…</option>
          <option value={JSON.stringify(["company", ""])}>Whole company</option>
          {options.departments.length > 0 && (
            <optgroup label="Departments">
              {options.departments.map((x) => (
                <option key={x} value={JSON.stringify(["department", x])}>
                  Department · {x}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="Roles">
            {options.roles.map((x) => (
              <option key={x} value={JSON.stringify(["role", x])}>
                Role · {x}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      <button
        type="button"
        className="btn"
        disabled={busy || !choice}
        onClick={() => review()}
      >
        Review recipients
      </button>
      {plan && (
        <section>
          <strong>
            {count
              ? count + " new " + (count === 1 ? "assignment" : "assignments")
              : "No new assignments"}
          </strong>
          <ul>
            {plan.review.map((p) => (
              <li key={p.id}>
                <span>
                  {p.name}
                  <small>
                    {[p.role, p.department].filter(Boolean).join(" · ")}
                  </small>
                </span>
                <b data-add={p.status === "Add"}>
                  {p.status === "Ineligible" ? "Not a specialist" : p.status}
                </b>
              </li>
            ))}
          </ul>
          <p>
            Existing assignments stay unchanged. This adds checklist
            instructions only.
          </p>
          {count > 0 && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => review(true)}
            >
              Assign to {count} {count === 1 ? "specialist" : "specialists"}
            </button>
          )}
        </section>
      )}
      <small role="status">{status}</small>
      {error && (
        <div role="alert">
          {error}{" "}
          <button
            className="btn"
            disabled={busy}
            onClick={() => {
              void run(async () => {
                updated(await request());
                change("");
              });
            }}
          >
            Reload groups
          </button>
        </div>
      )}
    </details>
  );
}
