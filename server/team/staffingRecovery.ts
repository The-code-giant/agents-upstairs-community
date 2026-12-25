import type { Host } from "../operations/workflows.ts";
import type { Office } from "../../src/contracts.ts";
import { missionPins, traceMemory } from "../knowledge/workMemory.ts";
import { sha } from "../../sdk/workflows/workflow.ts";
import { z } from "zod";
type Mission = ReturnType<Host["manager"]["list"]>["missions"][number];
const held =
  " FROM missions WHERE office=? AND json_extract(body,'$.state')='Needs reassignment'";
export function staffingCount(db: Host["runner"]["db"], o: Office) {
  return Number(db.prepare("SELECT count(*) n" + held).get(o)?.n);
}
function context(h: Host, o: Office) {
  const r = h.runner,
    hold = r.holds.state(o);
  const people = r.team
    .get(o)
    .employees.filter(
      (e) =>
        e.active && e.role === "Researcher" && !r.holds.employee(o, e.id).held,
    )
    .map(({ id, name }) => ({ id, name }));
  return { people, paused: h.paused() || hold.held, epoch: hold.revision };
}
function describe(
  h: Host,
  o: Office,
  id: string,
  raw: string,
  c: ReturnType<typeof context>,
) {
  const m: Mission = JSON.parse(raw);
  if (m.id !== id || m.office !== o || m.state !== "Needs reassignment")
    throw Error();
  const completed = m.artifacts.length;
  const remaining = m.grant.spec.steps.slice(completed).map((x) => x.title);
  const blocked =
    m.grant.generation !== "manager"
      ? "Installed workflow. Stop this assignment and reinstall with an active specialist."
      : traceMemory(h.runner.db, o, missionPins(m)).stale
        ? "Source material changed. Stop and prepare a new brief."
        : c.paused
          ? "Run controls are paused. Resume them before assigning work."
          : !c.people.length
            ? "No available researchers. Check your team."
            : !remaining.length
              ? "No steps remain. Check the original assignment."
              : "";
  return {
    id,
    objective: m.objective,
    completed,
    remaining,
    reason: blocked || "The assigned specialist is no longer available.",
    canResume: !blocked,
    revision: sha(JSON.stringify([o, id, raw, c, blocked])),
  };
}
export function staffingPage(h: Host, o: Office, after: number) {
  if (!Number.isSafeInteger(after) || after < 0) throw Error();
  const c = context(h, o);
  const rows = h.runner.db
    .prepare(
      "SELECT rowid cursor,id,body" +
        held +
        " AND rowid>? ORDER BY rowid LIMIT 6",
    )
    .all(o, after);
  return {
    items: rows
      .slice(0, 5)
      .map((r) => describe(h, o, String(r.id), String(r.body), c)),
    next: rows.length > 5 ? Number(rows[4].cursor) : null,
    people: c.people,
  };
}
const base = { id: z.string().min(1), revision: z.string().length(64) };
const command = z.discriminatedUnion("choice", [
  z.strictObject({ ...base, choice: z.literal("stop") }),
  z.strictObject({
    ...base,
    choice: z.literal("resume"),
    employee: z.string().min(1),
  }),
]);
export function decideStaffing(h: Host, o: Office, input: unknown) {
  const d = command.parse(input);
  return h.runner.transaction(() => {
    const row = h.runner.db
      .prepare("SELECT body" + held + " AND id=?")
      .get(o, d.id);
    if (!row) throw Error();
    const c = context(h, o);
    const item = describe(h, o, d.id, String(row.body), c);
    if (item.revision !== d.revision) throw Error();
    if (d.choice === "stop") {
      h.manager.cancel(o, d.id);
      return false;
    }
    if (!item.canResume || !c.people.some((p) => p.id === d.employee))
      throw Error();
    h.manager.reassign(o, d.id, d.employee);
    return true;
  });
}
