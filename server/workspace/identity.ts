import { assigned } from "../extensions/employeeSkills.ts";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import type { Runner } from "../runtime/runner.ts";
import { defaults } from "../../src/team/roleGuide.ts";
import { findPersonaPreset, recommendedPersonaFor } from "../../src/team/personas.ts";
export { defaults };
import { screenNote } from "./vault.ts";

type Member = ReturnType<Runner["team"]["get"]>["employees"][number];
const field = (length: number) =>
  z
    .string()
    .trim()
    .min(2)
    .max(length)
    .regex(/^[^\p{C}]+$/u);
const optionalField = (length: number) =>
  z.string().trim().max(length).regex(/^[^\p{C}]*$/u).optional();
const update = z
  .object({
    person: z.string(),
    version: z.number().int().nonnegative(),
    remit: field(360),
    voice: field(180),
    pronouns: optionalField(48),
    personaId: optionalField(48),
    mission: optionalField(420),
    rules: optionalField(480),
    metrics: optionalField(280),
  })
  .strict();

export function profile(r: Runner, o: Office, e: Member) {
  const row = r.db
    .prepare(
      "SELECT remit,voice,pronouns,persona_id,mission,rules,metrics,version FROM employee_profiles WHERE office=? AND employee=?",
    )
    .get(o, e.id);
  const base = defaults(e);
  const suggested = recommendedPersonaFor(e);
  const personaId = String(row?.persona_id ?? "");
  const activePreset = findPersonaPreset(personaId) ?? (!row ? suggested : undefined);
  const importedLabel = personaId.startsWith("imported:")
    ? personaId
        .slice("imported:".length)
        .replace(/^cs-/, "")
        .replace(/-/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase())
    : "";
  return {
    remit: String(row?.remit ?? base.remit),
    voice: String(row?.voice ?? base.voice),
    pronouns: String(row?.pronouns ?? ""),
    personaId,
    personaName: activePreset?.name ?? importedLabel,
    mission: String(row?.mission ?? ""),
    rules: String(row?.rules ?? ""),
    metrics: String(row?.metrics ?? ""),
    recommendedPersonaId: suggested?.id ?? "",
    version: Number(row?.version ?? 0),
    base,
  };
}
export function saveProfile(r: Runner, o: Office, input: unknown) {
  const a = update.parse(input);
  screenNote(
    [a.remit, a.voice, a.pronouns, a.personaId, a.mission, a.rules, a.metrics]
      .filter(Boolean)
      .join(" "),
  );
  const e = r.team.get(o).employees.find((p) => p.id === a.person && p.active);
  if (!e) throw Error("Select an active teammate.");
  const result = r.db
    .prepare(
      `INSERT INTO employee_profiles(office,employee,version,remit,voice,pronouns,persona_id,mission,rules,metrics)
 SELECT ?,?,?,?,?,COALESCE(?, ''),COALESCE(?, ''),COALESCE(?, ''),COALESCE(?, ''),COALESCE(?, '') WHERE ?=0 OR EXISTS(SELECT 1 FROM employee_profiles WHERE office=? AND employee=? AND version=?)
 ON CONFLICT(office,employee) DO UPDATE SET version=excluded.version,remit=excluded.remit,voice=excluded.voice,pronouns=COALESCE(?,employee_profiles.pronouns),persona_id=COALESCE(?,employee_profiles.persona_id),mission=COALESCE(?,employee_profiles.mission),rules=COALESCE(?,employee_profiles.rules),metrics=COALESCE(?,employee_profiles.metrics) WHERE employee_profiles.version=?`,
    )
    .run(
      o,
      e.id,
      a.version + 1,
      a.remit,
      a.voice,
      a.pronouns ?? null,
      a.personaId ?? null,
      a.mission ?? null,
      a.rules ?? null,
      a.metrics ?? null,
      a.version,
      o,
      e.id,
      a.version,
      a.pronouns ?? null,
      a.personaId ?? null,
      a.mission ?? null,
      a.rules ?? null,
      a.metrics ?? null,
      a.version,
    );
  if (!result.changes)
    throw Error("This profile changed. Reload Team before saving.");
}
export function personaBrief(r: Runner, o: Office, e?: Member) {
  if (!e) return undefined;
  const p = profile(r, o, e);
  const preset = findPersonaPreset(p.personaId) ?? recommendedPersonaFor(e);
  const mission = p.mission || preset?.mission || "";
  const rules = p.rules || preset?.rules || "";
  const metrics = p.metrics || preset?.metrics || "";
  return {
    name: e.name,
    role: e.role,
    ...(e.specialty ? { specialty: e.specialty } : {}),
    ...(p.personaName ? { persona: p.personaName } : {}),
    remit: p.remit,
    ...(mission ? { mission } : {}),
    ...(rules ? { rules } : {}),
    ...(metrics ? { metrics } : {}),
    voice: p.voice,
  };
}
export function identity(r: Runner, o: Office, e: Member) {
  const { remit, voice, pronouns, personaId, personaName, mission, rules, metrics } =
    profile(r, o, e);
  const preset = findPersonaPreset(personaId) ?? recommendedPersonaFor(e);
  const link = r.db
    .prepare("SELECT department,lead FROM reporting WHERE office=? AND id=?")
    .get(o, e.id);
  const active = r.team.get(o).employees.filter((p) => p.active);
  const lead =
    active.find((p) => p.id === link?.lead) ??
    active.find((p) => p.role === "Manager");
  return {
    name: e.name,
    ...(pronouns ? { pronouns } : {}),
    role: e.role,
    specialty: e.specialty,
    deliverable: e.deliverable,
    department: link?.department || undefined,
    reportsTo: e.role === "Manager" ? "Company owner" : lead?.name,
    ...(personaName ? { persona: personaName } : {}),
    remit,
    ...(mission || preset?.mission ? { mission: mission || preset?.mission } : {}),
    ...(rules || preset?.rules ? { rules: rules || preset?.rules } : {}),
    ...(metrics || preset?.metrics ? { metrics: metrics || preset?.metrics } : {}),
    voice,
    skills: assigned(r, o, e).items,
  };
}
