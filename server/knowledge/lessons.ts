import {
  initScores,
  recordScores,
  scoresFor,
  scoreAnswers,
} from "./lessonScores.ts";
import type { Project } from "../projects/projects.ts";
import { acceptedDraft, hashText } from "../projects/projects.ts";
import { projectMemory } from "./projectMemory.ts";
import type { Conversations } from "../conversation/conversations.ts";
import { screenNote } from "../workspace/vault.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Office } from "../../src/contracts.ts";
type Task = Project["tickets"][number];
type RecordRow = {
  id: string;
  binding: string;
  version: number;
  employee: string;
  project: string;
  ticket: string;
  proof: string;
  wording: string | null;
  at: number;
  ended: number | null;
};
export function initLessons(c: Conversations) {
  initScores(c.r.db);
  c.r.db.exec(`CREATE TABLE IF NOT EXISTS project_lessons(
 office TEXT,id TEXT,binding TEXT,version INTEGER,employee TEXT,project TEXT,ticket TEXT,proof TEXT,wording TEXT,at INTEGER,ended INTEGER,
 PRIMARY KEY(office,id),UNIQUE(office,binding,version));
 CREATE TABLE IF NOT EXISTS lesson_reviews(
 office TEXT,project TEXT,ticket TEXT,proof TEXT,revision INTEGER,state TEXT,draft TEXT,
 PRIMARY KEY(office,project,ticket,proof));
 CREATE TABLE IF NOT EXISTS lesson_recovery(
 office TEXT,current_id TEXT,prior_id TEXT,wording TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,seen INTEGER NOT NULL,seal TEXT NOT NULL,
 PRIMARY KEY(office,current_id));
 CREATE TABLE IF NOT EXISTS lesson_restored(
 office TEXT,id TEXT,prior_id TEXT,expires INTEGER,PRIMARY KEY(office,id));
 CREATE TRIGGER IF NOT EXISTS drop_lesson_recovery AFTER UPDATE OF ended ON project_lessons
 WHEN NEW.ended IS NOT NULL BEGIN
 DELETE FROM lesson_recovery WHERE office=NEW.office AND current_id=NEW.id;
 END;
 CREATE UNIQUE INDEX IF NOT EXISTS one_project_lesson ON project_lessons(office,binding) WHERE ended IS NULL;`);
}
const norm = (s: string) => s.normalize("NFC").replace(/\r\n?/g, "\n").trim();
export function binding(p: Project, t: Task) {
  return hashText(
    JSON.stringify([
      t.employee,
      ...[p.goal, t.task, t.criteria, p.success ?? "", p.followUp ?? ""].map(
        norm,
      ),
    ]),
  );
}
function read(c: Conversations, o: Office, id: string) {
  const row = c.r.db
    .prepare("SELECT body FROM projects WHERE office=? AND id=?")
    .get(o, id);
  return row ? (JSON.parse(String(row.body)) as Project) : undefined;
}
function active(c: Conversations, o: Office, id: string) {
  return c.r.db
    .prepare(
      "SELECT * FROM project_lessons WHERE office=? AND id=? AND ended IS NULL",
    )
    .get(o, id) as RecordRow | undefined;
}
function current(c: Conversations, o: Office, l: RecordRow, trail: string[]) {
  if (!l.wording || trail.length >= 12 || trail.includes(l.project)) return;
  const source = read(c, o, l.project),
    t = source?.tickets.find((t) => t.id === l.ticket);
  if (
    !source ||
    !t ||
    !acceptedDraft(o, source) ||
    source.approval?.digest !== l.proof ||
    binding(source, t) !== l.binding ||
    t.employee !== l.employee ||
    !c.people(o).some((x) => x.id === l.employee)
  )
    return;
  if (projectMemory(c, o, source, [...trail, l.project]).stale) return;
  return { source, t };
}
// Trace only current evidence. An old, already stale receipt cannot lose
// validity a second time. Keep the graph local and return no source wording.
export function departureEvidence(c: Conversations, o: Office, person: string, projects: Project[]) {
  const lessons = c.r.db.prepare(
    "SELECT * FROM project_lessons WHERE office=? AND ended IS NULL ORDER BY id",
  ).all(o) as RecordRow[];
  const lost = new Set<string>();
  const affected = new Map<string, Project>();
  const checkedLessons = new Set<string>();
  const checkedProjects = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const l of lessons) {
      if (checkedLessons.has(l.id) || (l.employee !== person && !affected.has(l.project))) continue;
      checkedLessons.add(l.id);
      if (!current(c, o, l, [])) continue;
      lost.add(l.id);
      changed = true;
    }
    for (const p of projects) {
      if (p.state === "Canceled" || checkedProjects.has(p.id) ||
          !p.receipts?.some(r => r.memory?.length && (r.actor === person || r.memory.some(ref => lost.has(ref))))) continue;
      checkedProjects.add(p.id);
      if (projectMemory(c, o, p).stale) continue;
      affected.set(p.id, p);
      changed = true;
    }
  }
  return {
    lessons: [...lost],
    projects: [...affected.values()].map(p => ({ id:p.id, revision:p.revision, complete:p.state === "Complete" })),
  };
}
export function lessonEvidence(
  c: Conversations,
  o: Office,
  person: string,
  project: string,
  id: string,
  trail: string[],
) {
  const l = active(c, o, id);
  if (!l || person !== l.employee || l.project === project) return;
  const p = read(c, o, project);
  if (
    !p?.lessonIds?.includes(id) ||
    p.state === "Canceled" ||
    !p.tickets.some((t) => t.employee === person && binding(p, t) === l.binding)
  )
    return;
  if (!current(c, o, l, trail)) return;
  return {
    status: "Current" as const,
    scope: "lesson",
    source: "Reviewed correction · v" + l.version,
    excerpt: l.wording!,
    recorded: new Date(l.at).toISOString(),
    expires: null,
    revision: id,
  };
}
export function library(c: Conversations, o: Office) {
  const copies = recoveries(c, o);
  const scores = scoresFor(c.r.db, o);
  const origins = new Map(
    c.r.db
      .prepare(
        "SELECT r.id,p.version FROM lesson_restored r JOIN project_lessons p ON p.office=r.office AND p.id=r.prior_id WHERE r.office=?",
      )
      .all(o)
      .map((row) => [String(row.id), Number(row.version)]),
  );

  return (
    c.r.db
      .prepare(
        "SELECT * FROM project_lessons WHERE office=? ORDER BY rowid DESC",
      )
      .all(o) as RecordRow[]
  ).map((l) => {
    const valid = !l.ended && current(c, o, l, []);
    const { proof, ...row } = l;
    const paused =
      c.r.holds.state(o).held || c.r.holds.employee(o, l.employee).held;
    return {
      ...row,
      recovery: copies.get(l.id),
      evaluations: scores.get(l.id) ?? [],
      restoredFrom: origins.get(l.id),
      usable: !!valid && !paused,
      paused,
      success: valid ? valid.source.success : undefined,
      followUp: valid ? valid.source.followUp : undefined,
      goal: valid ? valid.source.goal : undefined,
      task: valid ? valid.t.task : undefined,
      criteria: valid ? valid.t.criteria : undefined,
    };
  });
}
function selected(p: Project, rule: { binding: string; id: string }) {
  const task = p.tickets.at(-1);
  return (
    !!task &&
    p.state === "Assigned" &&
    task.employee === p.actor &&
    !!p.lessonIds?.includes(rule.id) &&
    binding(p, task) === rule.binding
  );
}
export function matching(c: Conversations, o: Office, p: Project) {
  const t = p.tickets.at(-1);
  if (
    !t ||
    !p.lessonIds?.length ||
    c.r.holds.state(o).held ||
    c.r.holds.employee(o, p.actor).held
  )
    return [];
  const l = c.r.db
    .prepare(
      "SELECT * FROM project_lessons WHERE office=? AND binding=? AND ended IS NULL",
    )
    .get(o, binding(p, t)) as RecordRow | undefined;
  if (!l || !selected(p, l) || !current(c, o, l, [p.id])) return [];
  return [{ scope: "lesson", reference: l.id, text: l.wording! }];
}
export function withdraw(c: Conversations, o: Office, id: string) {
  const n = c.r.db
    .prepare(
      "UPDATE project_lessons SET ended=?,wording=NULL WHERE office=? AND id=? AND ended IS NULL",
    )
    .run(Date.now(), o, id).changes;
  if (!n) throw Error("Lesson changed. Refresh Memory.");
}

export function candidates(p: Project) {
  if (p.document || p.state !== "Complete") return [];
  return p.tickets.flatMap((t) => {
    if (!t.accepted || !t.output || !t.correction || !t.original) return [];
    const terms = [
      ...new Set(t.correction.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []),
    ];
    const match = (s: string) =>
      terms.filter((w) => s.toLowerCase().includes(w));
    const before = match(t.original),
      after = match(t.output);
    if (after.length <= before.length) return [];
    return [
      {
        ticket: t.id,
        binding: binding(p, t),
        task: t.task,
        criteria: t.criteria,
        employee: t.employee,
        correction: t.correction.slice(0, 800),
        before,
        after,
      },
    ];
  });
}

type Decision = {
  revision: number;
  state: "Deferred" | "Rejected" | "Approved";
  draft: string | null;
};
export function suggestions(c: Conversations, o: Office, p: Project) {
  if (!p.approval || !acceptedDraft(o, p)) return [];
  return candidates(p).map((lesson) => {
    const decision = c.r.db
      .prepare(
        "SELECT revision,state,draft FROM lesson_reviews WHERE office=? AND project=? AND ticket=? AND proof=?",
      )
      .get(o, p.id, lesson.ticket, p.approval!.digest) as Decision | undefined;
    // A prior install may have approved or withdrawn this source before the review table existed.
    const saved =
      !decision &&
      c.r.db
        .prepare(
          "SELECT 1 FROM project_lessons WHERE office=? AND project=? AND ticket=? AND proof=? LIMIT 1",
        )
        .get(o, p.id, lesson.ticket, p.approval!.digest);
    return {
      ...lesson,
      revision: decision?.revision ?? 0,
      state: decision?.state ?? (saved ? "Approved" : "Proposed"),
      draft: decision?.draft ?? "",
    };
  });
}
const reviewInput = z.object({
  retainPrevious: z.boolean().default(false),
  ticket: z.string().uuid(),
  proof: z.string().length(64),
  previous: z.string().nullable(),
  revision: z.number().int().nonnegative().default(0),
  wording: z.string().trim().max(240).default(""),
});
function checked(c: Conversations, o: Office, p: Project, input: unknown) {
  const a = reviewInput.parse(input);
  const lesson = suggestions(c, o, p).find((x) => x.ticket === a.ticket);
  if (
    !lesson ||
    p.approval?.digest !== a.proof ||
    !c.people(o).some((x) => x.id === lesson.employee) ||
    projectMemory(c, o, p).stale
  )
    throw Error("Review the accepted assignment again.");
  const last = c.r.db
    .prepare(
      "SELECT * FROM project_lessons WHERE office=? AND binding=? ORDER BY version DESC LIMIT 1",
    )
    .get(o, lesson.binding) as RecordRow | undefined;
  if (
    (last?.id ?? null) !== a.previous ||
    a.revision !== lesson.revision ||
    lesson.state === "Rejected"
  )
    throw Error("This lesson changed. Refresh the project.");
  return { a, lesson, last };
}
function record(
  c: Conversations,
  o: Office,
  p: Project,
  a: z.infer<typeof reviewInput>,
  state: Decision["state"],
) {
  c.r.db
    .prepare("INSERT OR REPLACE INTO lesson_reviews VALUES(?,?,?,?,?,?,?)")
    .run(
      o,
      p.id,
      a.ticket,
      a.proof,
      a.revision + 1,
      state,
      state === "Deferred" ? a.wording : null,
    );
}
function clean(wording: string) {
  screenNote(wording);
  if (/https?:\/\/|[\w.+-]+@[\w.-]+\.\w+|[\r\n]/i.test(wording))
    throw Error("Use one general rule without links or email addresses.");
}
export function decideLesson(
  c: Conversations,
  o: Office,
  p: Project,
  input: unknown,
) {
  const state = z
    .object({
      state: z.enum(["Deferred", "Rejected"]),
      confirm: z.literal(true),
    })
    .parse(input).state;
  const db = c.r.db;
  db.exec("SAVEPOINT decide_lesson");
  try {
    const { a, lesson } = checked(c, o, p, input);
    if (lesson.state === "Approved")
      throw Error("Withdraw the saved lesson in Memory.");
    if (state === "Deferred") clean(a.wording);
    record(c, o, p, a, state);
    db.exec("RELEASE decide_lesson");
  } catch (error) {
    db.exec("ROLLBACK TO decide_lesson; RELEASE decide_lesson");
    throw error;
  }
}
function retentionDeadline(
  c: Conversations,
  o: Office,
  last: RecordRow,
  now: number,
) {
  const lineage = c.r.db
    .prepare("SELECT expires FROM lesson_restored WHERE office=? AND id=?")
    .get(o, last.id);
  const until = Math.min(now + windowMs, Number(lineage?.expires ?? Infinity));
  if (until <= now || now < last.at)
    throw Error(
      "The recovery window has closed. Replace without retaining the previous version.",
    );
  return until;
}
function assess(
  c: Conversations,
  o: Office,
  p: Project,
  { a, lesson, last }: ReturnType<typeof checked>,
) {
  if (c.r.holds.state(o).held || c.r.holds.employee(o, lesson.employee).held)
    throw Error("Resume the team member before testing a lesson.");
  if (a.wording.length < 6) throw Error("Write a short rule first.");
  clean(a.wording);
  if (a.retainPrevious && (!last || last.ended || !current(c, o, last, [])))
    throw Error("The previous lesson cannot be retained.");
  if (a.retainPrevious && last) retentionDeadline(c, o, last, Date.now());
  const t = p.tickets.find((t) => t.id === a.ticket)!;
  const rule = { id: "trial", binding: lesson.binding };
  const base: Project = {
    ...p,
    state: "Assigned",
    actor: t.employee,
    tickets: [t],
    lessonIds: [rule.id],
  };
  const cases: [string, Partial<Project>, Partial<Task>, boolean][] = [
    ["Matching assignment", {}, {}, true],
    ["No selection", { lessonIds: [] }, {}, false],
    ["Other version", { lessonIds: ["prior"] }, {}, false],
    [
      "Different employee",
      { actor: "other-" + t.employee },
      { employee: "other-" + t.employee },
      false,
    ],
    ["Different goal", { goal: p.goal + " (other)" }, {}, false],
    ["Different task", {}, { task: t.task + " (other)" }, false],
    ["Different criteria", {}, { criteria: t.criteria + " (other)" }, false],
    [
      "Different outcome",
      { success: (p.success ?? "") + " (other)" },
      {},
      false,
    ],
    [
      "Different follow-up",
      { followUp: (p.followUp ?? "") + " (other)" },
      {},
      false,
    ],
    ["Review step", { state: "Review" }, {}, false],
  ];
  const checks = cases.map(([label, project, task, expected]) => {
    const applies = selected(
      { ...base, ...project, tickets: [{ ...t, ...task }] },
      rule,
    );
    if (applies !== expected) throw Error("Scope check failed. Nothing saved.");
    return { label, applies };
  });
  const before = Buffer.byteLength(last?.wording ?? ""),
    after = Buffer.byteLength(a.wording);
  const pin = hashText(
    JSON.stringify([
      "scope-v1",
      o,
      p.id,
      a,
      lesson.binding,
      checks,
      before,
      after,
      c.r.holds.state(o).revision,
      c.r.holds.employee(o, t.employee).revision,
    ]),
  );
  return { checks, before, after, pin };
}
export function trial(c: Conversations, o: Office, p: Project, input: unknown) {
  return assess(c, o, p, checked(c, o, p, input));
}
export function promote(
  c: Conversations,
  o: Office,
  p: Project,
  input: unknown,
) {
  const db = c.r.db;
  db.exec("SAVEPOINT write_lesson");
  try {
    const review = checked(c, o, p, input);
    const { a, lesson, last } = review;
    const proof = z
      .object({ confirm: z.literal(true), pin: z.string().length(64) })
      .parse(input);
    if (proof.pin !== assess(c, o, p, review).pin)
      throw Error("Run scope checks again before saving.");
    if (last && !last.ended) {
      withdraw(c, o, last.id);
      if (projectMemory(c, o, p).stale)
        throw Error(
          "This result used the previous lesson. Edit the lesson on its original project or use an independent result.",
        );
    }
    const newId = "lesson:" + randomUUID();
    db.prepare(
      "INSERT INTO project_lessons VALUES(?,?,?,?,?,?,?,?,?,?,NULL)",
    ).run(
      o,
      newId,
      lesson.binding,
      (last?.version ?? 0) + 1,
      lesson.employee,
      p.id,
      lesson.ticket,
      a.proof,
      a.wording,
      Date.now(),
    );
    if (a.retainPrevious && last?.wording) {
      const now = Date.now();
      const until = retentionDeadline(c, o, last, now);
      db.prepare("INSERT INTO lesson_recovery VALUES(?,?,?,?,?,?,?,?)").run(
        o,
        newId,
        last.id,
        last.wording,
        now,
        until,
        now,
        seal(o, newId, last, now, until),
      );
    }
    recordScores(db, o, proof.pin, newId);
    record(c, o, p, a, "Approved");
    db.exec("RELEASE write_lesson");
  } catch (e) {
    db.exec("ROLLBACK TO write_lesson; RELEASE write_lesson");
    throw e;
  }
}

const windowMs = 7 * 86400000;
function seal(
  o: Office,
  id: string,
  last: RecordRow,
  at: number,
  until: number,
) {
  return hashText(
    JSON.stringify([
      o,
      id,
      last.id,
      last.project,
      last.ticket,
      last.proof,
      last.binding,
      last.version,
      last.wording,
      at,
      until,
    ]),
  );
}
function recoveries(c: Conversations, o: Office) {
  const db = c.r.db,
    now = Date.now();
  const rows = db
    .prepare(
      "SELECT current_id,prior_id,created,expires,seen FROM lesson_recovery WHERE office=?",
    )
    .all(o);
  const copies = new Map<string, { id: string; expires: number }>();
  for (const row of rows) {
    const id = String(row.current_id),
      expires = Number(row.expires);
    if (
      now < Number(row.seen) ||
      now < Number(row.created) ||
      now >= expires ||
      expires > Number(row.created) + windowMs
    ) {
      db.prepare(
        "DELETE FROM lesson_recovery WHERE office=? AND current_id=?",
      ).run(o, id);
      continue;
    }
    if (now - Number(row.seen) >= 60000)
      db.prepare(
        "UPDATE lesson_recovery SET seen=? WHERE office=? AND current_id=? AND seen<?",
      ).run(now, o, id, now);
    copies.set(id, { id: String(row.prior_id), expires });
  }
  return copies;
}
const recoveryRequest = z.object({ id: z.string(), prior: z.string() });
export function forgetRecovery(c: Conversations, o: Office, input: unknown) {
  const a = recoveryRequest.extend({ confirm: z.literal(true) }).parse(input);
  if (
    !c.r.db
      .prepare(
        "DELETE FROM lesson_recovery WHERE office=? AND current_id=? AND prior_id=?",
      )
      .run(o, a.id, a.prior).changes
  )
    throw Error("Recovery copy unavailable. Refresh Memory.");
}
function recoverable(c: Conversations, o: Office, input: unknown) {
  const { id, prior } = recoveryRequest.parse(input);
  const db = c.r.db;
  const last = active(c, o, id);
  const copy = db
    .prepare(
      "SELECT * FROM lesson_recovery WHERE office=? AND current_id=? AND prior_id=?",
    )
    .get(o, id, prior);
  const old = db
    .prepare(
      "SELECT * FROM project_lessons WHERE office=? AND id=? AND ended IS NOT NULL",
    )
    .get(o, prior) as RecordRow | undefined;
  const error =
    "Recovery unavailable. Refresh Memory and check the source and team status.";
  if (
    !copy ||
    !old ||
    !last ||
    !current(c, o, last, []) ||
    last.binding !== old.binding ||
    last.employee !== old.employee ||
    old.version + 1 !== last.version
  )
    throw Error(error);
  const row = { ...old, wording: String(copy.wording) };
  const expires = Number(copy.expires),
    created = Number(copy.created),
    now = Date.now();
  if (
    now >= expires ||
    now < created ||
    now < Number(copy.seen) ||
    expires > created + windowMs ||
    seal(o, id, row, created, expires) !== copy.seal
  )
    throw Error(error);
  const original = current(c, o, row, []);
  if (!original) throw Error(error);
  const p = original.source;
  const suggestion = suggestions(c, o, p).find((x) => x.ticket === old.ticket);
  if (suggestion?.state !== "Approved") throw Error(error);
  const args = {
    previous: id,
    proof: old.proof,
    ticket: old.ticket,
    wording: row.wording,
    revision: suggestion.revision,
  };
  const result = trial(c, o, p, args);
  const impacted = db
    .prepare("SELECT id,body FROM projects WHERE office=? ORDER BY id")
    .all(o)
    .flatMap((x) => {
      const project = JSON.parse(String(x.body)) as Project;
      return project.lessonIds?.includes(id) ||
        project.receipts?.some((r) => r.memory?.includes(id))
        ? [[project.id, project.revision]]
        : [];
    });
  const pin = hashText(
    JSON.stringify([
      "restore-v1",
      result.pin,
      copy.seal,
      last.wording,
      impacted,
    ]),
  );
  return {
    p,
    args,
    result,
    preview: {
      prior: old.id,
      version: old.version,
      wording: row.wording,
      source: p.goal,
      project: p.id,
      checks: result.checks.length,
      affected: impacted.length,
      expires,
      pin,
    },
  };
}
export function previewRecovery(c: Conversations, o: Office, input: unknown) {
  recoveries(c, o);
  return recoverable(c, o, input).preview;
}
export function restoreLesson(c: Conversations, o: Office, input: unknown) {
  const a = recoveryRequest
    .extend({ confirm: z.literal(true), pin: z.string().length(64) })
    .parse(input);
  recoveries(c, o);
  const db = c.r.db;
  db.exec("SAVEPOINT restore_lesson");
  try {
    const { p, args, result, preview } = recoverable(c, o, input);
    if (a.pin !== preview.pin)
      throw Error("The recovery preview changed. Review it again.");
    promote(c, o, p, { ...args, pin: result.pin, confirm: true });
    const row = db
      .prepare(
        "SELECT id FROM project_lessons WHERE office=? AND binding=(SELECT binding FROM project_lessons WHERE office=? AND id=?) AND ended IS NULL",
      )
      .get(o, o, a.id);
    if (!row || Date.now() >= preview.expires) throw Error("Recovery expired.");
    db.prepare("INSERT INTO lesson_restored VALUES(?,?,?,?)").run(
      o,
      row.id,
      a.prior,
      preview.expires,
    );
    db.exec("RELEASE restore_lesson");
  } catch (error) {
    db.exec("ROLLBACK TO restore_lesson; RELEASE restore_lesson");
    throw error;
  }
}

export function offlineComparison(c: Conversations, o: Office, input: unknown) {
  const a = z
    .object({
      id: z.string().uuid(),
      pin: z.string().length(64),
      comparison: z.unknown(),
    })
    .parse(input);
  const p = read(c, o, a.id);
  if (!p) throw Error("Project unavailable.");
  const review = checked(c, o, p, input);
  if (assess(c, o, p, review).pin !== a.pin)
    throw Error("Check scope again before comparing.");
  const { last, lesson } = review;
  if (last && !last.ended && !current(c, o, last, []))
    throw Error("Earlier source unavailable.");
  if (last?.wording === review.a.wording)
    throw Error("Change the rule before comparing.");
  const t = p.tickets.find((x) => x.id === lesson.ticket)!;
  return scoreAnswers(
    c.r.db,
    o,
    a.pin,
    [
      p.goal,
      t.task,
      t.criteria,
      t.original ?? "",
      t.output ?? "",
      t.correction ?? "",
      p.success ?? "",
      p.followUp ?? "",
      last?.wording ?? "",
      review.a.wording,
    ],
    a.comparison,
  );
}
