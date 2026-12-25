import { HireAccess } from "./HireAccess";
import type { Registry } from "../../server/extensions/extensions";
import type { Seat } from "../../server/team/organization";
import { samples, starter } from "./roleGuide";
import { skills, presets } from "./specialties";

export function HireProposal({
  children,
  seat,
  options,
  change,
}: {
  children?: React.ReactNode;
  seat: Seat;
  options: ReturnType<Registry["access"]>["choices"];
  change: (patch: Partial<Seat>) => void;
}) {
  const role = seat.role ?? "Researcher";
  const hire = seat.hire ?? starter(role, seat.specialty);
  const base = skills({ role, specialty: seat.specialty });
  const set = (patch: Partial<typeof hire>) =>
    change({ hire: { ...hire, ...patch } });
  function useRole(specialty: string, role: "Researcher" | "Reviewer") {
    if (
      (seat.hire || seat.requests?.length) &&
      !confirm(
        "Replace this draft’s duties, writing style, skills and access requests with the selected template?",
      )
    )
      return;
    change({ role, specialty, hire: undefined, requests: undefined });
  }
  return (
    <div className="hireProposal">
      <div className="hireKind">
        <label>
          Role template
          <select
            value={
              role === "Reviewer"
                ? "Review"
                : Object.hasOwn(samples, seat.specialty) &&
                    seat.specialty !== "Review"
                  ? seat.specialty
                  : ""
            }
            onChange={(e) =>
              useRole(
                e.target.value,
                e.target.value === "Review" ? "Reviewer" : "Researcher",
              )
            }
          >
            {Object.keys(samples).map((k) => (
              <option key={k} value={k}>
                {k === "Review" ? "Independent reviewer" : k}
              </option>
            ))}
            <option value="">Custom specialty…</option>
          </select>
        </label>
        <div>
          <strong>
            {role === "Reviewer" ? "Reviews drafts" : "Creates internal drafts"}
          </strong>
          <small>
            No external tools, account access, spending or sending. Uses the
            shared office allowance only when assigned work.
          </small>
        </div>
      </div>
      <strong>Starting skills</strong>
      <div className="hireChips">
        {base.map((s) => (
          <span key={s}>{s}</span>
        ))}
      </div>
      <details>
        <summary>Additional skill sets · {hire.packs.length} of 3</summary>
        <div className="hirePacks">
          {Object.entries(presets)
            .filter(([, v]) => v !== base)
            .map(([key, items]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  aria-label={key}
                  disabled={!hire.packs.includes(key) && hire.packs.length >= 3}
                  checked={hire.packs.includes(key)}
                  onChange={(e) =>
                    set({
                      packs: e.target.checked
                        ? [...hire.packs, key]
                        : hire.packs.filter((p) => p !== key),
                    })
                  }
                />
                {key}
                <small>{items.join(" · ")}</small>
              </label>
            ))}
        </div>
      </details>
      {children}
      <HireAccess seat={seat} options={options} change={change} />
      <div className="hireFields">
        {(
          [
            ["remit", "Responsibilities", 360],
            ["voice", "Communication style", 180],
            ["deliverable", "Expected deliverable", 240],
          ] as const
        ).map(([key, label, max]) => (
          <label key={key}>
            {label}
            <textarea
              rows={3}
              maxLength={max}
              value={hire[key]}
              onChange={(ev) =>
                set({ [key]: ev.target.value.replace(/[\n\r]+/g, " ") })
              }
            />
          </label>
        ))}
      </div>
    </div>
  );
}
