import type { Office } from "../../src/contracts.ts";
import type { OfficeService } from "../operations/officeService.ts";
import { chart } from "../team/organization.ts";
export type Hit = {
  kind: "People" | "Projects" | "Tasks" | "Questions";
  id: string;
  title: string;
  detail: string;
  project?: string;
};
export function findTargets(desk: OfficeService, o: Office) {
  const team = desk.c.people(o);
  const names = new Map(team.map((p) => [p.id, p.name]));
  const seats = new Map(chart(desk.c, o).map((s) => [s.name, s.department]));
  const label = (id: string) => names.get(id) ?? "Former employee";
  const people: Hit[] = team.map((p) => ({
    kind: "People",
    id: p.id,
    title: p.name,
    detail: [
      p.role === "Manager" ? "General manager" : p.specialty || p.role,
      seats.get(p.name),
    ]
      .filter(Boolean)
      .join(" · "),
  }));
  const questions: Hit[] = [],
    projects: Hit[] = [],
    tasks: Hit[] = [];
  for (const p of desk.list(o)) {
    const code = p.id.slice(0, 8);
    if (p.state === "Needs input" && p.question)
      questions.push({
        kind: "Questions",
        id: p.question.id,
        project: p.id,
        title: p.question.text,
        detail: label(p.question.actor) + " · " + p.goal + " · " + code,
      });
    projects.push({
      kind: "Projects",
      id: p.id,
      title: p.goal,
      detail: p.state + " · " + code,
    });
    p.tickets.forEach((t, i) =>
      tasks.push({
        kind: "Tasks",
        id: t.id,
        project: p.id,
        title: t.task,
        detail:
          label(t.employee) + " · " + p.goal + " · " + code + " / " + (i + 1),
      }),
    );
  }
  return { office: o, items: [...questions, ...people, ...projects, ...tasks] };
}
