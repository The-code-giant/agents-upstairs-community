import { installRoutes } from "../operations/objectiveRoutes.ts";
import { discover, hostPath } from "../extensions/discover.ts";
import { agyCatalog } from "./agyCli.ts";
import { configured, hashLocal, isLocalModel } from "./lmStudio.ts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
const effort = z.enum([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
]);
const model = z.string().regex(/^[a-z0-9][a-z0-9.-]{0,79}$/);
export const preferences = z
  .object({
    model: model.optional(),
    effort: effort.optional(),
    priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
  })
  .strict();
export type Choices = z.infer<typeof preferences>;
export const fallback = {
  model: "default",
  effort: "low",
  priority: "normal",
} as const;
export const rank = { low: 0, normal: 1, high: 2, urgent: 3 };
type ModelContext = { office: string; employee?: string };
function localOption(context?: ModelContext) {
  if (!context?.office) return;
  const pin = configured(context.office);
  if (
    !pin ||
    (context.employee !== undefined && context.employee !== pin.employee)
  )
    return;
  return draftOption(context.office, pin);
}
export function draftOption(office: string, pin: NonNullable<ReturnType<typeof configured>>) {
  const engine = "digest" in pin ? "ollama" : "lmstudio";
  // Tags and instance IDs need not be valid slugs. Bind the readable alias
  // to the full pin so a rename, reassignment or digest change invalidates it.
  const name = pin.model
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .slice(0, 54);
  const suffix = hashLocal([office, pin]).slice(0, 16);
  return { model: engine + "-" + name + "-" + suffix, efforts: ["low"] };
}
export function catalog(context?: ModelContext) {
  const options: { model: string; efforts: string[] }[] = [
    { model: "default", efforts: ["low", "medium", "high"] },
  ];
  try {
    const data = JSON.parse(
      readFileSync(
        join(
          process.env.CODEX_HOME || join(homedir(), ".codex"),
          "models_cache.json",
        ),
        "utf8",
      ),
    );
    for (const entry of data.models) {
      if (
        entry.visibility !== "list" ||
        !model.safeParse(entry.slug).success ||
        isLocalModel(entry.slug) ||
        !Array.isArray(entry.supported_reasoning_levels)
      )
        continue;
      const efforts = entry.supported_reasoning_levels
        .map((x: { effort: string }) => x.effort)
        .filter((x: string) => effort.safeParse(x).success);
      if (efforts.length) options.push({ model: entry.slug, efforts });
    }
  } catch {}
  try {
    const hasAgy = discover(hostPath(process.env.PATH ?? "")).some(
      (entry) => entry.name === "Antigravity" && entry.installed,
    );
    if (hasAgy) {
      for (const entry of agyCatalog()) {
        if (
          model.safeParse(entry.model).success &&
          !options.some((o) => o.model === entry.model)
        ) {
          options.push(entry);
        }
      }
    }
  } catch {}
  const local = localOption(context);
  if (local) options.push(local);
  return options;
}
export function validate(input: unknown, context?: ModelContext) {
  const settings = preferences.parse(input);
  if (isLocalModel(settings.model)) {
    const local = context?.employee && localOption(context);
    if (
      !local ||
      local.model !== settings.model ||
      !local.efforts.includes(settings.effort || "low")
    )
      throw Error(
        "Local models require a confirmed draft from the pinned researcher at low effort.",
      );
    return settings;
  }
  const options = catalog().find(
    (c) => c.model === (settings.model || "default"),
  );
  if (!options?.efforts.includes(settings.effort || "low"))
    throw Error("Choose an available Codex model and reasoning level.");
  return settings;
}
export class ModelConflict extends Error {}
export class RunSettings {
  // A configured pin alone cannot authorize an assignment in a disabled session.
  localDraft?: (office: string, employee: string) => string | undefined;
  canUseDraft(office: string, employee: string, settings: Choices) {
    return !!settings.model && (settings.effort ?? "low") === "low" &&
      this.localDraft?.(office, employee) === settings.model;
  }
  constructor(
    private db: DatabaseSync,
    private readonly scope: () => string = () => "",
  ) {
    installRoutes(db);
    db.exec(
      "CREATE TABLE IF NOT EXISTS model_policies(revision INTEGER PRIMARY KEY AUTOINCREMENT,office TEXT NOT NULL,person TEXT NOT NULL,model TEXT,effort TEXT,changed INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS model_policy_lookup ON model_policies(office,person,revision)",
    );
    db.exec(
      "CREATE TABLE IF NOT EXISTS run_defaults(office TEXT,person TEXT,body TEXT,PRIMARY KEY(office,person))",
    );
  }
  get(o: string, id: string, over: Choices = {}): Required<Choices> {
    const row = this.db
      .prepare("SELECT body FROM run_defaults WHERE office=? AND person=?")
      .get(o, id);
    const saved: Choices = row
      ? preferences.parse(JSON.parse(String(row.body)))
      : {};
    const settings = { ...fallback, ...saved, ...over };
    // An omitted model must never erase a local pin on the way to a cloud CLI.
    if (over.model === undefined && saved.model && isLocalModel(saved.model))
      settings.model = saved.model;
    return settings;
  }
  evidence(o: string, defaults: Record<string, Required<Choices>>) {
    const result: Record<string, { cli?: number; simulation?: number }> =
      Object.create(null);
    const rows = this.db
      .prepare(
        `SELECT json_extract(body,'$.employee') person,
    json_extract(body,'$.settings.model') model,json_extract(body,'$.settings.effort') effort,
    json_extract(body,'$.attempts[#-1].delivery') delivery, max(json_extract(body,'$.attempts[#-1].deliveredAt')) stamp
    FROM work WHERE office=? AND json_extract(body,'$.connectionScope')=? AND json_extract(body,'$.attempts[#-1].delivery') IS NOT NULL
    AND json_type(body,'$.attempts[#-1].deliveredAt') = 'integer'
    AND json_extract(body,'$.attempts[#-1].deliveredAt') BETWEEN 1 AND 8640000000000000
    GROUP BY person,model,effort,delivery`,
      )
      .iterate(o, this.scope());
    for (const row of rows) {
      const id = String(row.person);
      if (
        !Object.hasOwn(defaults, id) ||
        defaults[id].model !== row.model ||
        defaults[id].effort !== row.effort
      )
        continue;
      const entry = (result[id] ??= {});
      if (row.delivery === "codex-cli") entry.cli = Number(row.stamp);
      if (row.delivery === "simulation") entry.simulation = Number(row.stamp);
    }
    return result;
  }
  policy(o: string, id: string) {
    const row = this.db
      .prepare(
        "SELECT revision,model,effort FROM model_policies WHERE office=? AND person=? ORDER BY revision DESC LIMIT 1",
      )
      .get(o, id);
    return {
      revision: Number(row?.revision ?? 0),
      locked: row?.model != null,
      model: String(row?.model ?? ""),
      effort: String(row?.effort ?? ""),
    };
  }
  saveProfile(
    o: string,
    id: string,
    input: unknown,
    lock: unknown,
    revision: unknown,
    alternate?: unknown,
    extended?: unknown,
  ) {
    const alt = alternate == null ? null : validate(alternate);
    const parsedExtra = z
      .object({
        long: preferences.nullish(),
        referenced: preferences.nullish(),
      })
      .strict()
      .parse(extended ?? {});
    const extra = {
      long: parsedExtra.long ? validate(parsedExtra.long) : null,
      referenced: parsedExtra.referenced
        ? validate(parsedExtra.referenced)
        : null,
    };
    const pairs = [alt, extra.long, extra.referenced];
    const locked = z.boolean().parse(lock ?? false);
    const expected = z
      .number()
      .int()
      .nonnegative()
      .parse(revision ?? 0);
    const settings = this.validateDefault(o, id, input);
    if (isLocalModel(settings.model) && (locked || pairs.some(Boolean)))
      throw Error("Local drafts cannot use model locks or objective alternatives.");
    if (
      locked &&
      (!settings.model || settings.model === "default" || !settings.effort)
    )
      throw Error("Choose a named model and reasoning effort before locking.");
    for (const alt of pairs) {
      if (!alt) continue;
      if (
        locked ||
        !settings.model ||
        settings.model === "default" ||
        !settings.effort ||
        !alt.model ||
        alt.model === "default" ||
        !alt.effort ||
        alt.priority ||
        (alt.model === settings.model && alt.effort === settings.effort)
      )
        throw Error(
          "Choose two different named model and effort pairs, or turn off the alternative.",
        );
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const prior = this.policy(o, id);
      if (
        prior.revision !== expected ||
        (prior.locked && typeof lock !== "boolean")
      )
        throw Error("Agent settings changed. Reload Team before saving.");
      this.db
        .prepare("DELETE FROM objective_choices WHERE office=? AND person=?")
        .run(o, id);
      if (alt)
        this.db
          .prepare("INSERT INTO objective_choices VALUES(?,?,?,?)")
          .run(o, id, alt.model!, alt.effort!);
      this.db
        .prepare("DELETE FROM extended_choices WHERE office=? AND person=?")
        .run(o, id);
      for (const [kind, pair] of Object.entries(extra)) {
        if (pair)
          this.db
            .prepare("INSERT INTO extended_choices VALUES(?,?,?,?,?)")
            .run(o, id, kind, pair.model!, pair.effort!);
      }
      this.write(o, id, settings);
      this.db
        .prepare(
          "INSERT INTO model_policies(office,person,model,effort,changed) VALUES(?,?,?,?,?)",
        )
        .run(
          o,
          id,
          locked ? settings.model! : null,
          locked ? settings.effort! : null,
          Date.now(),
        );
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  conflict(
    o: string,
    id: string,
    choice: Choices,
    chain: string[] = ["codex"],
    since?: number,
  ) {
    const policy = this.policy(o, id);
    const different = chain.length !== 1 || chain[0] !== "codex";
    if (
      policy.locked &&
      (different ||
        policy.model !== choice.model ||
        policy.effort !== choice.effort)
    )
      return (
        "Team locks this employee to " +
        policy.model +
        " with " +
        policy.effort +
        " effort. Choose Employee default or change the lock in Team."
      );
    if (
      since !== undefined &&
      since < policy.revision &&
      this.db
        .prepare(
          "SELECT 1 FROM model_policies WHERE office=? AND person=? AND revision>? AND model IS NOT NULL AND (?=1 OR model<>? OR effort<>?) LIMIT 1",
        )
        .get(
          o,
          id,
          since,
          Number(different),
          choice.model ?? "",
          choice.effort ?? "",
        )
    )
      return "The employee’s model lock changed. Review the brief and start a new run.";
    return "";
  }
  requireMatch(
    o: string,
    id: string,
    choice: Choices,
    chain?: string[],
    since?: number,
  ) {
    const reason = this.conflict(o, id, choice, chain, since);
    if (reason) throw new ModelConflict(reason);
  }
  set(o: string, id: string, input: unknown) {
    const settings = this.validateDefault(o, id, input);
    this.requireMatch(o, id, { ...fallback, ...settings });
    this.write(o, id, settings);
  }
  private validateDefault(o: string, id: string, input: unknown) {
    const settings = validate(input, { office: o, employee: id });
    if (isLocalModel(settings.model) && !this.canUseDraft(o, id, settings))
      throw Error("Local drafts require an active researcher.");
    return settings;
  }
  private write(o: string, id: string, settings: Choices) {
    this.db
      .prepare("INSERT OR REPLACE INTO run_defaults VALUES(?,?,?)")
      .run(o, id, JSON.stringify(settings));
  }
}
