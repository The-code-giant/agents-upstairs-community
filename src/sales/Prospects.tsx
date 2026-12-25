import { AgencyPractice } from "../templates/AgencyPractice";
import { SalesProfile } from "./SalesProfile";
import { SalesAccess } from "./SalesAccess";
import { SalesToday } from "./SalesToday";
import { useEffect, useRef, useState } from "react";
import type { prospects } from "../../plugins/prospects/prospects";
import type { Office } from "../contracts";
import { api } from "../api";
export function Prospects({
  office,
  plan,
  today = false,
  openSales,
  lists,
  discover,
}: {
  office: Office;
  plan: () => void;
  today?: boolean;
  discover?: () => void;
  lists?: () => void;
  openSales?: () => void;
}) {
  const [data, set] = useState<ReturnType<typeof prospects>>(),
    [message, warn] = useState("");
  const add = useRef<HTMLDetailsElement>(null);
  const [busy, pending] = useState(false),
    [notice, announce] = useState("");
  function preview(c: ReturnType<typeof prospects>["rows"][number]) {
    sessionStorage.setItem(
      "draft-" + office,
      "Research fit for " +
        c.domain +
        ". Profile: " +
        c.profile +
        ". Role: " +
        c.role +
        ". Unverified research input: " +
        c.signal +
        " (" +
        c.observed +
        ", " +
        c.source +
        "). Separate evidence and unknowns. No outreach.",
    );
    plan();
  }
  async function send(body: { kind: string; [key: string]: unknown }) {
    if (busy) return false;
    pending(true);
    announce("");
    try {
      const res = await api("/api/" + office + "/prospects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 409) {
        warn(await res.text());
        return false;
      }
      if (!res.ok) throw Error();
      set(await res.json());
      warn("");
      if (body.kind === "sales" || body.kind === "suppress")
        announce("Updated " + body.domain + ".");
      if (body.kind === "assess") announce("Assessment saved.");
      return true;
    } catch {
      warn(
        body.kind === "sales"
          ? "Check the date, record ID and campaign. Reload to check whether this record changed."
          : "Check the source URL and fields. A domain can only be recorded once per workspace.",
      );
      return false;
    } finally {
      pending(false);
    }
  }
  useEffect(() => {
    void send({ kind: "read" });
  }, [office]);
  return (
    <section className="panel">
      <div className="top salesHeader">
        <h2>{today ? "Sales desk" : "Prospect research"}</h2>
        {discover && data?.enabled && (
          <button className="btn" onClick={discover}>
            Find businesses
          </button>
        )}
        {lists && (
          <button className="btn" onClick={lists}>
            Manage lists
          </button>
        )}
        {openSales && (
          <button className="btn" onClick={openSales}>
            Open Sales
          </button>
        )}
        {data && (
          <button
            className="btn"
            disabled={busy}
            onClick={() => send({ kind: data.enabled ? "disable" : "enable" })}
          >
            {data.enabled ? "Disable research" : "Enable research"}
          </button>
        )}
      </div>
      <article>
        <p>
          Check customer fit, recent evidence and prior contact locally. Website
          reads require your confirmation. No CRM sync or email. Disabling
          retains your records.
        </p>
        {message && <p role="alert">{message}</p>}
        {notice && <p role="status">{notice}</p>}
        {!data && busy && <p role="status">Loading research…</p>}
        {today && data && !data.enabled && (
          <p>
            Enable research to review prospects, record replies and measure
            campaign outcomes. Existing records stay private to this office.
          </p>
        )}
        {data?.enabled && (
          <>
            {today && (
              <SalesProfile
                key={office}
                office={office}
                useAudience={(value) => {
                  const form = add.current;
                  const field = form?.querySelector<HTMLInputElement>(
                    'input[name="profile"]',
                  );
                  if (
                    !form ||
                    !field ||
                    (field.value &&
                      field.value !== value &&
                      !confirm(
                        "Replace the current customer profile in the assessment?",
                      ))
                  )
                    return;
                  form.open = true;
                  field.value = value;
                  field.focus();
                }}
              />
            )}
            {today && <SalesAccess office={office} rows={data.rows} />}
            {today ? (
              <SalesToday
                office={office}
                busy={busy}
                rows={data.rows}
                send={send}
                plan={preview}
                add={() => {
                  if (add.current) {
                    add.current.open = true;
                    add.current.querySelector("input")?.focus();
                  }
                }}
              />
            ) : (
              <AgencyPractice office={office} />
            )}
            <details ref={add} className="assessBusiness">
              <summary>Assess a prospect</summary>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const form = e.currentTarget;
                  const fd = new FormData(form);
                  if (
                    await send({
                      kind: "assess",
                      candidate: {
                        ...Object.fromEntries(fd),
                        verified: fd.has("verified"),
                        matches: fd.has("matches"),
                      },
                    })
                  )
                    form.reset();
                }}
              >
                {Object.entries({
                  domain: "Business domain",
                  profile: "Ideal customer profile",
                  signal: "Recent signal",
                  role: "Contact role",
                  source: "Public HTTPS source",
                  observed: "Signal date",
                }).map(([k, title]) => (
                  <label key={k}>
                    {title}
                    <input
                      name={k}
                      type={
                        k === "observed"
                          ? "date"
                          : k === "source"
                            ? "url"
                            : "text"
                      }
                      required
                      maxLength={k === "source" ? 240 : 160}
                    />
                  </label>
                ))}
                <label>
                  Contact history
                  <select name="history">
                    <option value="unknown">Unknown</option>
                    <option value="clear">Checked · no prior contact</option>
                    <option value="contacted">Previously contacted</option>
                    <option value="replied">Prior reply</option>
                    <option value="suppressed">Suppressed</option>
                  </select>
                </label>
                <label className="flag">
                  <input name="verified" type="checkbox" />
                  Verified role for company research only
                </label>
                <label className="flag">
                  <input name="matches" type="checkbox" />
                  Matches profile
                </label>
                <button className="primary" disabled={busy}>
                  Save assessment
                </button>
              </form>
            </details>
            {!today &&
              data.rows.map((c) => (
                <details key={c.domain}>
                  <summary>
                    {c.domain} · {c.state}
                  </summary>
                  <p>
                    {c.signal} · {c.observed}
                  </p>
                  <p>{c.source}</p>
                  <p>
                    {c.role} · {c.profile}
                  </p>
                  {c.state === "Ready for review" &&
                    c.sale.decision !== "Pass" && (
                      <button
                        className="btn"
                        onClick={() => {
                          preview(c);
                        }}
                      >
                        Preview research goal
                      </button>
                    )}
                  {c.history !== "suppressed" && (
                    <button
                      className="btn"
                      onClick={() =>
                        send({ kind: "suppress", domain: c.domain })
                      }
                    >
                      Suppress prospect
                    </button>
                  )}
                </details>
              ))}
          </>
        )}
      </article>
    </section>
  );
}
