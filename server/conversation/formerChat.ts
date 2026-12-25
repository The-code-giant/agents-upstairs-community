import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import type { Projects } from "../projects/projects.ts";

const request = z
  .object({
    kind: z.literal("formerChat"),
    person: z.string().min(1).max(128),
    before: z.string().uuid().optional(),
  })
  .strict();

type Turn = {
  id: string;
  question: string;
  reply: string | null;
  state: string;
  at: number;
};
const direct = `FROM dialogue d WHERE d.office=? AND d.person=?
 AND NOT EXISTS (SELECT 1 FROM dialogue_scope s WHERE s.office=d.office AND s.id=d.id)`;

export function formerChat(board: Projects, office: Office, input: unknown) {
  const { person, before } = request.parse(input);
  const { db, team } = board.c.r;
  const former = team
    .get(office)
    .employees.find((p) => p.id === person && !p.active);
  if (!former) throw Error("This archived conversation is unavailable.");
  const cursor =
    before &&
    db
      .prepare("SELECT d.rowid AS pos " + direct + " AND d.id=?")
      .get(office, person, before);
  if (before && !cursor) throw Error("Refresh to read this conversation.");
  const turns = db
    .prepare(
      "SELECT d.id,d.question,d.reply,d.state,d.at " +
        direct +
        (cursor ? " AND d.rowid < ?" : "") +
        " ORDER BY d.rowid DESC LIMIT 31",
    )
    .all(office, person, ...(cursor ? [cursor.pos] : [])) as Turn[];
  const more = turns.length > 30;
  const messages = turns.slice(0, 30).reverse();
  const projects = board
    .list(office)
    .filter(
      (p) =>
        p.state === "Needs input" &&
        (p.indirectDepartures?.includes(person) ||
          p.reads?.some((r) => r.employee === person && !r.result) ||
          [...p.tickets, ...(p.queuedRevisions ?? [])].some(
            (t) => t.needsReplacement && t.employee === person,
          )),
    )
    .map((p) => ({
      id: p.id,
      goal: p.goal,
      choice: p.handoffRequired
        ? "Choose next specialist"
        : p.reads?.some((r) => r.employee === person && !r.result)
          ? "Replace reader"
          : "Review planning",
    }));
  const goals = board.companyGoals
    .view(office, [])
    .goals.filter((g) => g.status === "Active" && g.owner.id === person)
    .map((g) => g.title);
  const missions = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='missions'",
    )
    .get()
    ? db
        .prepare(
          `SELECT json_extract(body,'$.objective') AS goal FROM missions WHERE office=?
        AND json_extract(body,'$.state')='Needs reassignment'
        AND EXISTS(SELECT 1 FROM json_each(missions.body,'$.grant.employees') WHERE value=?)`,
        )
        .all(office, person)
        .map((row) => String(row.goal))
    : [];
  return {
    messages,
    before: more ? messages[0].id : undefined,
    projects,
    goals,
    missions,
  };
}
