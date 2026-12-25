import { useState } from "react";
import type { practice } from "../../plugins/sales/agency";
import type { Office } from "../contracts";
import { api } from "../api";
import "./agency.css";
const labels: Record<string, string> = {
  Inquiry: "Shortlist",
  Pass: "Pass",
  Discovery: "Book discovery",
  Proposal: "Prepare proposal",
  Contract: "Review contract",
  Won: "Mark won",
  Lost: "Mark lost",
  Delivery: "Start delivery",
};
export function AgencyPractice({ office }: { office: Office }) {
  const [data, set] = useState<ReturnType<typeof practice>>();
  const [busy, pending] = useState(false);
  const [err, warn] = useState("");
  const [selected, pick] = useState("");
  async function request(action: string, fields: object = {}) {
    pending(true);
    warn("");
    try {
      const res = await api("/api/" + office + "/prospects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "practice", action, ...fields }),
      });
      if (!res.ok) throw Error();
      set(await res.json());
    } catch {
      warn(
        "Practice changed or access is unavailable. Reload before continuing.",
      );
    } finally {
      pending(false);
    }
  }
  const current =
    data?.rows.find((x) => x.evidence.domain === selected) ?? data?.rows[0];
  return (
    <details
      className="agencyPractice"
      onToggle={(e) => {
        if (e.currentTarget.open && !data && !busy) void request("open");
      }}
    >
      <summary>Practice with sample leads</summary>
      <p>
        Agency simulation · Fictional records stay separate. No email, calendar
        bookings or live conversions.
      </p>
      {err && (
        <p role="alert">
          {err}{" "}
          <button
            className="btn"
            disabled={busy}
            onClick={() => request("open")}
          >
            Reload practice
          </button>
        </p>
      )}
      {busy && <small role="status">Loading practice…</small>}
      {data && !current && (
        <button
          className="btn"
          disabled={busy || !!err}
          onClick={() => request("start")}
        >
          Load 10 sample leads
        </button>
      )}
      {data && current && (
        <>
          <p>{current.evidence.profile}</p>
          <div className="practiceStats" role="status">
            <span>
              <strong>
                {data.shortlisted} / {data.rows.length}
              </strong>
              Shortlisted
            </span>
            <span>
              <strong>{data.meetings}</strong>Meetings booked
            </span>
            <span>
              <strong>
                {data.value === null
                  ? "Unknown"
                  : "$" + data.value.toLocaleString("en-CA")}
              </strong>
              Qualified estimate · CAD{" "}
              {data.unknown > 0 && " · " + data.unknown + " unknown"}
            </span>
          </div>
          <div className="practiceSplit">
            <div className="practiceList" aria-label="Sample businesses">
              {data.rows.map((row) => (
                <button
                  key={row.name}
                  disabled={busy}
                  aria-pressed={row === current}
                  onClick={() => pick(row.evidence.domain)}
                >
                  {row.name}
                  <small>
                    {row.stage === "Review" ? row.reason : row.stage}
                  </small>
                </button>
              ))}
            </div>
            <div
              className="practiceRecord"
              key={current.evidence.domain + data.revision}
            >
              <small>Sample · {current.stage}</small>
              <h3>{current.name}</h3>
              <p>
                {current.evidence.signal} · {current.evidence.observed}
              </p>
              <p>
                {current.evidence.role} ·{" "}
                {current.evidence.verified ? "Role verified" : "Verify role"}
              </p>
              <small>Original source · {current.evidence.source}</small>
              <p>
                History · {current.evidence.history} ·{" "}
                {current.consent ? "Consent recorded" : "Consent missing"}
              </p>
              {current.stage === "Review" && <strong>{current.reason}</strong>}
              {current.estimate !== undefined && (
                <p>
                  Estimated value · CAD{" "}
                  {current.estimate.toLocaleString("en-CA")}
                </p>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const next = (
                    (e.nativeEvent as SubmitEvent)
                      .submitter as HTMLButtonElement
                  )?.value;
                  if (!next || busy || err) return;
                  const value = new FormData(e.currentTarget).get("estimate");
                  void request("move", {
                    domain: current.evidence.domain,
                    revision: data.revision,
                    next,
                    estimate:
                      next === "Proposal" && value ? Number(value) : undefined,
                  });
                }}
              >
                {current.stage === "Discovery" && (
                  <label>
                    Estimated value in CAD (optional)
                    <input
                      name="estimate"
                      type="number"
                      min="0"
                      max="10000000"
                      step="1"
                      placeholder="Unknown"
                    />
                  </label>
                )}
                <div className="actions">
                  {current.options.map((option) => (
                    <button
                      key={option}
                      disabled={busy || !!err}
                      className={
                        ["Lost", "Pass"].includes(option) ? "btn" : "primary"
                      }
                      value={option}
                    >
                      {labels[option]}
                    </button>
                  ))}
                </div>
              </form>
            </div>
          </div>
        </>
      )}
    </details>
  );
}
