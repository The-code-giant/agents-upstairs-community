import { useRef, useState } from "react";
import { ListFilter, X } from "lucide-react";
import type { Seat } from "../../server/team/organization";

export function projectDepartments(rows: Seat[], selected: string[]) {
  if (!selected.length) return { chart: rows, members: rows };
  const members = rows.filter((s) => selected.includes(s.department));
  const byName = new Map(rows.map((s) => [s.name, s]));
  const visible = new Set<string>();
  for (const member of members) {
    let person: Seat | undefined = member;
    while (person && !visible.has(person.name)) {
      visible.add(person.name);
      person = byName.get(person.lead);
    }
  }
  return { chart: rows.filter((s) => visible.has(s.name)), members };
}

export function DepartmentFilter({
  groups,
  selected,
  rows,
  apply,
}: {
  groups: string[];
  selected: string[];
  rows: Seat[];
  apply: (next: string[]) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, change] = useState<string[]>([]);
  return (
    <>
      <button
        className="filterTeam"
        data-on={!!selected.length}
        aria-haspopup="dialog"
        onClick={() => {
          change(selected);
          ref.current?.showModal();
        }}
      >
        <ListFilter size={16} />{" "}
        {selected.length
          ? "Departments (" + selected.length + ")"
          : "Filter team"}
      </button>
      <dialog ref={ref} className="teamFilters" aria-label="Filter team">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            apply(draft.filter((group) => groups.includes(group)));
            ref.current?.close();
          }}
        >
          <header>
            <strong>Filter team</strong>
            <button
              type="button"
              aria-label="Close filters"
              onClick={() => ref.current?.close()}
            >
              <X size={18} />
            </button>
          </header>
          <p>
            Choose departments to show. The chart keeps their reporting lines
            visible. Leave all unchecked to see everyone.
          </p>
          <div>
            {groups.map((group) => (
              <label key={group}>
                <input
                  type="checkbox"
                  checked={draft.includes(group)}
                  onChange={(event) =>
                    change(
                      event.target.checked
                        ? [...draft, group]
                        : draft.filter((g) => g !== group),
                    )
                  }
                />
                <span>{group || "No department"}</span>
                <small>
                  {rows.filter((row) => row.department === group).length}
                </small>
              </label>
            ))}
          </div>
          <footer>
            <button type="button" onClick={() => change([])}>
              Clear
            </button>
            <button className="hot" type="submit">
              {draft.length ? "Apply filters" : "Show everyone"}
            </button>
          </footer>
        </form>
      </dialog>
    </>
  );
}
