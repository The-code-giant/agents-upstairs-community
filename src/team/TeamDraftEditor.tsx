import { useRef, useState } from "react";
import type {
  CompanyDraft,
  CompanyDraftDuty,
  CompanyDraftRole,
} from "../../server/team/companyDraft";
import { samples } from "./roleGuide";

function describe(d: CompanyDraft, r: CompanyDraftRole) {
  return [
    r.name,
    r.reportsTo ? (r.template ?? r.id.replaceAll("-", " ")) : "Manager",
    r.department,
    r.reportsTo ? d.roles.find((a) => a.id === r.reportsTo)?.name : "You",
    r.skills.join(", ") || "None",
  ];
}

function descendantsOf(roles: readonly CompanyDraftRole[], rootId: string) {
  const blocked = new Set<string>([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of roles) {
      if (!blocked.has(r.id) && r.reportsTo && blocked.has(r.reportsTo)) {
        blocked.add(r.id);
        grew = true;
      }
    }
  }
  return blocked;
}

function dutyLabel(duty: CompanyDraftDuty) {
  if ("minutes" in duty && typeof duty.minutes === "number")
    return duty.trigger + " (every " + duty.minutes + " min, off)";
  if ("days" in duty && Array.isArray(duty.days) && duty.time && duty.zone)
    return duty.trigger + " (" + duty.time + " " + duty.zone + ", off)";
  return duty.trigger + " (off)";
}

export function TeamDraftEditor({
  base,
  value,
  onChange,
}: {
  base: CompanyDraft;
  value: CompanyDraft;
  onChange: (d: CompanyDraft) => void;
}) {
  const [selectedId, selectId] = useState(() => value.roles[0]?.id ?? "");
  const current =
    value.roles.find((r) => r.id === selectedId) ?? value.roles[0];
  const [skill, request] = useState("");
  const [problem, flag] = useState("");
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [replacement, setReplacement] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const removeBtn = useRef<HTMLButtonElement>(null);

  if (!current) return null;

  const isSoleManager =
    !current.reportsTo && value.roles.filter((r) => !r.reportsTo).length <= 1;
  const canRemove = Boolean(current.reportsTo) && value.roles.length > 1;
  const removing = canRemove && removingId === current.id;

  const directReports = value.roles.filter((r) => r.reportsTo === current.id);
  const ownedSteps = value.steps.filter((s) => s.owner === current.id);
  const ownedDuties = (value.duties ?? []).filter(
    (d) => d.owner === current.id,
  );
  const hasDependents =
    directReports.length > 0 || ownedSteps.length > 0 || ownedDuties.length > 0;

  const excludedIds = descendantsOf(value.roles, current.id);
  const ownedTriggers = new Set(ownedDuties.map((d) => d.trigger));
  const candidateStatus = value.roles
    .filter((r) => !excludedIds.has(r.id))
    .map((r) => ({
      role: r,
      conflicts: (value.duties ?? [])
        .filter((d) => d.owner === r.id && ownedTriggers.has(d.trigger))
        .map((d) => d.trigger),
    }));
  const eligibleReplacements = candidateStatus.filter(
    (c) => c.conflicts.length === 0,
  );
  const validReplacement = eligibleReplacements.find(
    (c) => c.role.id === replacement,
  )?.role;
  const blockedReason =
    hasDependents && eligibleReplacements.length === 0
      ? candidateStatus.length === 0
        ? "Cannot safely remove this role because every remaining teammate reports under it and reassignment would create a reporting cycle."
        : "Cannot safely remove this role because every remaining teammate already has a conflicting inactive duty (" +
          [...new Set(candidateStatus.flatMap((c) => c.conflicts))].join(", ") +
          ")."
      : "";
  const willEmptyDepartment =
    value.roles.filter((r) => r.department === current.department).length === 1;
  const dependentSummary = [
    directReports.length
      ? directReports.length +
        " direct " +
        (directReports.length === 1 ? "report" : "reports")
      : "",
    ownedSteps.length
      ? ownedSteps.length + " " + (ownedSteps.length === 1 ? "step" : "steps")
      : "",
    ownedDuties.length
      ? ownedDuties.length +
        " inactive " +
        (ownedDuties.length === 1 ? "duty" : "duties")
      : "",
  ]
    .filter(Boolean)
    .join(", ");

  function cancelRemoval(focusButton = false) {
    setRemovingId(null);
    setReplacement("");
    setConfirmed(false);
    if (focusButton) {
      requestAnimationFrame(() => removeBtn.current?.focus());
    }
  }

  function patch(changes: Partial<CompanyDraftRole>) {
    const role = { ...current, ...changes };
    if (!role.template) delete role.template;
    if (!role.unassigned) delete role.unassigned;
    setConfirmed(false);
    onChange({
      ...value,
      roles: value.roles.map((r) => (r.id === current.id ? role : r)),
    });
  }

  function add() {
    if (current.skills.length >= 16) {
      flag("Remove a request before adding another.");
      return;
    }
    const id = skill.toLowerCase().trim().replace(/\s+/g, "-");
    if (
      !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id) ||
      id.length < 2 ||
      id.length > 48 ||
      current.skills.includes(id)
    ) {
      flag("Choose a new skill name with 2–48 letters, numbers or hyphens.");
      return;
    }
    patch({ skills: [...current.skills, id] });
    request("");
    flag("");
  }

  function confirmRemoval() {
    if (!canRemove || blockedReason) return;
    const targetId = validReplacement?.id;
    if (hasDependents && (!targetId || !confirmed)) return;
    const nextRoles = value.roles
      .filter((r) => r.id !== current.id)
      .map((r) =>
        targetId && r.reportsTo === current.id
          ? { ...r, reportsTo: targetId }
          : r,
      );
    const nextSteps = value.steps.map((s) =>
      targetId && s.owner === current.id ? { ...s, owner: targetId } : s,
    );
    const nextDuties = value.duties?.map((d) =>
      targetId && d.owner === current.id ? { ...d, owner: targetId } : d,
    );
    const nextDraft: CompanyDraft = {
      ...value,
      roles: nextRoles,
      steps: nextSteps,
      ...(nextDuties !== undefined ? { duties: nextDuties } : {}),
    };
    setRemovingId(null);
    setReplacement("");
    setConfirmed(false);
    request("");
    flag("");
    selectId(targetId ?? nextRoles[0]?.id ?? "");
    onChange(nextDraft);
  }

  const baseRolesById = new Map(base.roles.map((r) => [r.id, r]));
  const currentRolesById = new Map(value.roles.map((r) => [r.id, r]));
  const removedRoleChanges = base.roles
    .filter((r) => !currentRolesById.has(r.id))
    .map((r) => r.name + " (" + r.id + ") · Removed");
  const roleChanges = value.roles.flatMap((r) => {
    const priorRole = baseRolesById.get(r.id);
    if (!priorRole) return [(r.name || r.id) + " (" + r.id + ") · Added"];
    const prior = describe(base, priorRole);
    return describe(value, r).flatMap((v, k) =>
      (k === 3 ? r.reportsTo !== priorRole.reportsTo : prior[k] !== v)
        ? [
            priorRole.name +
              " · " +
              ["Name", "Role", "Department", "Reports to", "Skill requests"][
                k
              ] +
              " · " +
              prior[k] +
              " → " +
              (v || "Missing"),
          ]
        : [],
    );
  });
  const baseStepsById = new Map(base.steps.map((s) => [s.id, s]));
  const stepChanges = value.steps.flatMap((step) => {
    const priorStep = baseStepsById.get(step.id);
    if (!priorStep || priorStep.owner === step.owner) return [];
    const priorOwner =
      baseRolesById.get(priorStep.owner)?.name ?? priorStep.owner;
    const nextOwner = currentRolesById.get(step.owner)?.name ?? step.owner;
    return [
      "Step " + step.id + " · Owner · " + priorOwner + " → " + nextOwner,
    ];
  });
  const baseDuties = base.duties ?? [];
  const currentDuties = value.duties ?? [];
  const dutyChanges = currentDuties.flatMap((duty, i) => {
    const priorDuty = baseDuties[i];
    if (
      !priorDuty ||
      priorDuty.trigger !== duty.trigger ||
      priorDuty.owner === duty.owner
    )
      return [];
    const priorOwner =
      baseRolesById.get(priorDuty.owner)?.name ?? priorDuty.owner;
    const nextOwner = currentRolesById.get(duty.owner)?.name ?? duty.owner;
    return [
      "Inactive duty " +
        duty.trigger +
        " · Owner · " +
        priorOwner +
        " → " +
        nextOwner +
        " (stays off)",
    ];
  });
  const changes = [
    ...(value.objective !== base.objective
      ? ["Goal · " + base.objective + " → " + value.objective]
      : []),
    ...(value.name !== base.name
      ? ["Company · " + base.name + " → " + (value.name || "Choose a name")]
      : []),
    ...removedRoleChanges,
    ...roleChanges,
    ...stepChanges,
    ...dutyChanges,
  ];
  const currentLabel = current.name.trim() || current.id;

  return (
    <div className="draftStudio">
      <details>
        <summary>Customize this team</summary>
        <label>
          Company goal
          <textarea
            maxLength={180}
            rows={2}
            value={value.objective}
            onChange={(e) => onChange({ ...value, objective: e.target.value })}
          />
        </label>
        <div className="draftColumns">
          <div
            className="draftRoster"
            role="group"
            aria-label="Choose an employee"
          >
            {value.roles.map((r) => (
              <button
                type="button"
                key={r.id}
                aria-pressed={r.id === current.id}
                onClick={() => {
                  selectId(r.id);
                  setRemovingId(null);
                  setReplacement("");
                  setConfirmed(false);
                  request("");
                  flag("");
                }}
              >
                <strong>{r.name || "Unnamed"}</strong>
                <small>{r.reportsTo ? (r.template ?? r.id) : "Manager"}</small>
              </button>
            ))}
          </div>
          <section>
            <label>
              Employee name
              <input
                value={current.name}
                maxLength={42}
                onChange={(e) => patch({ name: e.target.value })}
              />
            </label>
            {current.reportsTo ? (
              <>
                <label>
                  Role specialty
                  <select
                    value={current.template ?? ""}
                    onChange={(e) => patch({ template: e.target.value })}
                  >
                    <option value="">Original role · {current.id}</option>
                    {Object.keys(samples).map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Department
                  <select
                    value={current.department}
                    onChange={(e) =>
                      patch({
                        department: e.target.value,
                        unassigned:
                          e.target.value === "Unassigned" ? true : undefined,
                      })
                    }
                  >
                    {value.departments.map((d) => (
                      <option key={d}>{d}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Reports to
                  <select
                    value={current.reportsTo}
                    onChange={(e) => patch({ reportsTo: e.target.value })}
                  >
                    {value.roles
                      .filter((r) => r.id !== current.id)
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                  </select>
                </label>
              </>
            ) : (
              <p>
                {isSoleManager
                  ? "The manager reports directly to you and cannot be removed from this draft."
                  : "The manager reports directly to you."}
              </p>
            )}
            <strong>Skill requests</strong>
            <div className="draftSkills">
              {current.skills.map((id) => (
                <button
                  type="button"
                  key={id}
                  aria-label={"Remove request " + id}
                  onClick={() =>
                    patch({ skills: current.skills.filter((x) => x !== id) })
                  }
                >
                  {id} ×
                </button>
              ))}
            </div>
            <label>
              New skill request
              <input
                placeholder="e.g. Lead research"
                value={skill}
                maxLength={48}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    add();
                  }
                }}
                onChange={(e) => {
                  flag("");
                  request(e.target.value);
                }}
              />
            </label>
            <button
              type="button"
              className="btn"
              disabled={!skill.trim() || current.skills.length >= 16}
              onClick={add}
            >
              Add request
            </button>
            {problem && <p role="alert">{problem}</p>}
            <p>
              Requests stay inactive. You can review skills in Team or describe
              the work in a task.
            </p>
            {canRemove &&
              (removing ? (
                <div
                  className="draftRemove"
                  role="region"
                  aria-label={"Remove " + currentLabel}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      cancelRemoval(true);
                    }
                  }}
                >
                  <strong>Remove {currentLabel}?</strong>
                  {hasDependents ? (
                    <ul>
                      {directReports.length > 0 && (
                        <li>
                          Direct reports ({directReports.length}):{" "}
                          {directReports
                            .map((r) => (r.name || r.id) + " (" + r.id + ")")
                            .join(", ")}
                        </li>
                      )}
                      {ownedSteps.length > 0 && (
                        <li>
                          Workflow steps ({ownedSteps.length}):{" "}
                          {ownedSteps.map((s) => s.id).join(", ")}
                        </li>
                      )}
                      {ownedDuties.length > 0 && (
                        <li>
                          Inactive duties ({ownedDuties.length}, stay off):{" "}
                          {ownedDuties.map(dutyLabel).join(", ")}
                        </li>
                      )}
                    </ul>
                  ) : (
                    <p>
                      No direct reports, workflow steps, or inactive duties
                      depend on this role.
                    </p>
                  )}
                  {current.departmentLead && (
                    <p>
                      Department lead status for {current.department} will end
                      and will not transfer.
                    </p>
                  )}
                  {willEmptyDepartment && (
                    <p>
                      {current.department} will stay in the draft as an empty
                      department.
                    </p>
                  )}
                  <p>
                    Skills, department lead privileges, and permissions do not
                    transfer. Duties stay off.
                  </p>
                  {hasDependents &&
                    (blockedReason ? (
                      <p role="alert">{blockedReason}</p>
                    ) : (
                      <>
                        <label>
                          Replacement for dependent items
                          <select
                            value={validReplacement ? replacement : ""}
                            onChange={(e) => {
                              setReplacement(e.target.value);
                              setConfirmed(false);
                            }}
                          >
                            <option value="">Choose a replacement</option>
                            {candidateStatus.map(({ role: r, conflicts }) => (
                              <option
                                key={r.id}
                                value={r.id}
                                disabled={conflicts.length > 0}
                              >
                                {(r.name || r.id) + " (" + r.id + ")"}
                                {conflicts.length > 0
                                  ? " — already has " + conflicts.join(", ")
                                  : ""}
                              </option>
                            ))}
                          </select>
                        </label>
                        {excludedIds.size > 1 && (
                          <p>
                            <small>
                              Direct and indirect reports are excluded to
                              prevent reporting cycles.
                            </small>
                          </p>
                        )}
                        <label className="draftConfirm">
                          <input
                            type="checkbox"
                            checked={confirmed}
                            disabled={!validReplacement}
                            onChange={(e) => setConfirmed(e.target.checked)}
                          />
                          <span>
                            Confirm removing {currentLabel} and reassigning{" "}
                            {dependentSummary} to{" "}
                            {validReplacement
                              ? validReplacement.name || validReplacement.id
                              : "the selected replacement"}
                          </span>
                        </label>
                      </>
                    ))}
                  <div className="draftRemoveActions">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => cancelRemoval(true)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={
                        Boolean(blockedReason) ||
                        (hasDependents && (!validReplacement || !confirmed))
                      }
                      onClick={confirmRemoval}
                    >
                      Confirm removal
                    </button>
                  </div>
                </div>
              ) : (
                <div className="draftRemoveBar">
                  <button
                    ref={removeBtn}
                    type="button"
                    className="btn"
                    onClick={() => {
                      setRemovingId(current.id);
                      setReplacement("");
                      setConfirmed(false);
                      flag("");
                    }}
                  >
                    Remove role
                  </button>
                </div>
              ))}
          </section>
        </div>
      </details>
      {changes.length > 0 && (
        <div className="draftDelta">
          <strong>Review changes · {changes.length}</strong>
          <ul>
            {changes.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ul>
          <button
            type="button"
            className="btn"
            onClick={() => {
              onChange(base);
              setRemovingId(null);
              setReplacement("");
              setConfirmed(false);
              request("");
              flag("");
            }}
          >
            Reset changes
          </button>
        </div>
      )}
    </div>
  );
}
