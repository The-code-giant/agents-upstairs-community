import type { Runner } from "../runtime/runner.ts";
import type { Office } from "../../src/contracts.ts";

type Person = ReturnType<Runner["team"]["get"]>["employees"][number];
function table(r: Runner, name: string) {
  return !!r.db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
    .get(name);
}

export function availableSpecialists(r: Runner, o: Office, people: Person[]) {
  const current = r.team.get(o).employees.filter((p) => p.active);
  const manager = current.find((p) => p.role === "Manager");
  const active = new Set(
    current.filter((p) => !r.holds.employee(o, p.id).held).map((p) => p.id),
  );
  const leads = new Map<string, string>();
  if (table(r, "reporting"))
    for (const row of r.db
      .prepare("SELECT id,lead FROM reporting WHERE office=?")
      .all(o)) {
      if (row.lead) leads.set(String(row.id), String(row.lead));
    }
  return people.filter((p) => {
    if (
      !manager ||
      !p.active ||
      p.role !== "Researcher" ||
      !current.some((c) => c.id === p.id && c.role === "Researcher")
    )
      return false;
    let id = p.id;
    const chain = new Set<string>();
    while (active.has(id) && !chain.has(id)) {
      if (id === manager.id) return true;
      chain.add(id);
      id = leads.get(id) ?? manager.id;
    }
    return false;
  });
}

// Read assignment IDs only unless a report explicitly requests the actor's own titles.
function* openAssignments(
  r: Runner,
  o: Office,
  excluded: string,
  person: string | null = null,
  details = false,
) {
  if (!table(r, "projects")) return;
  const rows = r.db
    .prepare(
      `
      SELECT json_extract(body,'$.actor') actor, json_extract(body,'$.state') state,
        CASE WHEN json_extract(body,'$.actor')=? THEN substr(json_extract(body,'$.goal'),1,120) END goal,
        (SELECT json_group_array(json_extract(value,'$.employee')) FROM json_each(body,'$.reads')
          WHERE json_extract(value,'$.result') IS NULL) readers
      FROM projects WHERE office=? AND id<>? AND json_extract(body,'$.state') NOT IN ('Complete','Canceled')
      AND (? IS NULL OR json_extract(body,'$.actor')=? OR json_array_length(body,'$.reads')>0)
      ${details ? "ORDER BY state='Needs input' DESC,rowid DESC" : ""}
  `,
    )
    .iterate(details ? person : null, o, excluded, person, person);
  for (const row of rows) {
    const state = String(row.state);
    const active = ["Assigned", "Planning", "Review"].includes(state);
    const readers: string[] = active ? JSON.parse(String(row.readers)) : [];
    yield { active, state, actor: String(row.actor), readers, goal: row.goal };
  }
}

export function commitments(r: Runner, o: Office, excludedProject = "") {
  const load = workflowLoad(r, o);
  const add = (id: string) => load.set(id, (load.get(id) ?? 0) + 1);
  for (const row of openAssignments(r, o, excludedProject)) {
    if (!row.active) continue;
    if (row.readers.length) row.readers.forEach(add);
    else add(row.actor);
  }
  return load;
}

function workflowLoad(r: Runner, o: Office, person: string | null = null) {
  const load = new Map<string, number>();
  if (table(r, "missions")) {
    for (const row of r.db
      .prepare(
        `
      SELECT step.value person,count(*) n FROM missions m, json_each(m.body,'$.grant.employees') step
      WHERE m.office=? AND json_extract(m.body,'$.state') IN ('Queued','Running','Budget paused','Waiting for quota')
        AND (? IS NULL OR step.value=?) AND step.key>=json_array_length(m.body,'$.artifacts') GROUP BY step.value
    `,
      )
      .iterate(o, person, person)) {
      const id = String(row.person);
      load.set(id, (load.get(id) ?? 0) + Number(row.n));
    }
  }
  return load;
}

export function workloadLine(
  p: number,
  b: number,
  r: number,
  s: number,
): string {
  const parts: string[] = [];
  if (p > 0) parts.push(`${p} open · ${b} waiting for input`);
  if (r > 0) parts.push(`${r} independent ${r === 1 ? "read" : "reads"}`);
  if (s > 0) parts.push(`${s} pending workflow ${s === 1 ? "step" : "steps"}`);
  return parts.join(" · ") || "No open assignments";
}

export function assignmentSnapshot(
  r: Runner,
  o: Office,
  person: string,
  details = false,
) {
  let projects = 0,
    blocked = 0,
    reads = 0;
  const titles: string[] = [];
  for (const row of openAssignments(r, o, "", person, details)) {
    if (row.readers.length) {
      reads += row.readers.filter((id) => id === person).length;
    } else if (row.actor === person) {
      projects++;
      if (row.state === "Needs input") blocked++;
      if (details && titles.length < 10)
        titles.push(row.state + " — " + String(row.goal).slice(0, 120));
    }
  }
  const steps = workflowLoad(r, o, person).get(person) ?? 0;
  const line = workloadLine(projects, blocked, reads, steps);
  const busy = projects + reads + steps > 0;
  if (!details) return { line, busy };
  if (!projects && !reads && !steps) return { line: line + ".", busy };
  if (projects > 10)
    titles.push("View Work for the remaining " + (projects - 10));
  return { line: [line, ...titles].join("\n"), busy };
}

export function assignmentSummary(
  r: Runner,
  o: Office,
  person: string,
  details = false,
) {
  return assignmentSnapshot(r, o, person, details).line;
}

export function capacityReply(
  rows: { name: string; specialty?: string; active: number }[],
  paused: boolean,
): string {
  const parts: string[] = [];
  if (paused)
    parts.push(
      "Heads up, work is paused right now, so nothing new will move forward until you resume.",
    );
  if (!rows.length) {
    parts.push(
      "No specialists have an active reporting path. Check Team for pauses or vacancies.",
    );
  } else {
    const sorted = [...rows].sort(
      (a, b) => a.active - b.active || a.name.localeCompare(b.name),
    );
    const shown = sorted.slice(0, 4);
    const rest = sorted.slice(4);
    parts.push("Lightest workloads");
    for (const person of shown) {
      parts.push(
        [person.name, person.specialty, person.active + " active"]
          .filter(Boolean)
          .join(" · "),
      );
    }
    if (rest.length) {
      const cutoff = shown[shown.length - 1]?.active ?? 0;
      const tied = rest.filter((r) => r.active === cutoff).length;
      const heavier = rest.length - tied;
      const overflow: string[] = [];
      if (tied)
        overflow.push(
          `${tied} more ${tied === 1 ? "person is" : "people are"} tied at ${cutoff} active`,
        );
      if (heavier)
        overflow.push(
          `${heavier} ${heavier === 1 ? "other carries a heavier load" : "others carry heavier loads"}`,
        );
      parts.push(`${overflow.join(", and ")}.`);
    }
  }
  parts.push(
    "I counted active project assignments and pending workflow steps. Check availability before assigning.",
  );
  return parts.join("\n");
}
