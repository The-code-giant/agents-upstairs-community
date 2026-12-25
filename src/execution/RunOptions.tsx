import {
  kinds,
  kindHints,
  kindNames,
  type ObjectiveKind,
} from "../operations/objectiveKinds";
import { useState } from "react";
import type { OfficeService } from "../../server/operations/officeService";
import type { Choices } from "../../server/runtime/runSettings";
type View = ReturnType<OfficeService["view"]>;
function modelLabel(slug: string): string {
  if (slug === "default") return "Codex default";
  if (slug.startsWith("agy-agent-")) {
    return "AGY Agent · " + slug.slice("agy-agent-".length) + " (Helium)";
  }
  const agyNames: Record<string, string> = {
    "agy-gemini-helium": "AGY · Gemini Helium",
    "agy-gemini-4-neon": "AGY · Gemini 4 Neon",
    "agy-gemini-4-carbon": "AGY · Gemini 4 Carbon",
    "agy-gemini-4-hydrogen": "AGY · Gemini 4 Hydrogen",
    "agy-claude-sonnet-5-5": "AGY · Claude Sonnet 5.5",
    "agy-claude-opus-5-5": "AGY · Claude Opus 5.5",
  };
  return agyNames[slug] ?? slug;
}

export function choices(form: HTMLFormElement, prefix = ""): Choices {
  const fields = new FormData(form);
  const model = fields.get(prefix + "model"),
    effort = fields.get(prefix + "effort"),
    priority = fields.get(prefix + "priority");
  return {
    ...(model ? { model, effort } : {}),
    ...(priority ? { priority } : {}),
  } as Choices;
}
export function RunOptions({
  data,
  value = {},
  profile = false,
  prefix = "",
  lock,
  history,
  update,
}: {
  data: Pick<View, "models">;
  value?: Choices;
  profile?: boolean;
  prefix?: string;
  lock?: boolean;
  history?: View["comparisons"][string];
  update?: (settings: Choices) => void;
}) {
  const [localModel, pick] = useState(
    value.model || (profile ? "default" : ""),
  );
  const byKind = (kind: ObjectiveKind) =>
    kind === "short" ? history : history?.[kind];
  const [routes, setRoutes] = useState(() =>
    Object.fromEntries(
      kinds.map((kind) => {
        const pair = byKind(kind)?.alt;
        return [kind, pair ? pair.model + "|" + pair.effort : ""];
      }),
    ),
  );
  const alternative = Object.values(routes).some(Boolean);
  const [locked, setLocked] = useState(lock ?? false);
  const model = update ? value.model || "default" : localModel;
  const options = data.models.find((m) => m.model === model);
  return (
    <div className="runOptions">
      <label>
        Model
        <select
          aria-label={prefix ? prefix + " model" : "Model"}
          name={prefix + "model"}
          value={model}
          onChange={(e) => {
            const next = e.target.value;
            if (!update) return pick(next);
            const levels = data.models.find((m) => m.model === next)!.efforts;
            const effort = levels.includes(value.effort || "low")
              ? value.effort || "low"
              : levels[0];
            update({
              ...value,
              model: next,
              effort: effort as Choices["effort"],
            });
          }}
        >
          {!profile && (
            <option value="">
              {prefix ? "Project default" : "Employee default"}
            </option>
          )}
          {model && !options && (
            <option value={model}>{model} · unavailable</option>
          )}
          {data.models.map((m) => (
            <option
              key={m.model}
              value={m.model}
              disabled={(locked || !!alternative) && m.model === "default"}
            >
              {modelLabel(m.model)}
            </option>
          ))}
        </select>
      </label>
      {options && (
        <label>
          Reasoning effort
          <select
            key={model}
            aria-label={prefix ? prefix + " effort" : "Reasoning effort"}
            name={prefix + "effort"}
            {...(update
              ? {
                  value: value.effort || "low",
                  onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                    update({
                      ...value,
                      effort: e.target.value as Choices["effort"],
                    }),
                }
              : { defaultValue: model === value.model ? value.effort : "low" })}
          >
            {model === value.model &&
              value.effort &&
              !options.efforts.includes(value.effort) && (
                <option value={value.effort}>
                  {value.effort} · unavailable
                </option>
              )}
            {options.efforts.map((x) => (
              <option key={x} value={x}>
                {x === "xhigh" ? "Extra high" : x[0].toUpperCase() + x.slice(1)}
              </option>
            ))}
          </select>
        </label>
      )}

      <label>
        Queue priority
        <select
          aria-label={prefix ? prefix + " priority" : "Queue priority"}
          name={prefix + "priority"}
          {...(update
            ? {
                value: value.priority || "normal",
                onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                  update({
                    ...value,
                    priority: e.target.value as Choices["priority"],
                  }),
              }
            : { defaultValue: value.priority || (profile ? "normal" : "") })}
        >
          {!profile && (
            <option value="">
              {prefix ? "Project default" : "Employee default"}
            </option>
          )}
          <option value="low">Low</option>
          <option value="normal">Normal</option>
          <option value="high">High</option>
          <option value="urgent">Urgent</option>
        </select>
      </label>
      {lock !== undefined && (
        <div className="modelGuard">
          <label>
            <input
              type="checkbox"
              name="locked"
              checked={locked}
              onChange={(e) => setLocked(e.target.checked)}
              disabled={model === "default" || !!alternative}
            />
            Lock model and effort
          </label>
          <small>
            {model === "default"
              ? "Choose a named model to lock it. Codex default can change."
              : alternative
                ? "Turn off all alternatives below to lock this employee."
                : "Unlock to use Codex default. Conflicting assignments will pause. Incompatible replies already in progress will be discarded. Priority stays adjustable."}
          </small>
        </div>
      )}
      {history && !locked && model !== "default" && (
        <fieldset className="modelGuard routeChoice">
          <legend>Optional alternatives</legend>
          <small>
            Each kind of brief has its own review history. You approve the final
            choice in Runner or when Work suggests a first draft model.
          </small>
          {kinds.map((kind) => {
            const pair = byKind(kind)?.alt;
            return (
              <label key={kind}>
                <span>{kindNames[kind]}</span>
                <small>{kindHints[kind]}</small>
                <select
                  aria-label={
                    "Alternative for " + kindNames[kind].toLowerCase()
                  }
                  name={kind === "short" ? "alternative" : kind}
                  value={routes[kind]}
                  onChange={(e) =>
                    setRoutes({ ...routes, [kind]: e.target.value })
                  }
                >
                  <option value="">Off · Always use primary</option>
                  {pair &&
                    !data.models.some(
                      (m) =>
                        m.model === pair.model &&
                        m.efforts.includes(pair.effort!),
                    ) && (
                      <option value={pair.model + "|" + pair.effort}>
                        {pair.model} · {pair.effort} unavailable
                      </option>
                    )}
                  {data.models
                    .filter((m) => m.model !== "default")
                    .flatMap((m) =>
                      m.efforts.map((e) => (
                        <option
                          key={m.model + "|" + e}
                          value={m.model + "|" + e}
                        >
                          {m.model} · {e}
                        </option>
                      )),
                    )}
                </select>
              </label>
            );
          })}
        </fieldset>
      )}
      {!prefix && (
        <small>
          Higher effort can take longer and use more tokens. Priority orders
          waiting projects.
        </small>
      )}
    </div>
  );
}
type Comparison = ReturnType<
  typeof import("../../server/operations/objectiveRoutes").comparison
>;
export function RouteHistory({ history }: { history: Comparison }) {
  if (!history.alt || !history.other) return null;
  function score(label: string, s: Comparison["base"]) {
    return (
      <span>
        {label} ·{" "}
        {s.reviews
          ? s.accepted +
            "/" +
            s.reviews +
            " accepted · " +
            s.mean.toLocaleString() +
            " tokens on average"
          : "No qualifying reviews"}
      </span>
    );
  }
  return (
    <div className="profileEvidence routeStats">
      <strong>{kindNames[history.category]} · Last 30 days</strong>
      <span>
        {!history.enough
          ? "Gather five reviews per option before comparing."
          : history.recommend
            ? "Alternative recommended for eligible briefs."
            : "Primary recommended for eligible briefs."}
      </span>
      {score("Saved primary", history.base)}
      {score(history.alt.model + " · " + history.alt.effort, history.other)}
      <small>
        Up to 30 owner reviews per option. Only single-run Codex drafts with
        reported usage on this connection count. Different briefs can affect
        results.
      </small>
    </div>
  );
}
export function Defaults({
  data,
  person,
  save,
  busy,
}: {
  data: View;
  person: View["people"][number];
  save: (a: object) => Promise<View | undefined>;
  busy: boolean;
}) {
  const value = data.defaults[person.id];
  const evidence = data.profileEvidence[person.id];
  const policy = data.modelPolicies[person.id];
  const compatible = data.models.some(
    (m) => m.model === value.model && m.efforts.includes(value.effort),
  );
  const [saved, set] = useState(false);
  return (
    <details className="runPick">
      <summary>
        Agent settings ·{" "}
        {value.model === "default" ? "Codex default" : value.model} ·{" "}
        {value.effort} effort · {value.priority} priority
        {policy.locked && " · Locked"}
      </summary>
      <div className="profileEvidence">
        <strong>Codex · subscription only</strong>
        <span>Connection label · {data.connectionLabel}</span>
        {compatible ? (
          <span>Saved model and effort match local options.</span>
        ) : (
          <span role="alert">
            Saved settings are unavailable. Choose a supported model and effort
            before running.
          </span>
        )}
        <span>
          {evidence?.cli
            ? "Last CLI delivery with these settings · " +
              new Date(evidence.cli).toLocaleString()
            : "No confirmed CLI delivery with these settings yet."}
        </span>
        {evidence?.simulation && (
          <span>
            Simulated delivery ·{" "}
            {new Date(evidence.simulation).toLocaleString()}
          </span>
        )}
        <small>
          History matches this connection, CLI setup, requested model and
          effort. It cannot confirm the underlying model or current account
          access. Saved jobs keep their settings.
        </small>
      </div>
      <RouteHistory history={data.comparisons[person.id]} />
      <RouteHistory history={data.comparisons[person.id].long} />
      <RouteHistory history={data.comparisons[person.id].referenced} />
      <form
        key={JSON.stringify([person.id, policy.revision, value])}
        onChange={() => set(false)}
        onSubmit={async (e) => {
          e.preventDefault();
          const locked = new FormData(e.currentTarget).has("locked");
          const settings = choices(e.currentTarget);
          const [model, effort] = String(
            new FormData(e.currentTarget).get("alternative") || "",
          ).split("|");
          const alternate = model ? { model, effort } : null;
          const fields = new FormData(e.currentTarget);
          const pair = (key: string) => {
            const [model, effort] = String(fields.get(key) || "").split("|");
            return model ? { model, effort } : null;
          };
          const extended = fields.has("long")
            ? { long: pair("long"), referenced: pair("referenced") }
            : undefined;
          if (
            policy.locked &&
            (!locked ||
              settings.model !== value.model ||
              settings.effort !== value.effort) &&
            !window.confirm(
              locked
                ? "Change the locked model or effort for " +
                    person.name +
                    "? Incompatible replies will be discarded."
                : "Unlock " +
                    person.name +
                    "? Project settings can then override this employee’s model and effort.",
            )
          )
            return;
          set(
            !!(await save({
              kind: "defaults",
              person: person.id,
              settings,
              locked,
              settingsRevision: policy.revision,
              alternate,
              extended,
            })),
          );
        }}
      >
        <RunOptions
          data={data}
          profile
          value={value}
          lock={policy.locked}
          history={
            person.role === "Researcher"
              ? data.comparisons[person.id]
              : undefined
          }
        />
        <button className="btn" disabled={busy}>
          Save defaults for {person.name}
        </button>
        {saved && <small role="status">Saved for future runs.</small>}
      </form>
    </details>
  );
}

export function HireSettings({
  models,
  value = {},
  update,
}: {
  models: View["models"];
  value?: Choices;
  update: (value: Choices) => void;
}) {
  return (
    <details className="hireSettings">
      <summary>
        Agent settings ·{" "}
        {value.model && value.model !== "default"
          ? value.model
          : "Codex default"}{" "}
        · {value.effort || "low"} effort · {value.priority || "normal"} priority
      </summary>
      <RunOptions data={{ models }} profile value={value} update={update} />
      <small>Saved with this employee. Change later in Team.</small>
    </details>
  );
}
