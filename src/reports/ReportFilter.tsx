import { useId, useMemo } from "react";

export interface ReportFilterProps {
  rows: readonly { person: string; created: number }[];
  names: ReadonlyMap<string, string>;
  value: string;
  onChange: (v: string) => void;
}

const FALLBACK_NAME = "Former employee";

function displayNameFor(
  person: string,
  names: ReadonlyMap<string, string>,
): string {
  const name = names.get(person)?.trim();
  return name ? name : FALLBACK_NAME;
}

function compareText(a: string, b: string): number {
  return (
    a.localeCompare(b, undefined, { sensitivity: "base" }) ||
    a.localeCompare(b) ||
    (a < b ? -1 : a > b ? 1 : 0)
  );
}

export function ReportFilter({
  rows,
  names,
  value,
  onChange,
}: ReportFilterProps) {
  const selectId = useId();

  const { options, selectedCount } = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (row.person !== "") {
        counts.set(row.person, (counts.get(row.person) ?? 0) + 1);
      }
    }
    if (value !== "" && !counts.has(value)) {
      counts.set(value, 0);
    }

    const sorted = Array.from(counts, ([person, count]) => ({
      person,
      count,
      baseName: displayNameFor(person, names),
    })).sort(
      (a, b) =>
        compareText(a.baseName, b.baseName) ||
        (a.person < b.person ? -1 : a.person > b.person ? 1 : 0),
    );

    const groupSizes = new Map<string, number>();
    for (const item of sorted) {
      const key = item.baseName.toLocaleLowerCase();
      groupSizes.set(key, (groupSizes.get(key) ?? 0) + 1);
    }

    const seen = new Map<string, number>();
    const options = sorted.map((item) => {
      const key = item.baseName.toLocaleLowerCase();
      const index = (seen.get(key) ?? 0) + 1;
      seen.set(key, index);
      const uniqueName =
        (groupSizes.get(key) ?? 0) > 1
          ? `${item.baseName} #${index}`
          : item.baseName;
      return {
        person: item.person,
        label: `${uniqueName} (${item.count})`,
      };
    });

    return {
      options,
      selectedCount: value === "" ? rows.length : (counts.get(value) ?? 0),
    };
  }, [rows, names, value]);

  const isFiltered = value !== "";
  const isEmptySelection = isFiltered && selectedCount === 0;

  return (
    <div className="reportFilter">
      <label htmlFor={selectId}>Filter reports by employee</label>
      <select
        id={selectId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">All employees ({rows.length})</option>
        {options.map((opt) => (
          <option key={opt.person} value={opt.person}>
            {opt.label}
          </option>
        ))}
      </select>
      {isFiltered && (
        <button type="button" onClick={() => onChange("")}>
          Show all ({rows.length})
        </button>
      )}
      {isEmptySelection && (
        <span role="status">No open reports for this employee.</span>
      )}
    </div>
  );
}
