import { assigned } from "../extensions/employeeSkills.ts";

import catalog from "../../sdk/catalog.json" with { type: "json" };
import { inspect } from "../../sdk/workflows/workflow.ts";
import type { Runner } from "../runtime/runner.ts";
import type { Office } from "../../src/contracts.ts";
const words = (s: string) =>
  new Set(s.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);
export function workflowFor(goal: string) {
  const terms = words(goal);
  for (const word of [
    "review",
    "include",
    "risks",
    "evidence",
    "from",
    "with",
    "this",
    "that",
    "should",
    "prepare",
  ])
    terms.delete(word);
  const score = (s: string) => [...words(s)].filter((t) => terms.has(t)).length;
  const ranked = catalog
    .map(inspect)
    .map((p) => ({
      p,
      weight:
        4 * score(p.spec.title) +
        score(
          p.spec.title + " " + p.spec.steps.map((s) => s.instruction).join(" "),
        ) +
        (p.spec.id === "project" ? 0.5 : 0),
    }))
    .sort((a, b) => b.weight - a.weight);
  return ranked[0].p;
}
export function propose(r: Runner, o: Office, goal: string) {
  const p = workflowFor(goal);
  const staff = r.team
    .get(o)
    .employees.filter(
      (x) => r.team.authorized(o, x.id) && !r.holds.employee(o, x.id).held,
    );
  const skillMap = new Map(staff.map((p) => [p.id, assigned(r, o, p).items]));
  if (!staff.length) throw Error("A researcher is required");
  const employees: string[] = [];
  for (const step of p.spec.steps) {
    const eligible = staff.filter((x) => !employees.includes(x.id));
    const pool = eligible.length ? eligible : staff;
    const label = words(step.title + " " + step.instruction);
    const fit = (name: string) =>
      [...words(name)].filter((t) => label.has(t)).length;
    employees.push(
      pool.sort(
        (a, b) =>
          fit([b.name, b.specialty, ...skillMap.get(b.id)!].join(" ")) -
          fit([a.name, a.specialty, ...skillMap.get(a.id)!].join(" ")),
      )[0].id,
    );
  }
  return { ...p, employees, generation: "manager" };
}
