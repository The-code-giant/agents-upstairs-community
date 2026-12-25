import { useState } from "react";
import type { Office } from "../contracts";
import type { Preview } from "../../plugins/pilots/prototype";
import { api } from "../api";
export function Prototype({ office }: { office: Office }) {
  const [v, set] = useState<Preview>(),
    [busy, lock] = useState(false),
    [error, warn] = useState(false),
    [editing, edit] = useState(false),
    [staging, stage] = useState(false),
    [hours, change] = useState(2);
  async function save(kind: string, fields: object = {}) {
    lock(true);
    warn(false);
    try {
      const resp = await api("/api/" + office + "/prototype", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind,
          ...(kind === "read" ? {} : { revision: v?.revision }),
          ...fields,
        }),
      });
      if (!resp.ok) throw Error();
      set(await resp.json());
      edit(false);
      stage(false);
    } catch {
      warn(true);
    } finally {
      lock(false);
    }
  }
  return (
    <section className="panel">
      <article>
        <details
          onToggle={(e) => {
            if (e.currentTarget.open && !v && !busy) void save("read");
          }}
        >
          <summary>Practice an app launch</summary>
          <p>
            Simulation only · Test a quote calculator, then review its scope and
            release separately. Nothing gets published.
          </p>
          {busy && <small role="status">Checking the latest decision…</small>}
          {error && (
            <p role="alert">
              Check your evidence or reload the latest scope.{" "}
              <button className="btn" onClick={() => save("read")}>
                Reload scope
              </button>
            </p>
          )}
          {v && (
            <>
              <fieldset
                disabled={busy}
                style={{
                  border: 0,
                  padding: 0,
                  margin: 0,
                  minWidth: 0,
                  overflowWrap: "anywhere",
                }}
              >
                <form
                  className="intake"
                  key={v.revision}
                  onChange={() => edit(true)}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void save(
                      "idea",
                      Object.fromEntries(new FormData(e.currentTarget)),
                    );
                  }}
                >
                  <label>
                    Hourly rate ($1–500)
                    <input
                      required
                      type="number"
                      min="1"
                      max="500"
                      step="1"
                      name="rate"
                      defaultValue={v.idea?.rate ?? "80"}
                    />
                  </label>
                  <label>
                    Evidence of demand
                    <input
                      required
                      minLength={4}
                      maxLength={200}
                      name="signal"
                      defaultValue={v.idea?.signal}
                    />
                  </label>
                  <label>
                    Contrary evidence
                    <input
                      required
                      minLength={4}
                      maxLength={200}
                      name="contrary"
                      defaultValue={v.idea?.contrary}
                    />
                  </label>
                  <label>
                    Decision
                    <select
                      name="decision"
                      defaultValue={v.idea?.decision ?? "Validate"}
                    >
                      <option>Validate</option>
                      <option>Pass</option>
                      <option>Build</option>
                    </select>
                  </label>
                  <button className="btn" disabled={busy}>
                    {v.idea
                      ? "Replace scope and clear approvals"
                      : "Save decision"}
                  </button>
                </form>
                {v.idea && !v.prototype && (
                  <p role="status">{v.idea.decision} · Implementation locked</p>
                )}
                {editing && v.idea && (
                  <p role="status">
                    Save changes before reviewing the new scope.
                  </p>
                )}
                {!editing && v.prototype && v.idea && (
                  <>
                    <h3>Quote calculator · ${v.idea.rate} per hour</h3>
                    <p>For · {v.idea?.signal}</p>
                    <p>Against · {v.idea?.contrary}</p>
                    <label>
                      Billable hours{" "}
                      <input
                        type="range"
                        min="1"
                        max="40"
                        value={hours}
                        onChange={(e) => change(Number(e.target.value))}
                      />
                    </label>
                    <p role="status">
                      {hours} {hours === 1 ? "hour" : "hours"} × ${v.idea.rate}{" "}
                      = ${hours * Number(v.idea.rate)}
                    </p>
                    {!v.implementation ? (
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() =>
                          save("prototype", { digest: v.prototype })
                        }
                      >
                        Approve prototype scope
                      </button>
                    ) : (
                      <>
                        <p>
                          Implementation scope approved · Release requires
                          separate review.
                        </p>
                        <form
                          key={v.revision}
                          onChange={() => stage(true)}
                          className="intake"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void save("evidence", {
                              scope: v.implementation,
                              proof: Object.fromEntries(
                                new FormData(e.currentTarget),
                              ),
                            });
                          }}
                        >
                          <label>
                            Sample build SHA-256
                            <input
                              required
                              pattern="[a-f0-9]{64}"
                              name="build"
                              defaultValue={v.proof?.build}
                              maxLength={64}
                            />
                          </label>
                          <label>
                            Desktop test receipt
                            <input
                              required
                              name="desktop"
                              defaultValue={v.proof?.desktop}
                              minLength={4}
                              maxLength={200}
                            />
                          </label>
                          <label>
                            Phone test receipt
                            <input
                              required
                              name="phone"
                              defaultValue={v.proof?.phone}
                              minLength={4}
                              maxLength={200}
                            />
                          </label>
                          <label>
                            Distribution target
                            <select
                              name="target"
                              defaultValue={v.proof?.target}
                            >
                              <option>Internal</option>
                              <option>Public</option>
                            </select>
                          </label>
                          <label>
                            Release notes
                            <input
                              required
                              name="notes"
                              defaultValue={v.proof?.notes}
                              minLength={4}
                              maxLength={200}
                            />
                          </label>
                          <button disabled={busy} className="btn">
                            Stage sample build
                          </button>
                        </form>
                        {staging && (
                          <p role="status">
                            Stage the edited build before review.
                          </p>
                        )}
                        {!staging && v.proof && (
                          <div style={{ overflowWrap: "anywhere" }}>
                            <h3>Review staged build · {v.proof.target}</h3>
                            <p>{v.proof.build}</p>
                            <p>Desktop · {v.proof.desktop}</p>
                            <p>Phone · {v.proof.phone}</p>
                            <p>{v.proof.notes}</p>
                            {v.approved ? (
                              <strong role="status">
                                Simulated release approved · Nothing published
                              </strong>
                            ) : (
                              <button
                                disabled={busy}
                                className="primary"
                                onClick={() =>
                                  save("release", { digest: v.candidate })
                                }
                              >
                                Approve simulated release
                              </button>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </>
                )}
              </fieldset>
            </>
          )}
        </details>
      </article>
    </section>
  );
}
