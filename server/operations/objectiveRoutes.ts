import { classifyBrief, type ObjectiveKind } from "../../src/operations/objectiveKinds.ts";
import { changedConnection } from "../extensions/connectionScope.ts";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Office } from "../../src/contracts.ts";
import type { Job, Runner } from "../runtime/runner.ts";
import type { Plan } from "./objectives.ts";
import { catalog, type Choices } from "../runtime/runSettings.ts";
const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
export function installRoutes(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS objective_choices(office TEXT,person TEXT,model TEXT,effort TEXT,PRIMARY KEY(office,person));
 CREATE TABLE IF NOT EXISTS extended_choices(office TEXT,person TEXT,category TEXT CHECK(category IN ('long','referenced')),model TEXT,effort TEXT,PRIMARY KEY(office,person,category));
 CREATE TABLE IF NOT EXISTS objective_trials(office TEXT,event TEXT,person TEXT,model TEXT,effort TEXT,stamp INTEGER,tokens INTEGER,seal TEXT,accepted INTEGER,PRIMARY KEY(office,event));
 CREATE TABLE IF NOT EXISTS trial_scope(office TEXT,event TEXT,seal TEXT,connection TEXT NOT NULL,PRIMARY KEY(office,event));
 CREATE INDEX IF NOT EXISTS trial_lookup ON objective_trials(office,person,model,effort,stamp DESC);`);
  // Only short objectives could qualify before category-specific routing.
  const migrated = () =>
    db
      .prepare("PRAGMA table_info(objective_trials)")
      .all()
      .some((row) => row.name === "category");
  if (!migrated()) {
    try {
      db.exec(
        "ALTER TABLE objective_trials ADD COLUMN category TEXT NOT NULL DEFAULT 'short'",
      );
    } catch (error) {
      if (!migrated()) throw error;
    }
  }
  db.exec(
    "CREATE INDEX IF NOT EXISTS trial_kind ON objective_trials(office,person,category,model,effort,stamp DESC)",
  );
}
const seal = (j: Job) =>
  hash([
    j.office,
    j.event,
    j.id,
    j.employee,
    j.goal,
    ...(j.objectiveKind ? [j.objectiveKind] : []),
    j.sources,
    j.checkpoint,
    j.settings,
    ...(j.assignedDefaults ? [j.assignedDefaults] : []),
    ...(j.connectionScope ? [j.connectionScope] : []),
    j.attempts,
    j.answer,
    j.lease,
  ]);
export function recordTrial(db: DatabaseSync, j: Job) {
  const a = j.attempts[0];
  const kind = classifyBrief(j.goal ?? "", j.sources ?? []);
  if (
    !j.event.startsWith("task-") ||
    !j.connectionScope ||
    !j.goal ||
    !j.sources ||
    !kind ||
    (j.objectiveKind !== undefined && j.objectiveKind !== kind) ||
    j.state !== "Awaiting review" ||
    !j.answer ||
    j.attempts.length !== 1 ||
    a.engine !== "codex" ||
    a.status !== "ok" ||
    a.path !== "codex-cli" ||
    a.delivery !== "codex-cli" ||
    !a.deliveredAt ||
    !a.usage ||
    !Number.isSafeInteger(a.tokens) ||
    !a.tokens ||
    a.tokens < 0 ||
    !j.settings?.model ||
    j.settings.model === "default" ||
    !j.settings.effort
  )
    return;
  const inserted = db
    .prepare(
      "INSERT OR IGNORE INTO objective_trials(office,event,person,model,effort,stamp,tokens,seal,accepted,category) VALUES(?,?,?,?,?,?,?,?,NULL,?)",
    )
    .run(
      j.office,
      j.event,
      j.employee,
      j.settings.model,
      j.settings.effort,
      a.deliveredAt,
      a.tokens,
      seal(j),
      kind,
    );
  if (inserted.changes)
    db.prepare("INSERT INTO trial_scope VALUES(?,?,?,?)").run(
      j.office,
      j.event,
      seal(j),
      j.connectionScope,
    );
}
export function verdict(db: DatabaseSync, j: Job, accept: boolean) {
  db.prepare(
    "UPDATE objective_trials SET accepted=? WHERE office=? AND event=? AND seal=? AND accepted IS NULL",
  ).run(Number(accept), j.office, j.event, seal(j));
}
export function comparison(
  db: DatabaseSync,
  o: string,
  id: string,
  primary: Choices,
  scope: string,
  category: ObjectiveKind = "short",
) {
  const alt = db
    .prepare(
      category === "short"
        ? "SELECT model,effort FROM objective_choices WHERE office=? AND person=?"
        : "SELECT model,effort FROM extended_choices WHERE office=? AND person=? AND category=?",
    )
    .get(o, id, ...(category === "short" ? [] : [category])) as
    Choices | undefined;
  const stats = (pair: Choices) => {
    const rows = db
      .prepare(
        "SELECT tokens,accepted FROM objective_trials JOIN trial_scope USING(office,event,seal) WHERE connection=? AND category=? AND office=? AND person=? AND model=? AND effort=? AND stamp BETWEEN ? AND ? AND accepted IS NOT NULL ORDER BY stamp DESC,event LIMIT 30",
      )
      .all(
        scope,
        category,
        o,
        id,
        pair.model!,
        pair.effort!,
        Date.now() - 30 * 86400000,
        Date.now(),
      );
    const n = rows.length;
    return {
      reviews: n,
      accepted: rows.reduce((sum, x) => sum + Number(x.accepted), 0),
      mean: n
        ? Math.round(rows.reduce((sum, x) => sum + Number(x.tokens), 0) / n)
        : 0,
    };
  };
  const base = stats(primary);
  const other = alt && stats(alt);
  const enough = !!other && base.reviews >= 5 && other.reviews >= 5;
  const recommend = !!(
    enough &&
    other &&
    other.accepted > 0 &&
    other.accepted * base.reviews >= base.accepted * other.reviews &&
    other.mean < base.mean
  );
  return { category, alt, base, other, enough, recommend };
}
export type Selection = "primary" | "alternative" | "auto";
export function objectivePreview(
  r: Runner,
  o: Office,
  p: Plan,
  selection: Selection = "auto",
) {
  if (!["primary", "alternative", "auto"].includes(selection))
    throw Error("Review the model choice.");
  const id = p.employee;
  const policy = r.settings.policy(o, id);
  const primary = r.settings.get(o, id);
  const scope = r.scope();
  const category = classifyBrief(p.goal, p.sources);
  if (!category) throw Error("Check the length of this objective.");
  const history = comparison(r.db, o, id, primary, scope, category);
  const alt = history.alt;
  const row = r.db
    .prepare("SELECT body FROM work WHERE office=? AND event=?")
    .get(o, p.event);
  const old: Job | undefined = row && JSON.parse(String(row.body));
  const available = (s: Choices) =>
    catalog().some((m) => m.model === s.model && m.efforts.includes(s.effort!));
  let settings = primary;
  let reason = "Using the employee’s saved settings.";
  let alternate = false;
  let blocked = "";
  const selectable = !!(
    !old &&
    !policy.locked &&
    alt &&
    alt.model !== "default" &&
    primary.model !== "default" &&
    available(primary) &&
    available(alt)
  );
  if (selection !== "auto" && !selectable)
    blocked = "The choice changed. Preview the brief again.";
  if (old) {
    settings = { ...primary, ...old.settings };
    alternate = !!old.alternate;
    reason =
      "This brief already has a receipt. Its original settings are retained.";
    if (r.resumable(old)) {
      blocked = r.settings.conflict(
        o,
        id,
        settings,
        old.chain,
        old.routeRevision ?? 0,
      );
      if (
        alternate &&
        (old.routeRevision !== policy.revision ||
          !alt ||
          alt.model !== settings.model ||
          alt.effort !== settings.effort ||
          policy.locked)
      )
        blocked =
          "The original alternative is no longer approved. Review settings in Team.";
    }
  } else if (policy.locked) reason = "Model and effort are locked in Team.";
  else if (selectable && selection !== "auto") {
    alternate = selection === "alternative";
    if (alternate) settings = { ...primary, ...alt };
    reason = alternate
      ? "You chose the alternative for this brief only. This uses one normal assignment."
      : "You kept the primary for this brief.";
  } else if (alt) {
    if (!available(primary) || primary.model === "default")
      blocked = "Primary unavailable. Review the saved choice in Team.";
    else if (!available(alt))
      reason = "The alternative is unavailable. Using the saved choice.";
    else if (!history.enough)
      reason = "Keep the primary until each option has five reviewed drafts.";
    else if (!history.recommend)
      reason = "The alternative has not matched acceptance with fewer tokens.";
    else {
      settings = { ...primary, ...alt };
      alternate = true;
      reason =
        "Your approved alternative matched or beat acceptance with fewer tokens per reviewed draft.";
    }
  } else if (category === "referenced")
    reason =
      (p.sources.some((s) => s.startsWith("Reviewed lesson "))
        ? "Approved lessons added references. "
        : "") +
      "This brief uses references. No alternative is approved for that category.";
  else if (category === "long")
    reason =
      "This brief exceeds 400 characters. No alternative is approved for longer objectives.";
  if (!available(settings))
    blocked = "This model or effort is unavailable. Review settings in Team.";
  if (old && r.resumable(old) && !r.workers.matchesCheckpoint(old))
    blocked = "The saved checkpoint changed. Review the original receipt.";
  if (old && r.staleConnection(old, scope)) blocked = changedConnection;
  const route = {
    connection: r.connection,
    resume: old && r.resumable(old) ? {
      state: old.state, attempts: old.attempts.length, saved: old.assignedDefaults, current: primary
    } : undefined,
    canReplace: !!old && r.canReplace(old, scope),
    selection,
    selectable,
    settings,
    alternate,
    reason,
    blocked,
    history,
    revision: policy.revision,
  };
  return {
    ...p,
    route,
    checkpoint: p.digest,
    digest: hash([
      p.digest,
      p.event,
      p.replaces,
      // A fresh approval is required after each interrupted attempt, even
      // if its prompt and route are otherwise identical.
      old && r.resumable(old)
        ? [old.id,old.lease,old.state,old.attempts,old.assignedDefaults,primary]
        : null,
      category,
      scope,
      selection,
      settings,
      alternate,
      policy.revision,
      alt,
      alt ? history : null,
    ]),
  };
}
