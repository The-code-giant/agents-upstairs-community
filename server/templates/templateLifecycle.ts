import { readCadence } from "../reports/draftCadence.ts";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  companyDraftDigest,
  parseCompanyDraft,
  type CompanyDraft,
} from "../team/companyDraft.ts";
import type { Office } from "../../src/contracts.ts";
import type { Runner } from "../runtime/runner.ts";
import { validField } from "../../src/team/specialties.ts";
const contract = z.strictObject({
  mode: z.enum(["update", "rollback", "detach"]),
  draft: z.unknown().optional(),
  receipt: z.string().length(64).optional(),
  choices: z.record(z.string(), z.enum(["keep", "use"])).optional(),
});
type Choice = {
  key: string;
  label: string;
  base: string;
  current: string;
  next: string;
  conflict: boolean;
  manual: boolean;
  supervisor?: boolean;
  department?: boolean;
  reason?: string;
};
const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
const version = (d: CompanyDraft) =>
  d.version.split(".").reduce((a, b) => a * 10000 + Number(b), 0);
// Owner edits and the proposed chart may each be valid, yet form a cycle together.
function validateHierarchy(root: string, links: Map<string, string>) {
  const verified = new Set([root]);
  for (const person of links.keys()) {
    const seen = new Set<string>();
    let id = person;
    while (!verified.has(id)) {
      const lead = links.get(id);
      if (!lead || seen.has(id))
        throw Error(
          "Check reporting lines. The selected supervisors must lead to the manager without a loop.",
        );
      seen.add(id);
      id = lead;
    }
    for (const id of seen) verified.add(id);
  }
}
export function initTemplates(r: Runner) {
  r.db.exec(
    "CREATE TABLE IF NOT EXISTS company_drafts(office TEXT PRIMARY KEY,digest TEXT UNIQUE,body TEXT NOT NULL);CREATE TABLE IF NOT EXISTS draft_changes(office TEXT,revision INTEGER,body TEXT,previous TEXT,action TEXT,stamp INTEGER,receipt TEXT,PRIMARY KEY(office,revision))",
  );
}
export function templateInfo(r: Runner, o: Office) {
  const row = r.db
    .prepare("SELECT body FROM company_drafts WHERE office=?")
    .get(o);
  if (!row) return;
  const rev = r.db
    .prepare(
      "SELECT * FROM draft_changes WHERE office=? ORDER BY revision DESC LIMIT 1",
    )
    .get(o);
  if (rev?.action === "detach") return;
  const d = JSON.parse(String(rev?.body ?? row.body));
  return { name: d.id, version: d.version, rollback: !!rev?.previous };
}
export function manageTemplate(r: Runner, o: Office, input: unknown) {
  const cmd = contract.parse(input),
    db = r.db;
  db.exec(cmd.receipt ? "BEGIN IMMEDIATE" : "BEGIN");
  try {
    const original = db
      .prepare("SELECT * FROM company_drafts WHERE office=?")
      .get(o);
    if (!original || !templateInfo(r, o)) throw Error("No attached template.");
    const initial = parseCompanyDraft(JSON.parse(String(original.body)));
    if (companyDraftDigest(initial) !== original.digest)
      throw Error("Invalid installation history.");
    const prev = db
      .prepare(
        "SELECT * FROM draft_changes WHERE office=? ORDER BY revision DESC LIMIT 1",
      )
      .get(o);
    const base = prev
      ? parseCompanyDraft(JSON.parse(String(prev.body)))
      : initial;
    const detach = cmd.mode === "detach";
    const next = detach
      ? base
      : cmd.mode === "rollback"
        ? parseCompanyDraft(JSON.parse(String(prev?.previous)))
        : parseCompanyDraft(cmd.draft);
    if (
      base.id !== next.id ||
      (cmd.mode === "update" && version(next) <= version(base))
    )
      throw Error("Choose a newer version of the same template.");
    const rows = (table: string) =>
      db
        .prepare("SELECT * FROM " + table + " WHERE office=? ORDER BY rowid")
        .all(o);
    const roster = r.team.get(o),
      profile = rows("profiles")[0],
      skills = rows("proposed_skills"),
      hold = r.holds.state(o);
    const projects = rows("projects"),
      jobs = rows("work"),
      missions = rows("missions");
    const state = (x: Record<string, unknown>) =>
      JSON.parse(String(x.body)).state;
    const open = projects.filter(
      (x) => !["Complete", "Canceled"].includes(state(x)),
    ).length;
    const running = r.holds.running(o);
    const changes: Choice[] = [],
      manual: string[] = [];
    const values = new Map<string, string>();
    function field(
      key: string,
      label: string,
      b: string,
      c: string,
      n: string,
      locked = false,
    ) {
      if (b === c && c === n) return;
      const conflict = b !== c && b !== n && n !== c && !locked;
      changes.push({
        key,
        label,
        base: b,
        current: c,
        next: n,
        conflict,
        manual: locked,
      });
      const choice = cmd.choices?.[key];
      if (cmd.receipt && conflict && !choice)
        throw Error("Resolve each conflict first.");
      if (!locked && (choice === "use" || (!choice && c === b)))
        values.set(key, n);
    }
    const holdReason =
      r.holds.incident("*") || r.holds.incident(o)
        ? "Finish emergency review before template changes."
        : !hold.held
          ? "Pause this company in Run controls before applying."
          : running
            ? "Wait for running tasks to finish."
            : "";
    if (!detach) {
      field("name", "Company name", base.name, String(profile.name), next.name);
      field(
        "objective",
        "Company goal",
        base.objective,
        String(profile.objective),
        next.objective,
      );
    }
    const edits: (() => void)[] = [];
    const heartbeats = rows("proposed_heartbeats"),
      reports = rows("report_schedules");
    let removedSkills = 0,
      removedTimers = 0;
    const reporting = rows("reporting");
    // Membership controls notebook visibility. Bind the preview to group identity,
    // appointments and note scopes without returning any note content.
    const groups = rows("named_departments");
    const keys = rows("department_keys");
    const leads = rows("department_leads");
    const scopes = db
      .prepare(
        "SELECT id,department FROM note_scope WHERE office=? AND department IS NOT NULL ORDER BY id",
      )
      .all(o);
    const moves = new Map<string, string>();
    const root = o + "-manager";
    const active = new Map(
      roster.employees.filter((p) => p.active).map((p) => [p.id, p.name]),
    );
    const links = new Map(
      [...active.keys()]
        .filter((id) => id !== root)
        .map((id) => [
          id,
          String(reporting.find((row) => row.id === id)?.lead || root),
        ]),
    );
    const changesOfLead = new Map<string, string>();
    const installedIds = new Map<string, string>();
    let member = 0;
    for (const role of initial.roles)
      installedIds.set(
        role.id,
        role.reportsTo === null ? root : o + "-researcher" + (member++ || ""),
      );
    const busyTeam =
      open > 0 ||
      missions.some((x) =>
        [
          "Queued",
          "Running",
          "Budget paused",
          "Waiting for quota",
          "Needs reassignment",
          "Ready for owner",
        ].includes(state(x)),
      ) ||
      jobs.some((x) =>
        ["Running", "Awaiting review", "Queued"].includes(state(x)),
      );

    for (const role of initial.roles) {
      const employee = installedIds.get(role.id)!;
      const p = roster.employees.find((e) => e.id === employee);
      const b = base.roles.find((e) => e.id === role.id),
        n = next.roles.find((e) => e.id === role.id);
      if (
        !p ||
        !b ||
        !n ||
        (role.reportsTo === null) !== (n.reportsTo === null)
      )
        throw Error(
          "A role is missing or the manager changed. Review staffing in Team first.",
        );
      const key = role.id + ".",
        label = p.name + " · ";
      const current = skills.find((s) => s.employee === employee);
      const requests: string[] = current
        ? JSON.parse(String(current.requests))
        : [];
      if (detach) {
        for (const duty of initial.duties ?? []) {
          if (duty.owner !== role.id) continue;
          const rule = readCadence(duty);
          if (!rule) continue;
          if ("minutes" in rule) {
            if (
              !heartbeats.some(
                (h) => h.person === employee && h.minutes === rule.minutes,
              )
            )
              continue;
            edits.push(() => {
              db.prepare(
                "DELETE FROM proposed_heartbeats WHERE office=? AND person=?",
              ).run(o, employee);
            });
          } else {
            if (
              !reports.some(
                (t) =>
                  t.person === employee &&
                  t.revision === 1 &&
                  t.status === "Draft" &&
                  t.rule === JSON.stringify(rule),
              )
            )
              continue;
            edits.push(() => {
              db.prepare(
                "DELETE FROM report_schedules WHERE office=? AND person=? AND revision=1 AND status='Draft'",
              ).run(o, employee);
            });
          }
          removedTimers++;
        }
        if (
          requests.length &&
          (hash(requests) === hash(b.skills) ||
            hash(requests) === hash(role.skills))
        ) {
          removedSkills++;
          edits.push(() => {
            db.prepare(
              "DELETE FROM proposed_skills WHERE office=? AND employee=?",
            ).run(o, employee);
          });
        }
        continue;
      }
      if (!p.active) {
        manual.push(p.name + " · Retired, left unchanged");
        continue;
      }
      field(key + "name", label + "Name", b.name, p.name, n.name);
      if (role.reportsTo !== null) {
        const spec = (x: CompanyDraft["roles"][number]) =>
          x.template ?? x.id.replaceAll("-", " ");
        field(
          key + "job",
          label + "Specialty",
          spec(b),
          p.specialty ?? "",
          spec(n),
          open > 0 || p.role === "Reviewer" || n.template === "Review",
        );
      }
      field(
        key + "skills",
        label + "Skill requests",
        b.skills.join(", "),
        requests.join(", "),
        n.skills.join(", "),
      );
      if (role.reportsTo !== null) {
        const row = reporting.find((x) => x.id === employee);
        const membership = (role: CompanyDraft["roles"][number]) =>
          role.unassigned ? "" : role.department;
        const from = String(row?.department ?? "");
        const prior = membership(b);
        const to = membership(n);
        if (prior !== from || prior !== to) {
          const k = key + "department";
          const names = [from, to].filter(Boolean);
          const unknown = names.some(
            (name) =>
              !groups.some((g) => g.name === name) ||
              (reporting.some((member) => member.department === name) &&
                !keys.some((group) => group.name === name)),
          );
          const protectedNotes = keys.some(
            (group) =>
              names.includes(String(group.name)) &&
              scopes.some((scope) => scope.department === group.id),
          );
          const reason =
            !row || unknown
              ? "Check department setup in Team before moving this person."
              : leads.some((lead) => lead.person === employee) ||
                  n.departmentLead
                ? "Review department leadership in Team before moving this person."
                : protectedNotes
                  ? "This move could change access to saved department notes. Review access separately in Team."
                  : busyTeam ||
                      jobs.some((x) =>
                        [
                          "Waiting for quota",
                          "Budget paused",
                          "Quiet hours",
                        ].includes(state(x)),
                      )
                    ? "Unfinished work stays with its current department. Review the handoff in Team."
                    : undefined;
          const required = !reason && prior !== to && from !== to;
          const display = (name: string) =>
            !name
              ? "Unassigned"
              : name === "Unassigned"
                ? "Unassigned (named department)"
                : name;
          changes.push({
            key: k,
            label: label + "Department",
            department: true,
            base: display(prior),
            current: display(from),
            next: display(to),
            manual: !!reason,
            reason,
            conflict: required,
          });
          const choice = cmd.choices?.[k];
          if (cmd.receipt && required && !choice)
            throw Error("Resolve each department change before applying.");
          if (cmd.receipt && choice === "use" && reason)
            throw Error(
              "Review department membership in Team before applying.",
            );
          if (!reason && choice === "use" && from !== to)
            moves.set(employee, to);
        }
        const before = installedIds.get(b.reportsTo!);
        const now = links.get(employee)!;
        const target = installedIds.get(n.reportsTo!);
        if (before !== now || b.reportsTo !== n.reportsTo || target !== now) {
          const k = key + "supervisor";
          const proposed = next.roles.find((x) => x.id === n.reportsTo)!;
          const reason =
            !row || !target || !active.has(target)
              ? "Review staffing in Team first."
              : busyTeam
                ? "Open work stays with its current team. Review the handoff in Team."
                : undefined;
          const manual = !!reason;
          const required =
            !manual && target !== now && b.reportsTo !== n.reportsTo;
          changes.push({
            key: k,
            label: label + "Reports to",
            supervisor: true,
            manual,
            reason,
            base:
              base.roles.find((x) => x.id === b.reportsTo)?.name ??
              "Unavailable",
            current: active.get(now) ?? "Unavailable",
            next:
              (target && active.get(target)) ||
              proposed.name + " (needs setup)",
            conflict: required,
          });
          const choice = cmd.choices?.[k];
          if (cmd.receipt && required && !choice)
            throw Error("Resolve each reporting change before applying.");
          if (cmd.receipt && choice === "use" && manual)
            throw Error("Check reporting lines in Team before applying.");
          if (!manual && choice === "use" && target && target !== now) {
            links.set(employee, target);
            changesOfLead.set(employee, target);
          }
        }
      }
      if (
        b.departmentLead !== n.departmentLead ||
        (role.reportsTo === null && b.department !== n.department)
      )
        manual.push(label + "Review department leadership separately in Team.");
      edits.push(() => {
        p.name = values.get(key + "name") ?? p.name;
        if (values.has(key + "job")) p.specialty = values.get(key + "job");
        if (values.has(key + "skills")) {
          db.prepare(
            "DELETE FROM proposed_skills WHERE office=? AND employee=?",
          ).run(o, employee);
          if (n.skills.length)
            db.prepare("INSERT INTO proposed_skills VALUES(?,?,?)").run(
              o,
              employee,
              JSON.stringify(n.skills),
            );
        }
      });
    }
    if (!detach) {
      for (const n of next.roles)
        if (!initial.roles.some((x) => x.id === n.id))
          manual.push(n.name + " · Hire separately in Team");
      if (hash(base.duties) !== hash(next.duties))
        manual.push(
          "Routine changes remain inactive. Review schedules in Automations.",
        );
      if (hash(base.steps) !== hash(next.steps))
        manual.push("Workflow changes need separate review in Work.");
    }
    const revision = Number(prev?.revision ?? 0) + 1;
    const receipt = hash([
      o,
      revision,
      hold,
      roster,
      profile,
      skills,
      projects,
      jobs,
      missions,
      reporting,
      groups,
      keys,
      leads,
      scopes,
      rows("employee_skills"),
      heartbeats,
      reports,
      rows("employee_checks"),
      cmd.mode,
      base,
      next,
      changes,
    ]);
    const result = {
      receipt,
      changes,
      manual,
      from: base.version,
      to: next.version,
      open,
      projects: projects.length,
      jobs: jobs.length,
      missions: missions.length,
      running,
      holdReason,
      remove: removedSkills,
      removedTimers,
    };
    if (cmd.receipt) {
      if (cmd.receipt !== receipt || holdReason)
        throw Error("Workspace changed or unavailable. Review again.");
      if (changesOfLead.size) {
        if (!active.has(root))
          throw Error("Check reporting lines in Team first.");
        validateHierarchy(root, links);
        const setLead = db.prepare(
          "UPDATE reporting SET lead=? WHERE office=? AND id=?",
        );
        for (const [employee, target] of changesOfLead) {
          if (setLead.run(target, o, employee).changes !== 1)
            throw Error("Workspace changed. Review again.");
        }
      }
      if (moves.size) {
        const move = db.prepare(
          "UPDATE reporting SET department=? WHERE office=? AND id=?",
        );
        for (const [employee, department] of moves) {
          if (move.run(department, o, employee).changes !== 1)
            throw Error("Workspace changed. Review again.");
        }
        const ensureKey = db.prepare(
          "INSERT OR IGNORE INTO department_keys VALUES(?,?,lower(hex(randomblob(16))))",
        );
        for (const name of new Set(moves.values()))
          if (name) ensureKey.run(o, name);
        // Retire only vacated group identities, after all moves including swaps.
        const retireKey = db.prepare(
          "DELETE FROM department_keys WHERE office=? AND name=? AND NOT EXISTS (SELECT 1 FROM reporting WHERE office=? AND department=?)",
        );
        for (const member of reporting)
          if (member.department && moves.has(String(member.id)))
            retireKey.run(o, member.department, o, member.department);
      }
      edits.forEach((f) => f());
      if (!detach) {
        const name = values.get("name") ?? String(profile.name),
          objective = values.get("objective") ?? String(profile.objective);
        const normalize = (v: string) =>
          v.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
        const active = roster.employees.filter((e) => e.active);
        if (
          !validField(name) ||
          objective.length > 600 ||
          active.some((e) => !validField(e.name)) ||
          new Set(active.map((e) => normalize(e.name))).size !== active.length
        )
          throw Error("Check names and goal length.");
        if (
          name !== profile.name &&
          (db
            .prepare("SELECT name FROM profiles WHERE office<>?")
            .all(o)
            .some((x) => normalize(String(x.name)) === normalize(name)) ||
            Object.entries(r.lab.templates()).some(
              ([id, x]) => id !== o && normalize(x.name) === normalize(name),
            ))
        )
          throw Error("Company name already used.");
        db.prepare("UPDATE profiles SET name=?,objective=? WHERE office=?").run(
          name,
          objective,
          o,
        );
        db.prepare("UPDATE staff_rosters SET body=? WHERE office=?").run(
          JSON.stringify(roster),
          o,
        );
      }
      db.prepare("INSERT INTO draft_changes VALUES(?,?,?,?,?,?,?)").run(
        o,
        revision,
        JSON.stringify(next),
        cmd.mode === "update" ? JSON.stringify(base) : null,
        cmd.mode,
        Date.now(),
        receipt,
      );
    }
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
