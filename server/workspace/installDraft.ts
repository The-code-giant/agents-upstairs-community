import { parseCompanyDraft, companyDraftDigest } from "../team/companyDraft.ts";
import { readCadence } from "../reports/draftCadence.ts";
import { createCompany } from "../team/companies.ts";
import type { Runner } from "../runtime/runner.ts";
import { maxTeam, validField } from "../../src/team/specialties.ts";
export function installDraft(r: Runner, input: unknown, digest: unknown) {
  return installReviewed(r, input, digest).id;
}
export function installReviewed(r: Runner, input: unknown, digest: unknown) {
  const draft = parseCompanyDraft(input);
  if (companyDraftDigest(draft) !== digest) throw Error("Draft changed");
  const roots = draft.roles.filter((x) => x.reportsTo === null);
  if (
    roots.length !== 1 ||
    !validField(draft.name) ||
    new Set(draft.roles.map((p) => p.name.trim().toLowerCase())).size !==
      draft.roles.length ||
    draft.roles.length > maxTeam ||
    draft.departments.some((d) => !validField(d)) ||
    draft.roles.some(
      (p) =>
        !validField(p.name) || !validField(p.id) || !validField(p.department),
    )
  )
    throw Error("Unsupported roster");
  const root = roots[0],
    members = draft.roles.filter((x) => x !== root);
  const db = r.db;
  db.exec(
    "CREATE TABLE IF NOT EXISTS company_drafts(office TEXT PRIMARY KEY,digest TEXT UNIQUE,body TEXT NOT NULL)",
  );
  function existing() {
    const stored = db
      .prepare(
        "SELECT d.office,d.body,p.name FROM company_drafts d JOIN profiles p ON p.office=d.office JOIN companies c ON c.id=d.office WHERE d.digest=?",
      )
      .get(digest as string);
    if (!stored) return;
    if (
      companyDraftDigest(parseCompanyDraft(JSON.parse(String(stored.body)))) !==
      digest
    )
      throw Error("Template history mismatch");
    return {
      id: String(stored.office) as import("../../src/contracts.ts").Office,
      name: String(stored.name),
      created: false,
    };
  }
  const prior = existing();
  if (prior) return prior;
  try {
    const id = createCompany(
      r,
      {
        name: draft.name,
        type: "Custom team",
        job: draft.objective,
        employee: members[0]?.name ?? root.name,
        role: members[0]?.template ?? members[0]?.id ?? root.id,
        signal: "Reviewed evidence",
        contact: "Owner confirmation",
      },
      {
        manager: root.name,
        staff: members.map((x) => ({
          name: x.name,
          specialty: x.template ?? x.id.replaceAll("-", " "),
          reviewer: x.template === "Review",
        })),
        limit: 3, // Daily AI attempts. createCompany derives seat capacity separately.
        remember: false,
        hiring: false,
        defaultHeartbeat: false,
      },
      (office) => {
        const db = r.db;
        db.prepare("INSERT INTO company_drafts VALUES(?,?,?)").run(
          office,
          digest as string,
          JSON.stringify(draft),
        );
        db.prepare(
          "INSERT INTO execution_holds(scope,held,changed) VALUES(?,1,?)",
        ).run(office, Date.now());
        db.exec(
          "CREATE TABLE IF NOT EXISTS named_departments(office TEXT,name TEXT COLLATE NOCASE,PRIMARY KEY(office,name))",
        );
        for (const name of draft.departments) {
          if (
            name === "Unassigned" &&
            draft.roles.some((p) => p.unassigned) &&
            !draft.roles.some((p) => p.department === name && !p.unassigned)
          )
            continue;
          db.prepare("INSERT INTO named_departments VALUES(?,?)").run(
            office,
            name,
          );
        }

        const ids = new Map([
          [root.id, office + "-manager"],
          ...members.map(
            (p, i) => [p.id, office + "-researcher" + (i || "")] as const,
          ),
        ]);
        for (const role of draft.roles)
          if (role.skills.length)
            db.prepare("INSERT INTO proposed_skills VALUES(?,?,?)").run(
              office,
              ids.get(role.id)!,
              JSON.stringify(role.skills),
            );
        const put = db.prepare(
          "INSERT INTO reporting(office,id,department,lead) VALUES(?,?,?,?)",
        );
        for (const m of members)
          put.run(
            office,
            ids.get(m.id)!,
            m.unassigned ? "" : m.department,
            ids.get(m.reportsTo!)!,
          );
        for (const m of members)
          if (m.departmentLead)
            db.prepare("INSERT INTO department_leads VALUES(?,?,?,1)").run(
              office,
              m.department,
              ids.get(m.id)!,
            );
        for (const duty of draft.duties ?? []) {
          const cadence = readCadence(duty);
          if (!cadence) continue;
          const person = ids.get(duty.owner)!;
          if ("minutes" in cadence)
            db.prepare("INSERT INTO proposed_heartbeats VALUES(?,?,?)").run(
              office,
              person,
              cadence.minutes,
            );
          else
            db.prepare(
              "INSERT INTO report_schedules VALUES(?,?,1,'Draft',0,?)",
            ).run(office, person, JSON.stringify(cadence));
        }
        db.prepare(
          "INSERT OR IGNORE INTO department_keys SELECT office,department,lower(hex(randomblob(16))) FROM reporting WHERE office=? AND department!='' GROUP BY department",
        ).run(office);
      },
    );
    return { id, name: draft.name, created: true };
  } catch (error) {
    const concurrent = existing();
    if (concurrent) return concurrent;
    throw error;
  }
}
