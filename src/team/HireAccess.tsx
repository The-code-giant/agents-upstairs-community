import type { Registry } from "../../server/extensions/extensions";
import type { Seat } from "../../server/team/organization";
import { skills, presets } from "./specialties";

type Access = ReturnType<Registry["access"]>;
const purpose = {
  "sample.read": "Local checklist text",
  "crm.summary": "CRM pipeline counts · separate connection required",
  "analytics.summary": "Analytics totals · offline test only",
};

export function HireAccess({
  seat,
  options,
  change,
}: {
  seat: Seat;
  options: Access["choices"];
  change: (patch: Partial<Seat>) => void;
}) {
  const requests = seat.requests ?? [];
  const suggested = /sales|marketing|customer/i.test(seat.specialty)
    ? "pipeline-summary"
    : "intake-review";
  const methods = new Set([
    ...skills({ role: seat.role ?? "Researcher", specialty: seat.specialty }),
    ...(seat.hire?.packs ?? []).flatMap(
      (k) => presets[k as keyof typeof presets],
    ),
  ]);
  const remove = (id: string) =>
    change({ requests: requests.filter((r) => r.id !== id) });
  return (
    <div className="hireAccess">
      <strong aria-live="polite">
        {methods.size} starting skills · {requests.length} access{" "}
        {requests.length === 1 ? "request" : "requests"}
      </strong>
      {seat.role === "Reviewer" ? (
        <small>Reviewers can review drafts without extension access.</small>
      ) : (
        <details>
          <summary>Optional tools and checklists</summary>
          <p>
            Choose up to five for later setup. Hiring gives no access. Review
            each request separately in Extensions.
          </p>
          <div className="hirePacks">
            {options.map((c) => {
              const request = requests.find((r) => r.id === c.id);
              return (
                <label key={c.id}>
                  <input
                    type="checkbox"
                    aria-label={"Request " + c.title}
                    checked={!!request}
                    disabled={!request && requests.length >= 5}
                    onChange={(e) =>
                      e.target.checked
                        ? change({
                            requests: [
                              ...requests,
                              { id: c.id, revision: c.revision },
                            ],
                          })
                        : remove(c.id)
                    }
                  />
                  {c.title}
                  <small>
                    {c.id === suggested ? "Suggested · " : ""}
                    {purpose[c.permission]}
                  </small>
                  <small>
                    {c.installed
                      ? c.enabled
                        ? "Installed"
                        : "Disabled"
                      : "Catalog"}{" "}
                    · {c.id} · {c.version}
                  </small>
                  {request && request.revision !== c.revision && (
                    <small>Version changed. Uncheck to review again.</small>
                  )}
                </label>
              );
            })}
          </div>
          {requests
            .filter((r) => !options.some((c) => c.id === r.id))
            .map((r) => (
              <button type="button" key={r.id} onClick={() => remove(r.id)}>
                Remove unavailable request · {r.id}
              </button>
            ))}
        </details>
      )}
    </div>
  );
}

export function PersonalAccess({
  access,
  person,
  dismiss,
  busy,
}: {
  access: Access;
  person: string;
  busy: boolean;
  dismiss: (r: Access["requests"][number]) => void;
}) {
  const active = access.choices.filter((c) => c.users.includes(person));
  const pending = access.requests.filter(
    (r) => r.employee === person && r.status !== "Assigned",
  );
  return (
    <div className="personalAccess">
      <h3>Extension access</h3>
      {active.length === 0 && <p>No active extension grants.</p>}
      {active.map((c) => (
        <div key={c.id}>
          <strong>{c.title} · Assigned</strong>
          <small>
            {purpose[c.permission]} · {c.version}
          </small>
        </div>
      ))}
      {pending.map((r) => (
        <div key={r.id}>
          <strong>
            {r.title} · {r.status}
          </strong>
          <small>Hiring request · {r.id}</small>
          {r.status === "Review changes" && (
            <small>
              Review the current package in Extensions. The request refers to an
              older installation.
            </small>
          )}
          <button type="button" disabled={busy} onClick={() => dismiss(r)}>
            Dismiss request
          </button>
          <small>Dismissing leaves current access unchanged.</small>
        </div>
      ))}
    </div>
  );
}

export function WhoHasAccess({
  access,
  id,
  name,
}: {
  access: Access;
  id: string;
  name: (id: string) => string;
}) {
  const current = access.choices.find((c) => c.id === id);
  if (!current) return null;
  const pending = access.requests.filter(
    (r) => r.id === id && r.status !== "Assigned",
  );
  return (
    <div className="whoHasAccess">
      <strong>Who has access</strong>
      <span>{current.users.map(name).join(", ") || "No active grants"}</span>
      {pending.map((r) => (
        <small key={r.employee}>
          Requested for {name(r.employee)} · {r.status}
        </small>
      ))}
      {pending.length > 0 &&
        current.installed &&
        current.permission !== "sample.read" && (
          <small>
            Only the primary specialist can use this connector. A hiring request
            cannot transfer access.
          </small>
        )}
    </div>
  );
}
