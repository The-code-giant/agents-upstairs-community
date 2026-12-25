import { useState } from "react";
import { BookOpen, FlaskConical, PenLine, ShieldCheck } from "lucide-react";
import type {
  Proposal,
  SkillWorkshop,
  SkillFields,
} from "../../server/extensions/skillWorkshop";

import "./workshop.css";
type View = ReturnType<SkillWorkshop["list"]>;
const blank: SkillFields = {
  title: "",
  purpose: "",
  steps: "",
  sample: "",
  required: "",
  forbidden: "",
};
const example: SkillFields = {
  title: "Quote review",
  purpose: "Review a price quote before it goes to a client.",
  steps:
    "Check whether the quote includes a deadline. When it is missing, begin with “Date needed” and ask for a deadline. Do not invent one.",
  sample: "The quote lists a total of $340 and no deadline.",
  required: "Date needed",
  forbidden: "Tomorrow",
};
export function Workshop({
  employee,
  request,
  busy,
  run,

  refresh,
}: {
  employee: { id: string; name: string };
  request: (input: object) => Promise<any>;
  busy: boolean;
  run: (f: () => Promise<void>) => Promise<void>;

  refresh: () => Promise<void>;
}) {
  const emptyCases = () => [0, 1].map(() => ({ example: "", expected: "" }));
  const [cases, setCases] = useState(emptyCases);
  const [view, setView] = useState<View>(),
    [saved, select] = useState<Proposal>(),
    [fields, edit] = useState(blank),
    [source, link] = useState(""),
    [raw, code] = useState<string>(),
    [error, warn] = useState(""),
    [message, notify] = useState(""),
    [consent, agree] = useState(false),
    [pending, wait] = useState("");
  const remote = (input: object) =>
    request({ kind: "workshop", input: { employee: employee.id, ...input } });
  const dirty =
    Object.keys(blank).some(
      (k) =>
        fields[k as keyof SkillFields] !==
        (saved?.fields ?? blank)[k as keyof SkillFields],
    ) ||
    source !== (saved?.source ?? "") ||
    raw !== undefined;
  const unavailable = !!saved && view?.unavailable.includes(saved.id);
  const current = view?.installations.find((x) => x.spec.id === saved?.key);
  const proof = saved?.proof;
  const stale = !!saved && view?.stale.includes(saved.id);
  const live = !!saved?.installed && current?.hash === saved.installed;
  const approved = !!saved?.installed;
  const trial = saved?.comparison;
  const trialReady =
    !trial ||
    (trial.status === "Improved" &&
      trial.revision + 2 === saved?.revision &&
      trial.fingerprint === proof?.fingerprint);
  function open(item?: Proposal) {
    setCases(emptyCases());
    select(item);
    edit(item?.fields ?? blank);
    link(item?.source ?? "");
    code(undefined);
    agree(false);
    warn("");
    notify("");
  }
  function switchTo(id: string) {
    if (dirty && !window.confirm("Discard unsaved changes to this draft?"))
      return;
    open(view?.items.find((x) => x.id === id));
  }
  function action(op: string) {
    if (pending) return;
    if (
      op === "compare" &&
      !view?.fixture &&
      !window.confirm(
        "Use up to four Codex subscription runs? Both checklist versions, purpose and fictional examples go to Codex. Expected answers stay local. Cases cannot be reused.",
      )
    )
      return;
    if (
      op === "discard" &&
      !window.confirm(
        "Discard this draft? Any installed version and existing run history will remain.",
      )
    )
      return;
    if (
      ["suggest", "test"].includes(op) &&
      !view?.fixture &&
      !window.confirm(
        "Use one Codex subscription run for " +
          employee.name +
          "? This sends the saved title, purpose and steps" +
          (op === "test" ? " and fictional example" : "") +
          ". No other company records are included.",
      )
    )
      return;
    wait(op);
    warn("");
    notify("");
    void run(async () => {
      try {
        const item: Proposal | undefined =
          op === "list"
            ? undefined
            : await remote({
                op,
                ...(op === "compare" ? { cases } : {}),
                id: saved?.id,
                revision: saved?.revision,
                confirm: op !== "approve" || consent,
                ...(op === "save"
                  ? { fields, source: source || undefined }
                  : {}),
              });
        if (op === "approve") await refresh();
        const result: View = await remote({ op: "list" });
        setView(result);
        open(
          op === "discard"
            ? undefined
            : (result.items.find((x) => x.id === (item?.id ?? saved?.id)) ??
                (op === "list" ? result.items[0] : undefined)),
        );
        notify(
          (
            {
              save: "Draft saved. Access is unchanged.",
              discard: "Draft discarded.",
              approve: "Checklist activated for " + employee.name + ".",
              suggest: "Suggestion saved. Review the steps before testing.",
              compare:
                "Comparison recorded. Check the results before deciding.",
              test: "Test finished. Review the test result.",
            } as Record<string, string>
          )[op] ?? "",
        );
      } catch (e) {
        warn(e instanceof Error ? e.message : "Could not update the draft.");
      } finally {
        wait("");
      }
    });
  }
  function update(next: SkillFields) {
    edit(next);
    agree(false);
    warn("");
    notify("");
  }
  const field = (
    key: keyof SkillFields,
    label: string,
    limit: number,
    hint: string,
    rows = 1,
  ) => {
    const props = {
      value: fields[key],
      maxLength: limit,
      placeholder: hint,
      onChange: (
        e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
      ) => update({ ...fields, [key]: e.target.value }),
    };
    return (
      <label>
        {label}
        {rows === 1 ? (
          <input {...props} />
        ) : (
          <textarea {...props} rows={rows} />
        )}
      </label>
    );
  };
  const saveReady =
    fields.title.trim().length >= 3 &&
    fields.purpose.trim().length >= 8 &&
    raw === undefined;
  const canTest =
    !!fields.steps.trim() &&
    fields.sample.trim().length >= 8 &&
    fields.required.trim().length >= 3;
  const sourceItem = view?.sources.find((x) => x.id === source);
  return (
    <details
      className="skillWorkshop"
      onToggle={(e) => {
        if (e.currentTarget.open && !view && !busy) action("list");
      }}
    >
      <summary>
        <BookOpen size={18} /> Create a skill with {employee.name}
      </summary>
      {view && (
        <fieldset disabled={busy}>
          <div className="workshopHeader">
            <label>
              Saved drafts
              <select
                value={saved?.id ?? ""}
                onChange={(e) => switchTo(e.target.value)}
              >
                <option value="">New skill</option>
                {view.items.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.fields.title} · revision {x.revision}
                  </option>
                ))}
              </select>
            </label>
            {!saved && (
              <button
                className="btn"
                onClick={() => {
                  link("");
                  update(example);
                }}
              >
                Try an example
              </button>
            )}
            {saved && (
              <button className="btn" onClick={() => switchTo("")}>
                New skill
              </button>
            )}
            {!dirty && (
              <button className="btn" onClick={() => action("list")}>
                Refresh status
              </button>
            )}
          </div>
          {unavailable ? (
            <div role="alert">
              The linked work is no longer available. This draft cannot be used.{" "}
              <button className="btn" onClick={() => action("discard")}>
                Discard draft
              </button>
            </div>
          ) : (
            <>
              <div className="workshopGrid">
                <section>
                  <h3>
                    <PenLine /> Write a procedure
                  </h3>
                  {view.sources.length > 0 && (
                    <label>
                      Start from accepted work
                      <select
                        value={source}
                        onChange={(e) => {
                          const entry = view.sources.find(
                            (x) => x.id === e.target.value,
                          );
                          if (
                            entry &&
                            fields.steps &&
                            !window.confirm(
                              "Replace the current steps with this accepted result?",
                            )
                          )
                            return;
                          link(e.target.value);
                          update(
                            entry
                              ? {
                                  ...fields,
                                  title:
                                    fields.title || entry.label.slice(0, 70),
                                  purpose: fields.purpose || entry.label,
                                  steps: entry.text,
                                }
                              : fields,
                          );
                        }}
                      >
                        <option value="">No linked result</option>
                        {view.sources.map((x) => (
                          <option value={x.id} key={x.id}>
                            {x.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {sourceItem && (
                    <small>
                      Remove private details from the copied text before saving
                      or asking for a draft.
                    </small>
                  )}
                  {field("title", "Skill name", 70, "Quote review")}
                  {field(
                    "purpose",
                    "When should this be used?",
                    500,
                    "Describe the task and the result you want.",
                    3,
                  )}
                  {field(
                    "steps",
                    "Checklist steps",
                    900,
                    "Write steps here or save a description and ask for a draft.",
                    5,
                  )}
                  <details
                    onToggle={(e) => {
                      if (!e.currentTarget.open) code(undefined);
                    }}
                  >
                    <summary>Advanced editor</summary>
                    <small>
                      Edit the same six fields as JSON. Apply before saving.
                    </small>
                    <textarea
                      aria-label="Draft JSON"
                      rows={8}
                      value={raw ?? JSON.stringify(fields, null, 2)}
                      onChange={(e) => {
                        code(e.target.value);
                        agree(false);
                      }}
                    />
                    <button
                      className="btn"
                      onClick={() => {
                        try {
                          const value = JSON.parse(
                            raw ?? JSON.stringify(fields),
                          );
                          if (
                            Object.keys(value).sort().join() !==
                              Object.keys(blank).sort().join() ||
                            Object.values(value).some(
                              (v) => typeof v !== "string",
                            )
                          )
                            throw Error();
                          update(value);
                          code(undefined);
                        } catch {
                          warn(
                            "Use the six original field names with text values.",
                          );
                        }
                      }}
                    >
                      Apply JSON
                    </button>
                  </details>
                </section>
                <section>
                  <h3>
                    <FlaskConical /> Test with an example
                  </h3>
                  {field(
                    "sample",
                    "Fictional input",
                    900,
                    "Example without private details",
                    4,
                  )}
                  {field(
                    "required",
                    "Must include",
                    100,
                    "A phrase of at least 3 characters",
                  )}
                  {field(
                    "forbidden",
                    "Must avoid (optional)",
                    100,
                    "An unwanted phrase",
                  )}
                  <small>
                    Phrase checks run locally. A match alone does not prove
                    quality. You decide whether to activate.
                  </small>
                  <div className="workshopScope">
                    <strong>
                      {employee.name} ·{" "}
                      {view.fixture ? "Test provider" : "Codex"}
                    </strong>
                    <small>
                      {view.settings.model} · {view.settings.effort} effort · No
                      tools or memory
                    </small>
                    {saved?.author && (
                      <small>
                        Drafted with {employee.name} · {saved.author.engine} ·{" "}
                        {saved.author.tokens ?? "Unknown"} tokens
                      </small>
                    )}
                  </div>
                </section>
              </div>
              <div className="workshopActions">
                <button
                  className="primary"
                  disabled={!dirty || !saveReady}
                  onClick={() => action("save")}
                >
                  {approved ? "Save revision" : "Save draft"}
                </button>
                {saved && !dirty && !approved && (
                  <>
                    <button
                      className="btn"
                      disabled={!!view.reason}
                      onClick={() => action("suggest")}
                    >
                      Ask {employee.name} for{" "}
                      {fields.steps ? "a revision" : "a draft"} · 1 run
                    </button>
                    <button
                      className="btn"
                      disabled={!!view.reason || !canTest}
                      onClick={() => action("test")}
                    >
                      Test checklist · 1 run
                    </button>
                  </>
                )}
                {saved && (
                  <button className="btn" onClick={() => action("discard")}>
                    Discard draft
                  </button>
                )}
              </div>
              <small>
                {dirty
                  ? !saveReady
                    ? "Enter a name and purpose, then apply any JSON edits."
                    : "Save changes to start a new review. Saving uses no AI."
                  : approved
                    ? live && current?.enabled
                      ? "Active · " + saved?.version
                      : "Previous approval · Check the installation below."
                    : !saved
                      ? "Save a name and purpose to ask for a draft, or write it yourself."
                      : !canTest
                        ? "Add steps, an example and a required phrase to enable testing."
                        : "A test uses the saved draft and example only."}
              </small>
              {view.reason && <p>{view.reason} You can still edit and save.</p>}
              {proof && !dirty && (
                <section
                  className="workshopResult"
                  data-pass={!stale && proof.passed}
                >
                  <h3>
                    <ShieldCheck />
                    {stale
                      ? "Needs retest"
                      : proof.passed
                        ? "Phrase checks passed"
                        : "Revise and retest"}
                  </h3>
                  <small>
                    {proof.engine === "fixture" ? "Simulated" : "Codex"} ·{" "}
                    {proof.model} · {proof.effort} · {proof.tokens ?? "Unknown"}{" "}
                    tokens
                  </small>
                  <p>{proof.output}</p>
                  <small>
                    Required phrase {proof.present ? "found" : "missing"}
                    {fields.forbidden &&
                      (proof.excluded
                        ? " · Excluded phrase absent"
                        : " · Excluded phrase found")}
                  </small>
                  <details>
                    <summary>Test receipt</summary>
                    <small>
                      {new Date(proof.at).toLocaleString()} · {proof.event} ·{" "}
                      {proof.fingerprint}
                    </small>
                  </details>
                  {trial && (
                    <section className="trialReceipt">
                      <h3>
                        {trial.status === "Improved"
                          ? "Revision improved the score"
                          : trial.status === "No gain"
                            ? "Keep the installed version"
                            : "Comparison incomplete"}
                      </h3>
                      <small>
                        {trial.conditions.engine === "fixture"
                          ? "Simulated"
                          : "Codex"}{" "}
                        · {trial.rows.length} of 4 results recorded ·{" "}
                        {trial.conditions.model} · {trial.conditions.effort}
                      </small>
                      {trial.reason && <p>{trial.reason}</p>}
                      {!trialReady && !approved && (
                        <p>
                          Use fresh cases to qualify this revision. Check Runner
                          for any interrupted attempts.
                        </p>
                      )}
                      <div className="workshopGrid">
                        {(["installed", "proposed"] as const).map((arm) => {
                          const rows = trial.rows.filter((x) => x.arm === arm);
                          return (
                            <div key={arm}>
                              <strong>
                                {arm === "installed" ? "Installed" : "Proposed"}{" "}
                                · {rows.filter((x) => x.pass).length} of{" "}
                                {rows.length} passed
                              </strong>
                              {rows.map((x) => (
                                <details key={x.event}>
                                  <summary>
                                    Case {x.case} · {x.pass ? "Pass" : "Miss"}
                                  </summary>
                                  <p>{x.output}</p>
                                  <small>
                                    {x.tokens ?? "Unknown"} tokens · {x.ms} ms ·{" "}
                                    {x.event}
                                  </small>
                                </details>
                              ))}
                            </div>
                          );
                        })}
                      </div>
                      <details>
                        <summary>Comparison receipt</summary>
                        <p>
                          Revision {trial.revision} against{" "}
                          {trial.conditions.baselineVersion} ·{" "}
                          {new Date(trial.created).toLocaleString()}
                        </p>
                        <small>
                          Exact answers after trimming · no tools ·{" "}
                          {trial.conditions.maxTokens} token limit checked after
                          each run · policy {trial.conditions.policy}
                        </small>
                        <small>Dataset · {trial.conditions.dataset}</small>
                        <small>Installed · {trial.conditions.baseline}</small>
                        <small>
                          Proposed steps · {trial.conditions.candidate}
                        </small>
                      </details>
                    </section>
                  )}
                  {!approved &&
                    !stale &&
                    proof.passed &&
                    current?.enabled &&
                    current.spec.skill.trim() !== fields.steps.trim() && (
                      <details className="trialForm">
                        <summary>Compare with installed checklist</summary>
                        <p>
                          Use two new fictional examples with short, exact
                          answers. Both versions get the same examples. Expected
                          answers stay on this installation. The revision must
                          get both right and beat the installed version.
                        </p>
                        <small>
                          Once started, this revision needs a winning comparison
                          for approval. Each example can be used once. No
                          automatic updates.
                        </small>
                        <div className="workshopGrid">
                          {cases.map((row, i) => (
                            <div key={i}>
                              <label>
                                Fresh case {i + 1}
                                <textarea
                                  rows={3}
                                  maxLength={450}
                                  value={row.example}
                                  onChange={(e) =>
                                    setCases(
                                      cases.map((x, j) =>
                                        j === i
                                          ? { ...x, example: e.target.value }
                                          : x,
                                      ),
                                    )
                                  }
                                />
                              </label>
                              <label>
                                Exact answer {i + 1}
                                <input
                                  maxLength={160}
                                  value={row.expected}
                                  onChange={(e) =>
                                    setCases(
                                      cases.map((x, j) =>
                                        j === i
                                          ? { ...x, expected: e.target.value }
                                          : x,
                                      ),
                                    )
                                  }
                                />
                              </label>
                            </div>
                          ))}
                        </div>
                        {!view.fixture && view.settings.model === "default" ? (
                          <p>
                            Choose a specific Codex model in Team, then retest
                            the sample.
                          </p>
                        ) : view.slots < 4 ? (
                          <p>Four available runs are required. Check Runner.</p>
                        ) : (
                          <button
                            className="btn"
                            disabled={
                              !!pending ||
                              !cases.every(
                                (x) =>
                                  x.example.trim().length >= 8 &&
                                  x.expected.trim(),
                              )
                            }
                            onClick={() => action("compare")}
                          >
                            Compare · up to 4 runs
                          </button>
                        )}
                      </details>
                    )}
                  {!approved && !stale && proof.passed && trialReady && (
                    <>
                      {current && !trial && (
                        <p>
                          Manual update based on one sample. No independent
                          improvement has been measured.
                        </p>
                      )}
                      {current && (
                        <>
                          <details open>
                            <summary>
                              Currently installed · {current.spec.version}
                            </summary>
                            <p>{current.spec.skill}</p>
                          </details>
                          <small>
                            Updating clears {current.shares.length} additional
                            assignments. The previous version remains available
                            for rollback.
                          </small>
                        </>
                      )}
                      <label className="workshopApproval">
                        <input
                          type="checkbox"
                          checked={consent}
                          onChange={(e) => agree(e.target.checked)}
                        />{" "}
                        I reviewed the steps and test result for {employee.name}
                        .
                      </label>
                      <button
                        className="primary"
                        disabled={!consent}
                        onClick={() => action("approve")}
                      >
                        Approve and activate
                      </button>
                    </>
                  )}
                </section>
              )}
            </>
          )}
        </fieldset>
      )}
      <small role="status">
        {pending
          ? pending === "compare"
            ? "Comparing the two versions…"
            : pending === "test"
              ? "Testing a fictional example…"
              : pending === "suggest"
                ? "Drafting steps…"
                : "Updating…"
          : message}
      </small>
      {error && (
        <div role="alert">
          {error}{" "}
          <button
            className="btn"
            disabled={busy}
            onClick={() => {
              if (!dirty || window.confirm("Reload and discard unsaved edits?"))
                action("list");
            }}
          >
            Reload drafts
          </button>
        </div>
      )}
    </details>
  );
}
