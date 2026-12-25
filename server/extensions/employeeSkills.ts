import { z } from "zod";
import {
  ceoSkills,
  departmentLeadSkills,
  presets,
  skills,
} from "../../src/team/specialties.ts";
import type { Runner } from "../runtime/runner.ts";
import type { Office } from "../../src/contracts.ts";
type Member = ReturnType<Runner["team"]["get"]>["employees"][number];

function isDepartmentLead(r: Runner, o: Office, e: Member) {
  if (e.role === "Manager" || !e.active) return false;
  const activeIds = new Set(
    r.team
      .get(o)
      .employees.filter((p) => p.active && p.id !== e.id)
      .map((p) => p.id),
  );
  try {
    const reports = r.db
      .prepare("SELECT id FROM reporting WHERE office=? AND lead=?")
      .all(o, e.id);
    if (reports.some((row) => activeIds.has(String(row.id)))) return true;
  } catch {
    // Minimal test DB may not initialize reporting table.
  }
  try {
    const lead = r.db
      .prepare(
        "SELECT 1 FROM department_leads WHERE office=? AND person=? AND person<>'' LIMIT 1",
      )
      .get(o, e.id);
    if (lead) return true;
  } catch {
    // Minimal test DB may not initialize department_leads table.
  }
  return false;
}

export function assigned(r: Runner, o: Office, e: Member) {
  const row = r.db
    .prepare(
      "SELECT revision,packs FROM employee_skills WHERE office=? AND employee=?",
    )
    .get(o, e.id);
  const packs: string[] = row ? JSON.parse(String(row.packs)) : [];
  return {
    revision: Number(row?.revision ?? 0),
    packs,
    items: [
      ...new Set([
        ...skills(e),
        ...(e.role === "Manager"
          ? ceoSkills
          : isDepartmentLead(r, o, e)
            ? departmentLeadSkills
            : []),
        ...packs.flatMap((p) => presets[p as keyof typeof presets]),
      ]),
    ],
  };
}
export function saveSkills(r: Runner, o: Office, input: unknown) {
  const a = z
    .object({
      person: z.string(),
      revision: z.number().int().nonnegative(),
      packs: z
        .array(z.enum(Object.keys(presets) as [string, ...string[]]))
        .max(3),
    })
    .parse(input);
  const person = r.team
    .get(o)
    .employees.find((p) => p.active && p.id === a.person);
  if (
    !person ||
    new Set(a.packs).size !== a.packs.length ||
    a.packs.some((k) => skills(person) === presets[k as keyof typeof presets])
  )
    throw Error("Select unique additional skills for an active employee.");
  const result = r.db
    .prepare(
      `INSERT INTO employee_skills(office,employee,revision,packs)
 SELECT ?,?,?,? WHERE ?=0 OR EXISTS(SELECT 1 FROM employee_skills WHERE office=? AND employee=? AND revision=?)
 ON CONFLICT(office,employee) DO UPDATE SET revision=excluded.revision,packs=excluded.packs WHERE employee_skills.revision=?`,
    )
    .run(
      o,
      a.person,
      a.revision + 1,
      JSON.stringify(a.packs),
      a.revision,
      o,
      a.person,
      a.revision,
      a.revision,
    );
  if (!result.changes)
    throw Error("Skills changed in another window. Reload and review.");
}
