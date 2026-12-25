import {
  COMPANY_DRAFT_FORMAT,
  parseCompanyDraft,
  type CompanyDraftDuty,
  type CompanyDraftRole,
} from "../../server/team/companyDraft.ts";
import type { OfficeService } from "../../server/operations/officeService.ts";
import { samples } from "./roleGuide.ts";
import { maxTeam, presets } from "./specialties.ts";
export type TeamView = ReturnType<OfficeService["view"]>;
export function blueprintRole(person: TeamView["people"][number]) {
  if (person.role === "Manager") return "Management";
  if (person.role === "Reviewer") return "Review";
  const title = person.specialty || "Research";
  return title !== "Review" && Object.hasOwn(samples, title) ? title : "";
}
export function blueprint(
  data: TeamView,
  mapping: Record<string, string>,
  routines: boolean,
  localZones: boolean,
) {
  const root = data.people.find((p) => p.role === "Manager");
  if (
    !root ||
    data.people.length > maxTeam ||
    data.people.length !== data.seats.length + 1
  )
    throw Error("Refresh Team before exporting the company.");
  const people = [root, ...data.people.filter((p) => p !== root)];
  const ids = new Map(
    people.map((p, i) => [p.name, i ? "member-" + i : "manager"]),
  );
  if (ids.size !== people.length)
    throw Error("Give each person a unique name.");
  const departments = data.departments.map((_, i) => "Group " + (i + 1));
  const duties: CompanyDraftDuty[] = [];
  const roles = people.map((p, i): CompanyDraftRole => {
    const id = ids.get(p.name)!;
    const seat = data.seats.find((x) => x.name === p.name);
    const template = blueprintRole(p) || mapping[p.id];
    if (i && !Object.hasOwn(samples, template))
      throw Error("Choose a public role for every custom job.");
    if (i && (!seat || !ids.has(seat.lead)))
      throw Error("Check each reporting line before exporting.");
    const group = seat?.department;
    const department = group
      ? departments[data.departments.indexOf(group)]
      : "Unassigned";
    if (!department) throw Error("Refresh Team to check departments.");
    if (routines) {
      const hb = data.heartbeats[p.id];
      const minutes = hb?.minutes || hb?.proposed;
      if (minutes)
        duties.push({
          owner: id,
          trigger: "heartbeat",
          enabled: false,
          minutes,
        });
      const s = data.routines[p.id];
      if (s && s.status !== "Archived" && s.status !== "Employee inactive") {
        duties.push({
          owner: id,
          trigger: "assignment-report",
          enabled: false,
          days: [...s.rule.days],
          time: s.rule.time,
          zone: localZones ? s.rule.zone : "UTC",
          policy: s.policy,
        });
      }
    }
    const packs = data.employeeSkills[p.id].packs;
    if (!packs.every((x) => Object.hasOwn(presets, x)))
      throw Error("Review unsupported skill requests.");
    return {
      id,
      name: i ? template + " " + i : "General manager",
      department,
      reportsTo: seat ? ids.get(seat.lead)! : null,
      ...(i ? { template } : {}),
      ...(!group ? { unassigned: true } : {}),
      ...(group && data.departmentLeads[group]?.person === p.id
        ? { departmentLead: true }
        : {}),
      skills: packs
        .filter((x) => x !== template)
        .map((x) => x.toLowerCase().replaceAll(" ", "-")),
    };
  });
  return parseCompanyDraft({
    format: COMPANY_DRAFT_FORMAT,
    id: "portable-office",
    version: "1.0.0",
    name: "New workspace",
    objective: "Review the team and define a first project.",
    departments: ["Unassigned", ...departments],
    roles,
    duties,
    steps: [{ id: "review-team", owner: "manager", after: [] }],
    connections: [],
    grants: [],
    mode: "draft",
  });
}
