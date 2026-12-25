import { useState } from "react";
import { blueprint, blueprintRole, type TeamView } from "../team/portableTeam";
import { samples } from "../team/roleGuide";
import { companyDraftDigest, type CompanyDraft } from "../../server/team/companyDraft";
import { policyLabels } from "../../server/reports/reportRecovery";
import "./blueprint.css";

export function DraftDetails({ draft }: { draft: CompanyDraft }) {
  const label = (id: string) => draft.roles.find((r) => r.id === id)?.name;
  return (
    <div className="blueprintDetails">
      <h4>
        {draft.roles.length} {draft.roles.length===1?"person":"people"} ·{" "}
        {
          draft.departments.filter(
            (x) => x !== "Unassigned" || !draft.roles.some((r) => r.unassigned),
          ).length
        }{" "}
        departments
      </h4>
      <ul>
        {draft.roles.map((r) => (
          <li key={r.id}>
            <strong>{r.name}</strong>
            {r.template && !r.name.startsWith(r.template+" ") && " · " + r.template}
            {r.departmentLead && " · Department lead"}
            <div>
              {r.department} · Reports to{" "}
              {r.reportsTo ? label(r.reportsTo) : "you"}
            </div>
            {r.skills.length > 0 && (
              <div>Skill requests · {r.skills.join(", ")} · Needs setup</div>
            )}
          </li>
        ))}
      </ul>
      {draft.departments
        .filter((x) => !draft.roles.some((r) => r.department === x))
        .map((name) => (
          <p key={name}>{name} · Empty</p>
        ))}
      {!!draft.duties?.length && (
        <>
          <h4>Off until you enable them</h4>
          <ul>
            {draft.duties.map((d) => (
              <li key={d.owner + ":" + d.trigger}>
                <strong>{label(d.owner)}</strong> ·{" "}
                {"minutes" in d
                  ? "Heartbeat every " + d.minutes + " minutes"
                  : "days" in d && d.days && d.policy
                    ? "Assignment report · " +
                      d.days
                        .map(
                          (n) =>
                            ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][
                              n
                            ],
                        )
                        .join(", ") +
                      " at " +
                      d.time +
                      " " +
                      d.zone +
                      " · " +
                      policyLabels[d.policy]
                    : d.trigger + " · Needs setup"}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
export function CompanyBlueprint({ data }: { data: TeamView }) {
  const [roles, map] = useState<Record<string, string>>({});
  const [routines, toggle] = useState(true);
  const [zones, include] = useState(false);
  const [review, approve] = useState("");
  const custom = data.people.filter((p) => !blueprintRole(p));
  let draft: CompanyDraft | undefined,
    issue = "";
  try {
    draft = blueprint(data, roles, routines, zones);
  } catch (e) {
    issue = e instanceof Error ? e.message : "Review the team.";
  }
  const digest = draft ? companyDraftDigest(draft) : "";
  const text = draft ? JSON.stringify(draft) : "";
  const approved = !!digest && digest === review;
  function download() {
    if (!approved) return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([text], { type: "application/json" }),
    );
    link.download = "agents-upstairs-blueprint.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  return (
    <section className="blueprintPanel">
      <h3>Reuse your company structure</h3>
      <p>
        Take all permanent roles, reporting lines and numbered groups to a new
        company. Names, private instructions, goals, history, model choices and
        access stay here.
      </p>
      {custom.map((p) => (
        <label key={p.id}>
          {p.name} · {p.specialty}
          <select
            aria-label={"Public role for " + p.name}
            value={roles[p.id] ?? ""}
            onChange={(e) => map({ ...roles, [p.id]: e.target.value })}
          >
            <option value="">Choose a public role</option>
            {Object.keys(samples).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      ))}
      <label>
        <input
          type="checkbox"
          checked={routines}
          onChange={(e) => toggle(e.target.checked)}
        />{" "}
        Include inactive reports and heartbeats
      </label>
      {routines &&
        Object.values(data.routines).some(
          (x) => !["Archived", "Employee inactive"].includes(x.status),
        ) && (
          <>
            <label>
              <input
                type="checkbox"
                checked={zones}
                onChange={(e) => include(e.target.checked)}
              />{" "}
              Include original time zones
            </label>
            <p>
              {zones
                ? "Time zones can reveal location."
                : "Report times keep the clock hour and use UTC. Review local times before enabling."}
            </p>
          </>
        )}
      {issue && <p role="status">{issue}</p>}
      {draft && (
        <>
          <h4>File preview</h4>
          <DraftDetails draft={draft} />
          <details>
            <summary>Inspect exact file</summary>
            <pre>{text}</pre>
          </details>
          <p>
            Open Portfolio → Start from a company template to import this file.
            Choose a new company name there.
          </p>
          <label>
            <input
              type="checkbox"
              checked={approved}
              onChange={(e) => approve(e.target.checked ? digest : "")}
            />{" "}
            I reviewed what this file shares
          </label>
          <button className="hot" disabled={!approved} onClick={download}>
            Download blueprint
          </button>
        </>
      )}
    </section>
  );
}
