import "./templatePractice.css";
import { useReducer, useState } from "react";
import {
  channels,
  initial,
  practiceStep,
  teams,
  totals,
  type Template,
} from "../../plugins/templates/templatePractice";
export function TemplatePractice() {
  const [s, send] = useReducer(practiceStep, initial);
  const [active, choose] = useState<Template>("Solo");
  const button = (
    kind: "resolve" | "count" | "apply" | "grant" | "queue" | "publish",
    label: string,
  ) => (
    <button
      className="btn"
      type="button"
      disabled={practiceStep(s, { kind }) === s}
      onClick={() => send({ kind })}
    >
      {label}
    </button>
  );
  return (
    <section className="panel practiceTeams">
      <article>
        <details>
          <summary>Try a business template</summary>
          <p>
            Practice only. Change the team to see which steps depend on each
            role. Leaving the lab resets these examples.
          </p>
          <div className="intake">
            <label>
              Sample team
              <select
                value={active}
                onChange={(e) => choose(e.target.value as Template)}
              >
                {Object.keys(teams).map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
            <div>
              <strong>Included roles</strong>
              {teams[active].map((role) => (
                <div key={role}>
                  <label>
                    <input
                      type="checkbox"
                      checked={s.roles.includes(role)}
                      onChange={() => send({ kind: "role", role })}
                    />{" "}
                    {role}
                  </label>
                </div>
              ))}
            </div>
            <button className="btn" onClick={() => send({ kind: "reset" })}>
              Reset examples
            </button>
          </div>
          {active === "Solo" && (
            <p role="status">
              {[
                s.roles.includes("Chief of staff") && "Plan the week",
                s.roles.includes("Researcher") && "Compare options",
                s.roles.includes("Assistant") && "Organize follow-ups",
              ]
                .filter(Boolean)
                .join(" → ") || "Choose a role to start."}
            </p>
          )}
          {active === "Store" && (
            <>
              <h3>Canvas bag · BAG-01</h3>
              <p role="status">
                Stock on hand · {s.stock}.{" "}
                {s.stock === 12
                  ? "Count applied."
                  : s.exception
                    ? "The feed says box. The catalog says unit. A catalog editor must confirm the unit."
                    : s.counted
                      ? "12 units verified. Review the increase of 4."
                      : "A stock controller must check the warehouse receipt for 12 units."}
              </p>
              {button("resolve", "Confirm unit mapping")}{" "}
              {button("count", "Verify 12 units")}{" "}
              {button("apply", "Apply sample count")}
            </>
          )}
          {active === "Marketing" && (
            <div style={{ overflowWrap: "anywhere" }}>
              <h3>Content queue</h3>
              <div className="intake">
                <label>
                  Sample copy
                  <input
                    maxLength={120}
                    value={s.copy}
                    onChange={(e) =>
                      send({
                        kind: "edit",
                        channel: s.channel,
                        copy: e.target.value,
                      })
                    }
                  />
                </label>
                <label>
                  Sample channel
                  <select
                    value={s.channel}
                    onChange={(e) =>
                      send({
                        kind: "edit",
                        copy: s.copy,
                        channel: e.target.value as typeof s.channel,
                      })
                    }
                  >
                    {channels.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                {button("grant", (s.grant ? "Revoke " : "Allow ") + s.channel)}
              </div>
              <p>
                Include a writer and publisher. Allow a channel, then queue the
                text for a separate review.
              </p>
              {button("queue", "Queue for review")}
              {s.queue && (
                <>
                  <p>
                    Review for {s.queue.channel} · {s.queue.copy}
                  </p>
                  {button("publish", "Approve practice publication")}
                </>
              )}
              {s.published && (
                <p role="status">
                  Last simulation · {s.published.channel} · {s.published.copy}.
                  Nothing was sent.
                </p>
              )}
            </div>
          )}
          <p>
            <label>
              <input
                type="checkbox"
                checked={s.sharing}
                onChange={() => send({ kind: "share" })}
              />{" "}
              Compare role counts across all three sample teams
            </label>
          </p>
          {s.sharing && (
            <p role="status">
              {totals(s)
                ?.map((r) => r.template + " · " + r.count)
                .join(" / ")}
            </p>
          )}
        </details>
      </article>
    </section>
  );
}
