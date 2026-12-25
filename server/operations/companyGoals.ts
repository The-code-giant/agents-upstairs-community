import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
import type { Conversations } from "../conversation/conversations.ts";
import type { Project } from "../projects/projects.ts";
import { screenNote } from "../workspace/vault.ts";
import { createHash } from "node:crypto";
const number = z.number().finite().min(-1e12).max(1e12);
const text = (n: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(n)
    .refine((v) => {
      screenNote(v);
      return true;
    });
const id = z.string().uuid();
const date = z.iso.date();
export const goalRef = z
  .object({ id, version: z.number().int().nonnegative() })
  .strict();
const ticket = z
  .object({
    project: id,
    ticket: z.string().min(1),
    digest: z.string().length(64),
  })
  .strict();
const create = z
  .object({
    op: z.literal("create"),
    id,
    title: text(120),
    owner: z.string(),
    unit: text(50),
    baseline: number,
    target: number,
    review: date,
  })
  .strict();
const link = z
  .object({ op: z.literal("link"), project: id, attach: z.boolean() })
  .strict();
const measure = z
  .object({
    op: z.literal("measure"),
    day: date,
    value: number,
    source: text(500),
    artifact: ticket.optional(),
    correction: z.boolean().optional(),
  })
  .strict();
const review = z
  .object({
    op: z.literal("review"),
    decision: z.enum(["Continue", "Achieved", "Stopped", "Reopen"]),
    note: text(500),
    next: date.optional(),
  })
  .strict();
const change = z.discriminatedUnion("op", [
  create,
  ...[
    link,
    measure,
    review,
    z.object({ op: z.literal("owner"), owner: z.string() }).strict(),
  ].map((s) => s.extend(goalRef.shape)),
] as const);
type Owner = { id: string; name: string };
type Event = (
  | { op: "owner"; person: Owner }
  | (z.infer<typeof link> & { title: string })
  | (z.infer<typeof measure> & { pin?: string; label?: string })
  | z.infer<typeof review>
) & { at: number; accountable: Owner };
type Goal = Omit<z.infer<typeof create>, "owner" | "op"> & {
  initial: Owner;
  events: Event[];
  created: number;
};
export function localDay(now = new Date()) {
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}
function pin(p: Project | undefined, ref: z.infer<typeof ticket>) {
  const t = p?.tickets.find((t) => t.id === ref.ticket);
  if (
    p?.state !== "Complete" ||
    p.approval?.scope !== "internal" ||
    p.approval.digest !== ref.digest ||
    !t?.accepted ||
    !t.output?.trim()
  )
    return;
  return createHash("sha256")
    .update(
      JSON.stringify([p.id, p.approval, t.id, t.task, t.employee, t.output]),
    )
    .digest("hex");
}
export class CompanyGoals {
  constructor(
    private c: Conversations,
    private accepted: (o: Office, p: Project) => boolean,
  ) {
    this.c.r.db.exec(
      "CREATE TABLE IF NOT EXISTS company_goals(office TEXT NOT NULL,id TEXT NOT NULL,version INTEGER NOT NULL,body TEXT NOT NULL, PRIMARY KEY(office,id))",
    );
  }
  owners(o: Office) {
    const leads = new Set(
      this.c.r.db
        .prepare("SELECT DISTINCT lead FROM reporting WHERE office=?")
        .all(o)
        .map((r) => r.lead),
    );
    return this.c
      .people(o)
      .filter((p) => p.role === "Manager" || leads.has(p.id))
      .map(({ id, name }) => ({ id, name }));
  }
  private project(o: Office, id: string) {
    const row = this.c.r.db
      .prepare("SELECT body FROM projects WHERE office=? AND id=?")
      .get(o, id);
    return row ? (JSON.parse(String(row.body)) as Project) : undefined;
  }
  private state(g: Goal, owners: Owner[]) {
    let owner = g.initial,
      review = g.review,
      status: "Active" | "Stopped" | "Achieved" = "Active";
    const linked = new Set<string>();
    let latest: Extract<Event, { op: "measure" }> | undefined;
    for (const e of g.events) {
      switch (e.op) {
        case "owner":
          owner = e.person;
          break;
        case "link":
          if (e.attach) linked.add(e.project);
          else linked.delete(e.project);
          break;
        case "measure":
          latest = e;
          break;
        case "review":
          status =
            e.decision === "Stopped" || e.decision === "Achieved"
              ? e.decision
              : "Active";
          if (e.next) review = e.next;
          break;
      }
    }
    const current = owners.find((x) => x.id === owner.id);
    return {
      owner: current ?? owner,
      missing: !current,
      review,
      status,
      linked: [...linked],
      latest,
      version: g.events.length,
    };
  }
  view(o: Office, projects: Project[]) {
    const owners = this.owners(o);
    const byId = new Map(
      projects.filter((p) => this.accepted(o, p)).map((p) => [p.id, p]),
    );
    const goals = this.c.r.db
      .prepare(
        "SELECT body FROM company_goals WHERE office=? ORDER BY rowid DESC",
      )
      .all(o)
      .map((row) => {
        const g = JSON.parse(String(row.body)) as Goal;
        const state = this.state(g, owners);
        const stale = g.events.flatMap((e, i) =>
          e.op === "measure" &&
          e.artifact &&
          (!e.pin || pin(byId.get(e.artifact.project), e.artifact) !== e.pin)
            ? [i]
            : [],
        );
        return { ...g, ...state, stale };
      });
    const clock = new Date();
    const today = localDay(clock);
    clock.setDate(clock.getDate() + 1);
    return {
      goals,
      owners,
      approved: [...byId.keys()],
      today,
      tomorrow: localDay(clock),
    };
  }
  act(o: Office, input: unknown) {
    const a = change.parse(input);
    const db = this.c.r.db;
    db.exec("SAVEPOINT company_goal_edit");
    try {
      const owners = this.owners(o);
      const person = (id: string) => {
        const p = owners.find((x) => x.id === id);
        if (!p)
          throw Error(
            "Choose an active manager or a lead with direct reports.",
          );
        return p;
      };
      const now = Date.now(),
        today = localDay();
      if (a.op === "create") {
        const { op, owner, ...fields } = a;
        if (a.baseline === a.target)
          throw Error("Choose a target different from the baseline.");
        if (a.review < today)
          throw Error("Choose today or a future review date.");
        const g: Goal = {
          ...fields,
          created: now,
          initial: person(owner),
          events: [],
        };
        if (
          !db
            .prepare("INSERT OR IGNORE INTO company_goals VALUES(?,?,0,?)")
            .run(o, a.id, JSON.stringify(g)).changes
        )
          throw Error("Goal already exists. Reload Work.");
      } else {
        const row = db
          .prepare(
            "SELECT body FROM company_goals WHERE office=? AND id=? AND version=?",
          )
          .get(o, a.id, a.version);
        if (!row)
          throw Error(
            "Goal changed. Reload Work and review the latest values.",
          );
        const g = JSON.parse(String(row.body)) as Goal;
        const s = this.state(g, owners);
        const base = { at: now, accountable: s.owner };
        if (a.op === "owner") {
          if (a.owner === s.owner.id)
            throw Error("Choose a different manager.");
          g.events.push({ ...base, op: "owner", person: person(a.owner) });
        } else {
          if (s.missing) throw Error("Reassign this goal before continuing.");
          if (
            (s.status !== "Active") !==
            (a.op === "review" && a.decision === "Reopen")
          )
            throw Error("Review the goal status first.");
          if (a.op === "link") {
            const p = this.project(o, a.project);
            if (!p || s.linked.includes(a.project) === a.attach)
              throw Error("Check the linked project and retry.");
            g.events.push({
              ...base,
              op: "link",
              project: a.project,
              title: p.goal,
              attach: a.attach,
            });
          } else if (a.op === "measure") {
            if (
              a.day > today ||
              a.day < (s.latest?.day ?? "") ||
              !!a.correction !== (s.latest?.day === a.day)
            )
              throw Error(
                "Use a later observation date or explicitly correct the latest measurement.",
              );
            const p = a.artifact && this.project(o, a.artifact.project);
            const fingerprint =
              p && this.accepted(o, p) && a.artifact
                ? pin(p, a.artifact)
                : undefined;
            if (
              a.artifact &&
              (!fingerprint || !s.linked.includes(a.artifact.project))
            )
              throw Error("Choose an accepted draft from a linked project.");
            g.events.push({
              ...base,
              op: "measure",
              source: a.source,
              day: a.day,
              value: a.value,
              correction: a.correction,
              artifact: a.artifact,
              pin: fingerprint,
              label: p?.tickets.find((t) => t.id === a.artifact?.ticket)?.task,
            });
          } else {
            const schedule =
              a.decision === "Continue" || a.decision === "Reopen";
            if (schedule ? !a.next || a.next <= today : !!a.next)
              throw Error(
                "Set a future review date only when continuing or reopening.",
              );
            if (a.decision === "Achieved") {
              const m = s.latest;
              if (
                !m ||
                (g.target > g.baseline
                  ? m.value < g.target
                  : m.value > g.target)
              )
                throw Error("Record an observation meeting the target first.");
              const cited = m.artifact && this.project(o, m.artifact.project);
              if (
                m.artifact &&
                (!m.pin ||
                  !cited ||
                  !this.accepted(o, cited) ||
                  m.pin !== pin(cited, m.artifact))
              )
                throw Error("Recheck the cited draft before closing.");
            }
            g.events.push({
              ...base,
              op: "review",
              decision: a.decision,
              note: a.note,
              next: a.next,
            });
          }
        }
        if (
          !db
            .prepare(
              "UPDATE company_goals SET body=?,version=version+1 WHERE office=? AND id=? AND version=?",
            )
            .run(JSON.stringify(g), o, a.id, a.version).changes
        )
          throw Error("Goal changed. Reload Work.");
      }
      db.exec("RELEASE company_goal_edit");
    } catch (e) {
      db.exec("ROLLBACK TO company_goal_edit; RELEASE company_goal_edit");
      throw e;
    }
  }
}
