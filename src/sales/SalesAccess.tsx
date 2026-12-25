import { useState } from "react";
import type { SalesKeys } from "../../plugins/sales/salesKeys";
import type { prospects } from "../../plugins/prospects/prospects";
import { api } from "../api";
type Result = ReturnType<SalesKeys["owner"]>;
export function SalesAccess({
  office,
  rows,
}: {
  office: string;
  rows: ReturnType<typeof prospects>["rows"];
}) {
  const [data, set] = useState<Result>(),
    [message, warn] = useState(""),
    [busy, pending] = useState(false);
  const options = rows.filter(
    (r) => r.state === "Ready for review" && r.sale.decision === "Shortlist",
  );
  async function run(body: object) {
    if (busy) return;
    pending(true);
    warn("");
    try {
      const res = await api("/api/" + office + "/sales-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw Error();
      set(await res.json());
    } catch {
      set(undefined);
      warn(
        "Access changed. Refresh suggestions and check the shortlist and team availability.",
      );
    } finally {
      pending(false);
    }
  }
  return (
    <details
      className="salesDay salesDetail researchKeys"
      onToggle={(e) => {
        if (e.currentTarget.open) void run({ kind: "list" });
        else set(undefined);
      }}
    >
      <summary>Research suggestions &amp; local tools</summary>
      <p>
        Give a trusted local tool access to one shortlisted business for ten
        minutes. It can read the domain, profile, role, signal, date and source
        URL and suggest one note. Only you can accept it. No email or approvals
        are shared.
      </p>
      <button
        className="btn"
        disabled={busy}
        onClick={() => run({ kind: "list" })}
      >
        Refresh suggestions
      </button>
      {message && <p role="alert">{message}</p>}
      {data && (
        <>
          {data.notes
            .filter((n) => n.state !== "Dismissed")
            .map((n) => (
              <section key={n.id}>
                <h3>
                  {n.domain} · {n.state}
                </h3>
                <small>
                  Local tool assigned to {n.name} ·{" "}
                  {new Date(n.at).toLocaleString()}
                </small>
                <blockquote>{n.text}</blockquote>
                {n.state === "Pending" && (
                  <>
                    {n.available &&
                    options.some(
                      (r) =>
                        r.domain === n.domain && r.sale.revision === n.revision,
                    ) &&
                    data.people.some((p) => p.id === n.employee) ? (
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() =>
                          run({ kind: "review", id: n.id, choice: "Accepted" })
                        }
                      >
                        Keep as internal note
                      </button>
                    ) : (
                      <p>
                        This assignment is no longer available for acceptance.
                      </p>
                    )}
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        run({ kind: "review", id: n.id, choice: "Dismissed" })
                      }
                    >
                      Dismiss
                    </button>
                  </>
                )}
              </section>
            ))}
          {data.grants.map((g) => (
            <p key={g.id}>
              {g.domain} · {g.name} · Expires{" "}
              {new Date(g.expires).toLocaleTimeString()}{" "}
              <button
                disabled={busy}
                className="btn"
                onClick={() => run({ kind: "revoke", id: g.id })}
              >
                Revoke key
              </button>
            </p>
          ))}
          {data.secret ? (
            <section>
              <p>
                Copy this key only into your trusted local tool. It will
                disappear when you refresh or close this panel.
              </p>
              <input
                aria-label="Temporary research key"
                type="password"
                autoComplete="off"
                readOnly
                value={data.secret}
                onFocus={(e) => e.target.select()}
              />
              <button
                className="btn"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(data.secret!);
                    warn("Key copied. Clear your clipboard after use.");
                  } catch {
                    warn("Select the temporary key and copy manually.");
                  }
                }}
              >
                Copy key
              </button>
              <p>
                Tool endpoint{" "}
                <code>
                  {location.origin}/api/{office}/sales-agent
                </code>
              </p>
            </section>
          ) : !options.length ? (
            <p>Shortlist a business to share its evidence.</p>
          ) : !data.people.length ? (
            <p>Choose an available researcher in Team before creating a key.</p>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const fields = new FormData(e.currentTarget);
                const r = options.find(
                  (r) => r.domain === fields.get("domain"),
                );
                if (
                  r &&
                  confirm(
                    "Share the listed evidence for " +
                      r.domain +
                      " with the holder of this key for ten minutes?",
                  )
                )
                  void run({
                    kind: "grant",
                    domain: r.domain,
                    revision: r.sale.revision,
                    employee: fields.get("employee"),
                  });
              }}
            >
              <label>
                Shortlisted business
                <select name="domain" required defaultValue="">
                  <option value="">Choose business</option>
                  {options.map((r) => (
                    <option
                      key={r.domain}
                      disabled={data.grants.some((g) => g.domain === r.domain)}
                    >
                      {r.domain}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Assigned researcher
                <select name="employee" required defaultValue="">
                  <option value="">Choose researcher</option>
                  {data.people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <button disabled={busy} className="btn">
                Create temporary key
              </button>
            </form>
          )}
        </>
      )}
    </details>
  );
}
