import { useEffect, useState } from "react";
import { ListFilter, RefreshCw, Plus, History } from "lucide-react";
import { clean, criteria as schema } from "../operations/signalRules";
import { api } from "../api";
import type { Criteria, SalesLists } from "../../plugins/sales/salesLists";
import "./prospectLists.css";
type View = NonNullable<ReturnType<SalesLists["run"]>>;
type Item = View["lists"][number];
const blank: Criteria = {
  name: "",
  role: "",
  match: "any",
  rules: [{ phrase: "", enabled: true, days: 14 }],
};
const stamp = (n: number) => new Date(n).toLocaleString();
function Rules({
  initial,
  busy,
  save,
  cancel,
}: {
  initial: Item | null;
  busy: boolean;
  save: (c: Criteria) => void;
  cancel: () => void;
}) {
  const [c, set] = useState(initial?.criteria ?? blank);
  function patch(i: number, change: Partial<Criteria["rules"][number]>) {
    set({
      ...c,
      rules: c.rules.map((r, j) => (i === j ? { ...r, ...change } : r)),
    });
  }
  function add(phrase = "") {
    const empty = c.rules.findIndex((r) => !r.phrase.trim());
    if (empty >= 0 && phrase) patch(empty, { phrase, enabled: true });
    else if (c.rules.length < 8)
      set({ ...c, rules: [...c.rules, { phrase, enabled: true, days: 14 }] });
  }
  return (
    <form
      className="ruleSheet"
      onSubmit={(e) => {
        e.preventDefault();
        save(c);
      }}
    >
      <h3>{initial ? "Edit buying signals" : "Build a prospect list"}</h3>
      <p>
        Match words in each business’s recorded signal. Check the original claim
        yourself. A phrase can appear in a denial or a customer story.
      </p>
      <div className="ruleLine">
        <label>
          List name
          <input
            required
            minLength={2}
            maxLength={64}
            placeholder="Expanding clinics"
            value={c.name}
            onChange={(e) => set({ ...c, name: e.target.value })}
          />
        </label>
        <label>
          Contact role contains
          <input
            placeholder="Any verified role"
            minLength={2}
            maxLength={64}
            value={c.role}
            onChange={(e) => set({ ...c, role: e.target.value })}
          />
        </label>
        <label>
          Match
          <select
            value={c.match}
            onChange={(e) =>
              set({ ...c, match: e.target.value as Criteria["match"] })
            }
          >
            <option value="any">Any enabled phrase</option>
            <option value="all">All enabled phrases</option>
          </select>
        </label>
      </div>
      <div className="salesChoices">
        {["New location", "Hiring", "Raised funding"].map((x) => (
          <button
            key={x}
            className="btn"
            type="button"
            disabled={
              c.rules.length >= 8 ||
              c.rules.some((r) => clean(r.phrase) === clean(x))
            }
            onClick={() => add(x)}
          >
            <Plus size={15} />
            {x}
          </button>
        ))}
      </div>
      {c.rules.map((r, i) => (
        <div key={i} className="ruleLine">
          <label>
            Signal phrase {i + 1}
            <input
              required
              minLength={2}
              maxLength={64}
              value={r.phrase}
              onChange={(e) => patch(i, { phrase: e.target.value })}
            />
          </label>
          <label>
            Max age in days
            <input
              required
              type="number"
              min={1}
              max={30}
              value={r.days || ""}
              onChange={(e) => patch(i, { days: Number(e.target.value) })}
            />
          </label>
          <label className="flag">
            <input
              type="checkbox"
              checked={r.enabled}
              onChange={(e) => patch(i, { enabled: e.target.checked })}
            />
            Enable signal {i + 1}
          </label>
          {c.rules.length > 1 && (
            <button
              type="button"
              className="btn"
              onClick={() =>
                set({ ...c, rules: c.rules.filter((_, j) => i !== j) })
              }
            >
              Remove
            </button>
          )}
        </div>
      ))}
      <button
        className="btn"
        type="button"
        disabled={c.rules.length >= 8}
        onClick={() => add()}
      >
        Add phrase
      </button>
      <p>
        {c.rules.some((r) => r.enabled)
          ? "Only businesses with a verified role, confirmed fit, a source on their domain and clear history can match. Passed businesses stay out."
          : "All signals are off. This list will have no matches."}
      </p>
      <div className="salesChoices">
        <button disabled={busy} className="primary">
          Save rules &amp; see matches
        </button>
        <button className="btn" type="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
function RuleSummary({ c }: { c: Criteria }) {
  return (
    <p>
      {c.role || "Any verified role"} · {c.match === "any" ? "Any" : "All"}{" "}
      enabled phrases ·{" "}
      {c.rules
        .map(
          (r) => r.phrase + " (" + (r.enabled ? r.days + " days" : "off") + ")",
        )
        .join(", ")}
    </p>
  );
}
function Decision({
  label,
  confirmLabel,
  message,
  act,
  busy,
}: {
  label: string;
  confirmLabel: string;
  message: string;
  act: () => void;
  busy: boolean;
}) {
  const [asked, ask] = useState(false);
  return asked ? (
    <div className="listConfirm">
      <p>{message}</p>
      <div className="salesChoices">
        <button
          disabled={busy}
          className="primary"
          onClick={() => {
            ask(false);
            act();
          }}
        >
          {confirmLabel}
        </button>
        <button disabled={busy} className="btn" onClick={() => ask(false)}>
          Cancel
        </button>
      </div>
    </div>
  ) : (
    <button
      disabled={busy}
      className={label === "Record review" ? "primary" : "btn"}
      onClick={() => ask(true)}
    >
      {label}
    </button>
  );
}
export function ProspectLists({
  office,
  sales,
}: {
  office: string;
  sales: () => void;
}) {
  const [data, set] = useState<View | null>(),
    [edit, change] = useState<Item | null>(),
    [busy, pending] = useState(false),
    [error, warn] = useState("");
  async function run(body: object) {
    if (busy) return;
    pending(true);
    warn("");
    try {
      const res = await api("/api/" + office + "/prospect-lists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 409 || res.status === 400) {
        warn(await res.text());
        return;
      }
      if (!res.ok) throw Error();
      set(await res.json());
      change(undefined);
    } catch {
      warn("Couldn’t reach Sales. Check the connection and try again.");
    } finally {
      pending(false);
    }
  }
  useEffect(() => {
    void run({ kind: "view" });
  }, [office]);
  const list = data?.list,
    review = data?.review;
  const open = (id?: string) => run({ kind: "view", id });
  const current = new Map(data?.live.matches.map((x) => [x.domain, x]));
  const held = new Map(data?.live.held.map((x) => [x.domain, x.reason]));
  const prior = new Map(review?.members.map((x) => [x.domain, x]));
  const recorded = data?.history.some((h) => h.same);
  return (
    <section className="panel salesDay buyingLists">
      <div className="top">
        <h2>Buying signals</h2>
        <button className="btn" onClick={sales}>
          Open Sales
        </button>
      </div>
      {busy && <p role="status">Checking local records…</p>}
      {error && (
        <p role="alert">
          {error}{" "}
          {edit === undefined && (
            <button className="btn" onClick={() => open(list?.id)}>
              Reload saved rules
            </button>
          )}
        </p>
      )}
      {data === null && (
        <p>Enable research in Sales to build lists from your assessments.</p>
      )}
      {data && edit !== undefined ? (
        <Rules
          initial={edit}
          busy={busy}
          save={(criteria) => {
            const parsed = schema.safeParse(criteria);
            if (!parsed.success) {
              const path = parsed.error.issues[0].path;
              const field =
                path[0] === "name"
                  ? "List name"
                  : path[0] === "role"
                    ? "Contact role"
                    : "Signal " + (Number(path[1]) + 1);
              warn(
                field +
                  " needs 2–64 characters including letters or numbers. Use an age from 1 to 30 days.",
              );
              return;
            }
            if (
              new Set(parsed.data.rules.map((r) => clean(r.phrase))).size !==
              parsed.data.rules.length
            ) {
              warn("Remove repeated signal phrases before saving.");
              return;
            }
            void run({
              kind: "save",
              criteria: parsed.data,
              prior: edit ? { id: edit.id, revision: edit.revision } : null,
              confirm: true,
            });
          }}
          cancel={() => {
            warn("");
            change(undefined);
          }}
        />
      ) : (
        data && (
          <>
            <div className="salesScope">
              {list ? (
                <label>
                  Saved list
                  <select
                    value={list.id}
                    disabled={busy}
                    onChange={(e) => open(e.target.value)}
                  >
                    {data.lists.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.criteria.name}
                        {l.archived ? " · Archived" : ""}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p>
                  Start with a buying signal such as a new location. Use the
                  same list again when you add businesses.
                </p>
              )}
              <div className="salesChoices">
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => change(null)}
                >
                  <Plus size={16} />
                  New list
                </button>
                {list && !list.archived && (
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => change(list)}
                  >
                    <ListFilter size={16} />
                    Edit signals
                  </button>
                )}
              </div>
            </div>
            {list && (
              <>
                {list.archived && (
                  <div className="salesCallout">
                    <div>
                      <h2>Archived · {list.criteria.name}</h2>
                      <RuleSummary c={list.criteria} />
                    </div>
                  </div>
                )}
                {!list.archived && (
                  <div className="salesCallout">
                    <div>
                      <span className="kicker">
                        Current matches · {stamp(data.at)}
                      </span>
                      <h2>
                        {data.live.matches.length} matched ·{" "}
                        {data.live.held.length} held
                      </h2>
                      <RuleSummary c={list.criteria} />
                    </div>
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() => open(list.id)}
                    >
                      <RefreshCw size={16} />
                      Refresh matches
                    </button>
                  </div>
                )}
                <div className="listCompare">
                  {!list.archived && (
                    <section>
                      <h3>Current results</h3>
                      {review && (
                        <small>
                          Compared with review #
                          {data.history.findIndex((h) => h.id === review.id) ===
                          -1
                            ? "–"
                            : data.history.length -
                              data.history.findIndex(
                                (h) => h.id === review.id,
                              )}{" "}
                          · {stamp(review.at)}
                        </small>
                      )}
                      <p>
                        Check each signal before recording this set. Reviews
                        never authorize contact.
                      </p>
                      {data.live.matches.map((m) => (
                        <article key={m.domain}>
                          <strong>{m.domain}</strong> · {m.role}
                          {review &&
                            (!prior.has(m.domain) ? (
                              <mark>New match</mark>
                            ) : prior.get(m.domain)?.pin !== m.pin ? (
                              <mark>Changed</mark>
                            ) : null)}
                          <p>{m.signal}</p>
                          <small>
                            {m.observed} · {m.hits.join(" · ")}
                            <br />
                            {m.source}
                          </small>
                        </article>
                      ))}
                      {!data.live.matches.length && (
                        <p>
                          No matches. Check held businesses or add an assessment
                          in Sales.
                        </p>
                      )}
                      {!!data.live.held.length && (
                        <details>
                          <summary>
                            On hold ({data.live.held.length}) · Show reasons
                          </summary>
                          {data.live.held.map((x) => (
                            <p key={x.domain}>
                              <strong>{x.domain}</strong> · {x.reason}
                            </p>
                          ))}
                        </details>
                      )}
                      {!!data.live.matches.length &&
                        (recorded ? (
                          <p role="status">
                            These exact matches were recorded today.
                          </p>
                        ) : (
                          <Decision
                            key={data.digest}
                            label="Record review"
                            confirmLabel="Confirm review"
                            busy={busy}
                            message={
                              "Save these " +
                              data.live.matches.length +
                              " businesses and their evidence as reviewed? No messages will be sent."
                            }
                            act={() =>
                              run({
                                kind: "record",
                                id: list.id,
                                digest: data.digest,
                                confirm: true,
                              })
                            }
                          />
                        ))}
                    </section>
                  )}
                  <section>
                    <h3>
                      <History size={17} /> Review history
                    </h3>
                    {!review ? (
                      <p>
                        {list.archived
                          ? "Archived without any recorded reviews."
                          : "Record a review to keep a dated copy. New matches stay separate until you review them."}
                      </p>
                    ) : (
                      <>
                        <label>
                          Recorded set
                          <select
                            value={review.id}
                            disabled={busy}
                            onChange={(e) =>
                              run({
                                kind: "history",
                                id: list.id,
                                snapshot: e.target.value,
                              })
                            }
                          >
                            {data.history.map((h, i) => (
                              <option key={h.id} value={h.id}>
                                #{data.history.length - i} · {stamp(h.at)} ·{" "}
                                {h.count}
                              </option>
                            ))}
                          </select>
                        </label>
                        <RuleSummary c={review.criteria} />
                        {review.members.map((m) => (
                          <article key={m.domain}>
                            <strong>{m.domain}</strong> · {m.role}
                            {!list.archived && (
                              <mark
                                className={
                                  current.has(m.domain) ? "" : "onHold"
                                }
                              >
                                {held.get(m.domain) ??
                                  (!current.has(m.domain)
                                    ? "Unavailable"
                                    : current.get(m.domain)?.pin === m.pin
                                      ? "Still matches"
                                      : "Evidence changed")}
                              </mark>
                            )}
                            <p>{m.signal}</p>
                            <small>
                              {m.observed} · {m.source}
                            </small>
                          </article>
                        ))}
                      </>
                    )}
                  </section>
                </div>
                {!list.archived && (
                  <Decision
                    key={list.revision}
                    label="Archive list"
                    confirmLabel="Confirm archive"
                    busy={busy}
                    message="Stop matching and keep this list’s review history?"
                    act={() =>
                      run({
                        kind: "archive",
                        id: list.id,
                        revision: list.revision,
                        confirm: true,
                      })
                    }
                  />
                )}
              </>
            )}
          </>
        )
      )}
    </section>
  );
}
