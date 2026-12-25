import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { maxTeam, validField } from "../../src/team/specialties.ts";
import { reportingPaths } from "../../src/team/reportingPaths.ts";
import { createCompany } from "../team/companies.ts";
import { recoverOffline, sealHistory, historyPage } from "./backup.ts";
import { screenNote } from "./vault.ts";
import type { Runner } from "../runtime/runner.ts";

const key = z.string().regex(/^[a-zA-Z0-9+/=]{40,128}$/);
const file = z.string().min(80).max(44739356);
const request = z.strictObject({
  office: z.string().regex(/^[a-z0-9]{1,80}$/),
  key,
  copy: file,
  history: file,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  approval: z
    .strictObject({ id: z.string().uuid(), reconciled: z.literal(true) })
    .optional(),
});
const field = z.string().trim().refine(validField);
const roster = z.object({
  profile: z
    .array(
      z.strictObject({
        name: field,
        objective: z.string().trim().min(2).max(600),
      }),
    )
    .length(1),
  employees: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        name: field,
        role: z.enum(["Manager", "Researcher", "Reviewer"]),
        specialty: field.optional(),
        retired: z.literal(false),
      }),
    )
    .min(1)
    .max(maxTeam),
  departments: z.array(field),
  reporting: z.array(
    z.strictObject({
      id: z.string(),
      lead: z.string(),
      department: z.union([z.literal(""), field]),
    }),
  ),
});

function describe(result: ReturnType<typeof recoverOffline>) {
  const { profile, employees, reporting, departments } = roster.parse(
    result.records,
  );
  const managers = employees.filter((p) => p.role === "Manager");
  if (
    managers.length !== 1 ||
    new Set(reporting.map((r) => r.id)).size !== reporting.length
  )
    throw Error("Roster");
  const boss = managers[0];
  const staff = employees
    .filter((p) => p !== boss)
    .map((p) => {
      const link = reporting.find((row) => row.id === p.id);
      const lead = link?.lead
        ? employees.find((e) => e.id === link.lead)
        : boss;
      if (!lead || (link?.department && !departments.includes(link.department)))
        throw Error("Reporting");
      return {
        name: p.name,
        role: p.role,
        specialty: p.specialty ?? p.role,
        department: link?.department ?? "",
        lead: lead.name,
      };
    });
  if (
    reportingPaths(
      staff.map(({ role, ...seat }) => seat),
      boss.name,
    ).issue
  )
    throw Error("Reporting");
  const plan = {
    ...profile[0],
    people: [
      {
        name: boss.name,
        role: boss.role,
        lead: "",
        department: "",
        specialty: "Manager",
      },
      ...staff,
    ],
    departments,
    created: result.created,
    checked: result.checked,
    excluded: result.excluded,
    counts: result.counts.map(({ section, count }) => ({ section, count })),
  };
  screenNote(JSON.stringify(plan));
  return plan;
}

export class RestoreOffice {
  private pending?: { id: string; digest: string; until: number };
  constructor(private r: Runner) {
    r.db.exec(
      "CREATE TABLE IF NOT EXISTS recovered_history(office TEXT PRIMARY KEY,created INTEGER,checked INTEGER,summary TEXT,data BLOB NOT NULL)",
    );
  }
  status(o: string) {
    const row = this.r.db
      .prepare(
        "SELECT created,checked,summary FROM recovered_history WHERE office=?",
      )
      .get(o);
    if (!row) return;
    return {
      created: Number(row.created),
      checked: Number(row.checked),
      counts: JSON.parse(String(row.summary)) as {
        section: string;
        count: number;
      }[],
    };
  }
  read(o: string, input: unknown) {
    const a = z
      .strictObject({
        op: z.literal("readRecovered"),
        key,
        section: z.string().max(30),
        offset: z.number().int().min(0).max(32000000),
      })
      .parse(input);
    const row = this.r.db
      .prepare("SELECT data FROM recovered_history WHERE office=?")
      .get(o);
    if (!(row?.data instanceof Uint8Array)) throw Error("No history");
    return historyPage(o, a.key, Buffer.from(row.data), a.section, a.offset);
  }
  act(input: unknown, session: string, now = Date.now()) {
    const r = this.r,
      db = r.db;
    function empty() {
      if (
        r.lab.examples ||
        !db.prepare("SELECT 1 FROM local_owner").get() ||
        db
          .prepare(
            "SELECT 1 FROM offices UNION ALL SELECT 1 FROM companies LIMIT 1",
          )
          .get()
      )
        throw Error("Requires fresh installation");
    }
    empty();
    const started = performance.now();
    const a = request.parse(input);
    const result = recoverOffline(
      a.office,
      a.key,
      Buffer.from(a.copy, "base64"),
      Buffer.from(a.history, "base64"),
      a.fingerprint,
      now,
    );
    const plan = describe(result);
    const digest = createHash("sha256")
      .update(
        JSON.stringify([
          session,
          a.office,
          a.fingerprint,
          r.holds.current("*").revision,
          plan,
          result.counts,
        ]),
      )
      .digest("hex");
    if (!a.approval) {
      const id = randomUUID();
      this.pending = { id, digest, until: now + 600000 };
      return { ...plan, id, elapsed: Math.ceil(performance.now() - started) };
    }
    const pending = this.pending;
    if (
      !pending ||
      pending.id !== a.approval.id ||
      pending.digest !== digest ||
      now >= pending.until
    )
      throw Error("Review again");
    this.pending = undefined;
    const [boss, ...members] = plan.people;
    const id = createCompany(
      r,
      {
        name: plan.name,
        type: "Recovered office",
        job: plan.objective,
        employee: members[0]?.name ?? boss.name,
        role: members[0]?.specialty ?? "Manager",
        signal: "Owner review",
        contact: "Owner confirmation",
      },
      {
        manager: boss.name,
        staff: members.map((p) => ({
          name: p.name,
          specialty: p.specialty,
          reviewer: p.role === "Reviewer",
        })),
        limit: Math.min(3, r.cap),
        remember: false,
        hiring: false,
      },
      (office) => {
        if (db.prepare("SELECT 1 FROM offices WHERE id<>? LIMIT 1").get(office))
          throw Error("Workspace changed");
        db.prepare(
          "INSERT INTO execution_holds(scope,held,changed) VALUES(?,1,?)",
        ).run(office, now);
        const ids = new Map(
          r.team.get(office).employees.map((p) => [p.name, p.id]),
        );
        for (const department of plan.departments)
          db.prepare("INSERT INTO named_departments VALUES(?,?)").run(
            office,
            department,
          );
        for (const person of members)
          db.prepare("INSERT INTO reporting VALUES(?,?,?,?)").run(
            office,
            ids.get(person.name)!,
            person.department,
            ids.get(person.lead)!,
          );
        const bytes = sealHistory(office, a.key, result.records);
        db.prepare("INSERT INTO recovered_history VALUES(?,?,?,?,?)").run(
          office,
          result.created,
          result.checked,
          JSON.stringify(plan.counts),
          bytes,
        );
        if (
          !r.holds.state(office).held ||
          ids.size !== plan.people.length ||
          db.prepare("PRAGMA foreign_key_check").get()
        )
          throw Error("Restore did not verify");
      },
    );
    return { office: id };
  }
}
