import { reportingPaths } from "../../src/team/reportingPaths.ts";
import { Registry } from "../extensions/extensions.ts";
import { saveSkills } from "../extensions/employeeSkills.ts";
import { saveProfile } from "../workspace/identity.ts";
import { screenNote } from "../workspace/vault.ts";
import { presets } from "../../src/team/specialties.ts";
import { preferences } from "../runtime/runSettings.ts";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import type { Conversations } from "../conversation/conversations.ts";
import { maxTeam, validField } from "../../src/team/specialties.ts";
import { temporaryCount } from "./temporary.ts";
const name = z.string().trim().min(1).max(80);
const short = z.string().trim().refine(validField);
const prose = (n: number) =>
  z
    .string()
    .trim()
    .min(2)
    .max(n)
    .regex(/^[^\p{C}]+$/u);
const hire = z
  .object({
    remit: prose(360),
    voice: prose(180),
    deliverable: prose(240),
    packs: z
      .array(z.enum(Object.keys(presets) as [string, ...string[]]))
      .max(3),
  })
  .strict();
export { hire as hireProfileSchema };
const spec = z
  .array(
    z.object({
      name,
      specialty: short,
      department: z.string().trim().max(42),
      lead: name,
      settings: preferences.optional(),
      role: z.enum(["Researcher", "Reviewer"]).optional(),
      hire: hire.optional(),
      requests: z
        .array(
          z
            .object({
              id: z.string().max(46),
              revision: z.string().regex(/^[0-9a-f]{64}$/),
            })
            .strict(),
        )
        .max(5)
        .optional(),
    }),
  )
  .max(maxTeam - 1);
export type Seat = z.infer<typeof spec>[number];
export function hasOpenGoalSeat(c: Conversations, o: Office) {
  return c.people(o).length + temporaryCount(c.r.db, o) < c.r.team.get(o).limit;
}
export function chart(c: Conversations, o: Office) {
  const people = c.people(o),
    root = people.find((p) => p.role === "Manager")!;
  const rows = c.r.db.prepare("SELECT * FROM reporting WHERE office=?").all(o);
  return people
    .filter((p) => p !== root)
    .map((p) => {
      const row = rows.find((r) => r.id === p.id);
      return {
        name: p.name,
        specialty: p.specialty || p.role,
        department: String(row?.department || ""),
        lead: people.find((l) => l.id === row?.lead)?.name || root.name,
      };
    });
}
export function organize(
  c: Conversations,
  o: Office,
  input: unknown,
  save = false,
  beforeCommit?: () => void,
) {
  const parsed = spec.safeParse(input);
  if (!parsed.success)
    throw Error(
      "Check names, specialties and departments. Up to 50 people including your manager.",
    );
  const seats = parsed.data;
  const people = c.people(o),
    root = people.find((p) => p.role === "Manager")!;
  const map = new Map(seats.map((s) => [s.name, s]));
  if (
    new Set([root.name, ...map.keys()].map((n) => n.toLowerCase())).size !==
      seats.length + 1 ||
    people.some((p) => p !== root && !map.has(p.name))
  )
    throw Error(
      "Keep existing employees and give each new person a unique name.",
    );
  const { issue } = reportingPaths(seats, root.name);
  if (issue) throw Error(issue);
  for (const seat of seats) {
    if (seat.hire)
      screenNote(
        [
          seat.name,
          seat.specialty,
          seat.department,
          seat.hire.remit,
          seat.hire.voice,
          seat.hire.deliverable,
        ].join(" "),
      );
  }
  if (!save) return seats;
  const db = c.r.db;
  db.exec("SAVEPOINT organization");
  try {
    for (const s of seats)
      if (!people.some((p) => p.name === s.name))
        c.r.team.apply(o, {
          kind: "ownerHire",
          name: s.name,
          specialty: s.specialty,
          role: s.role ?? "Researcher",
          settings: s.settings,
        });
    const roster = c.r.team.get(o);
    const find = (name: string) =>
      roster.employees.find((p) => p.active && p.name === name)!;
    for (const s of seats) {
      const p = find(s.name);
      p.specialty = s.specialty;
      if (s.requests?.length) {
        if (people.some((old) => old.id === p.id))
          throw Error("Only new hires can request extensions here.");
        new Registry(db, c.r.team).requestForHire(o, p.id, s.requests);
      }
      if (s.hire && !people.some((old) => old.id === p.id)) {
        const { remit, voice, packs, deliverable } = s.hire;
        saveProfile(c.r, o, { person: p.id, version: 0, remit, voice });
        if (packs.length)
          saveSkills(c.r, o, { person: p.id, revision: 0, packs });
        p.deliverable = deliverable;
      }
      db.prepare(
        "INSERT INTO reporting VALUES(?,?,?,?) ON CONFLICT(office,id) DO UPDATE SET department=excluded.department,lead=excluded.lead",
      ).run(o, p.id, s.department, find(s.lead).id);
    }
    db.prepare("UPDATE staff_rosters SET body=? WHERE office=?").run(
      JSON.stringify(roster),
      o,
    );
    db.exec(
      "CREATE TABLE IF NOT EXISTS department_keys(office TEXT,name TEXT,id TEXT,PRIMARY KEY(office,name))",
    );
    db.prepare(
      "DELETE FROM department_keys WHERE office=? AND name NOT IN (SELECT department FROM reporting WHERE office=?)",
    ).run(o, o);
    db.prepare(
      "INSERT OR IGNORE INTO department_keys SELECT office,department,lower(hex(randomblob(16))) FROM reporting WHERE office=? AND department!='' GROUP BY department",
    ).run(o);
    beforeCommit?.();
    db.exec("RELEASE organization");
    return seats;
  } catch (e) {
    db.exec("ROLLBACK TO organization; RELEASE organization");
    throw e;
  }
}
