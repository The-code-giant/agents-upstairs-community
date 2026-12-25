import type { Seat } from "../../server/team/organization";
import { maxTeam, presets } from "./specialties";
import { samples, starter } from "./roleGuide";

export const byteLimit = 16384;
const format = "companyos.team/1";
type Member = {
  specialty: string;
  department: number | null;
  lead: number | null;
  packs: string[];
};
type Bundle = { format: string; members: Member[] };
export type Selection = Omit<Member, "department" | "lead"> & {
  name: string;
  department: string;
  lead: string;
};

export function parseBundle(raw: string): Bundle {
  if (new TextEncoder().encode(raw).length > byteLimit)
    throw Error("Choose a team file up to 16 KB.");
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    throw Error("Choose an Agents Upstairs team JSON file.");
  }
  const members = value?.members;
  if (
    value?.format !== format ||
    !Array.isArray(members) ||
    members.length < 1 ||
    members.length >= maxTeam
  )
    throw Error("Use a version 1 team file with 1 to 49 roles.");
  // The vocabulary is entirely ASCII and needs no escapes. Count all keys
  // before accepting the parsed object so duplicate JSON fields cannot hide.
  if (
    raw.includes("\\") ||
    raw.split(":").length !== 3 + members.length * 4 ||
    Object.keys(value).length !== 2
  )
    throw Error("Remove extra, repeated or escaped fields.");
  for (const [i, m] of members.entries()) {
    if (
      !m ||
      Object.keys(m).length !== 4 ||
      typeof m.specialty !== "string" ||
      !Object.hasOwn(samples, m.specialty) ||
      (m.department !== null &&
        (!Number.isInteger(m.department) ||
          m.department < 1 ||
          m.department >= maxTeam)) ||
      (m.lead !== null &&
        (!Number.isInteger(m.lead) ||
          m.lead < 0 ||
          m.lead >= members.length)) ||
      !Array.isArray(m.packs) ||
      m.packs.length > 3 ||
      new Set(m.packs).size !== m.packs.length ||
      m.packs.some(
        (p: unknown) =>
          typeof p !== "string" ||
          p === m.specialty ||
          !Object.hasOwn(presets, p),
      )
    )
      throw Error(
        "Check the role, group, supervisor and built-in skills for person " +
          (i + 1) +
          ".",
      );
  }
  for (const person of members) {
    let lead = person.lead;
    const seen = new Set<number>();
    while (lead !== null) {
      if (seen.has(lead))
        throw Error("Reporting lines form a loop. Check the supervisors.");
      seen.add(lead);
      lead = members[lead].lead;
    }
  }
  return value;
}

export function buildBundle(selection: Selection[]) {
  const groups = [
    ...new Set(selection.map((p) => p.department).filter(Boolean)),
  ];
  const members = selection.map((p) => {
    const index = selection.findIndex((other) => other.name === p.lead);
    return {
      specialty: p.specialty,
      packs: p.packs.filter((k) => k !== p.specialty),
      department: p.department ? groups.indexOf(p.department) + 1 : null,
      lead: index < 0 ? null : index,
    };
  });
  const raw = JSON.stringify({ format, members }, null, 2);
  parseBundle(raw);
  return raw;
}

function allocate(existing: string[]) {
  const taken = new Set(existing.map((v) => v.trim().toLowerCase()));
  return (prefix: string) => {
    let n = 1;
    while (taken.has((prefix + " " + n).toLowerCase())) n++;
    const label = prefix + " " + n;
    taken.add(label.toLowerCase());
    return label;
  };
}

export function localSeats(
  bundle: Bundle,
  boss: string,
  existing: string[],
  departments: string[],
): Seat[] {
  const next = allocate([...existing, boss]);
  const group = allocate(departments);
  const groups = new Map<number, string>();
  const names = bundle.members.map((m) => next(m.specialty));
  return bundle.members.map((m, i) => {
    const role = m.specialty === "Review" ? "Reviewer" : "Researcher";
    if (m.department !== null && !groups.has(m.department))
      groups.set(m.department, group("Group"));
    return {
      name: names[i],
      role,
      specialty: m.specialty,
      lead: m.lead === null ? boss : names[m.lead],
      department: m.department === null ? "" : groups.get(m.department)!,
      hire: { ...starter(role, m.specialty), packs: [...m.packs] },
    };
  });
}
