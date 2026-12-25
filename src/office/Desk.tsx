import { api } from "../api";
import { useState, useEffect } from "react";
import type { Office } from "../contracts";
import { offices } from "../contracts";
import type { Ticket } from "../../plugins/pilots/hub";
import { ClipboardCheck } from "lucide-react";
export function Desk({ office, tick }: { office: Office; tick: number }) {
  const [rows, set] = useState<Ticket[]>([]);
  const [error, warn] = useState("");
  const [busy, lock] = useState(false);
  async function load(body?: unknown) {
    lock(true);
    warn("");
    try {
      const r = await api(
        "/api/" + office + "/inbox",
        body
          ? {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }
          : {},
      );
      if (!r.ok) throw Error(await r.text());
      set(await r.json());
    } catch (e) {
      warn(String(e));
    } finally {
      lock(false);
    }
  }
  useEffect(() => {
    void load();
  }, [tick]);
  const profile = offices[office];
  return (
    <>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      <section className="panel">
        <div className="top">
          <h2>
            <ClipboardCheck />
            {profile.job}
          </h2>
          <span className="tag">Internal only</span>
        </div>
        <article>
          <p>
            The manager assigns a researcher and an independent rule check. With
            hiring enabled and a spare seat, a temporary reviewer can handle one
            task. Approval records a decision and never contacts anyone.
          </p>
        </article>
        <form
          className="intake"
          onSubmit={(e) => {
            e.preventDefault();
            const fields = new FormData(e.currentTarget);
            void load({
              kind: "assess",
              input: {
                event: fields.get("event"),
                ...(office === "cloud"
                  ? { milestone: fields.get("milestone") }
                  : {}),
                ...(office === "local" ? { scope: fields.get("scope") } : {}),
                ...(office === "apps"
                  ? {
                      milestone: fields.get("milestone"),
                      artifact: fields.get("artifact"),
                    }
                  : {}),
                identity: fields.has("identity"),
                current: fields.has("current"),
                suppressed: fields.has("suppressed"),
                duplicate: fields.has("duplicate"),
              },
            });
          }}
        >
          <label>
            {office === "apps"
              ? "App reference"
              : office === "cloud"
                ? "Account ID"
                : office === "local"
                  ? "Listing ID"
                  : "Reference"}
            <input
              required
              name="event"
              maxLength={48}
              placeholder="inquiry-001"
              pattern="[-A-Za-z0-9_]+"
            />
          </label>
          {office === "cloud" && (
            <label>
              Source
              <select name="milestone">
                <option value="historical">Historical import</option>
                <option value="signup">New signup</option>
              </select>
            </label>
          )}
          {office === "local" && (
            <label>
              Directory slug
              <input name="scope" required maxLength={48} />
            </label>
          )}
          {office === "apps" && (
            <>
              <label>
                Decision
                <select name="milestone">
                  <option value="prototype">Prototype</option>
                  <option value="release">Release</option>
                </select>
              </label>
              <label>
                Preview URL or build digest
                <input name="artifact" required maxLength={180} />
              </label>
            </>
          )}
          <div>
            {Object.entries({
              identity: profile.contact,
              current: profile.signal,
              suppressed: "Suppressed",
              duplicate: "Previous contact",
            }).map(([k, label]) => (
              <label key={k} className="flag">
                <input type="checkbox" name={k} />
                {label}
              </label>
            ))}
          </div>
          <button className="primary" disabled={busy}>
            Assess record
          </button>
        </form>
      </section>
      <section className="panel">
        <div className="top">
          <h2>Owner decisions</h2>
          <small>
            {rows.filter((t) => t.state === "Review").length} pending
          </small>
        </div>
        {!rows.length && <p className="empty">No records assessed yet</p>}
        {rows.map((t) => (
          <article key={t.hash}>
            <div className="job receipt">
              <strong>
                {t.input.event} · {t.result}
              </strong>
              <span className="tag">{t.state}</span>
            </div>
            {t.input.artifact && <p className="result">{t.input.artifact}</p>}
            {t.input.scope && <p>Directory · {t.input.scope}</p>}
            <small>
              {t.owner} → {t.reviewer} · {new Date(t.at).toLocaleString()}
            </small>
            <p>
              {t.input.identity ? "Verified" : "Unverified"} ·{" "}
              {t.input.current ? "Current" : "Stale or missing"}
              {t.input.duplicate ? " · Previous contact" : ""}
              {t.input.suppressed ? " · Suppressed" : ""}
            </p>
            <small>
              Internal only · No model call · Version {t.hash.slice(0, 8)} ·
              Expires{" "}
              {new Date(
                t.expires ?? Date.parse(t.at) + 604800000,
              ).toLocaleString()}
            </small>
            {(t.wake ?? 0) > Date.now() && (
              <p>Deferred until {new Date(t.wake!).toLocaleString()}</p>
            )}
            {t.state === "Review" && (t.wake ?? 0) <= Date.now() && (
              <div className="actions">
                <button
                  className="btn"
                  disabled={busy || (t.expires ?? 0) <= Date.now() + 86400000}
                  onClick={() =>
                    load({ kind: "defer", hash: t.hash, event: t.key })
                  }
                >
                  Defer one day
                </button>
                {[true, false].map((accept) => (
                  <button
                    className={accept ? "primary" : "btn"}
                    key={String(accept)}
                    disabled={
                      busy ||
                      (accept &&
                        (!t.input.identity ||
                          !t.input.current ||
                          t.input.suppressed ||
                          t.input.duplicate ||
                          (t.expires ?? Date.parse(t.at) + 604800000) <=
                            Date.now()))
                    }
                    onClick={() =>
                      load({
                        kind: "decide",
                        event: t.key ?? t.input.event,
                        hash: t.hash,
                        accept,
                      })
                    }
                  >
                    {accept ? "Accept assessment" : "Decline"}
                  </button>
                ))}
              </div>
            )}
          </article>
        ))}
      </section>
    </>
  );
}
