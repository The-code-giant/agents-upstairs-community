import { useState } from "react";
import { BadgeCheck, CircleHelp, ShieldCheck } from "lucide-react";
import type { ContactStatus } from "../../plugins/prospects/contactEvidence";
export function ContactReview({
  data,
  busy,
  save,
}: {
  data: ContactStatus;
  busy: boolean;
  save: (token: string | null) => Promise<boolean>;
}) {
  const [error, warn] = useState(false);
  const [confirm, choose] = useState<string | null | undefined>();
  async function submit(token: string | null) {
    warn(false);
    if (await save(token)) choose(undefined);
    else warn(true);
  }
  return (
    <section className="contactReview" aria-label="Contact review">
      <header>
        <ShieldCheck size={20} />
        <strong>Contact review</strong>
        <small>{data.sample ? "Offline sample" : "Host records"}</small>
      </header>
      <p>
        Choose one decision maker for internal review. No email will be sent.
      </p>
      {data.needsReview && (
        <p role="status">
          Previous approval no longer applies. Check the evidence again.
        </p>
      )}
      {data.hold ? (
        <p>{data.hold}</p>
      ) : !data.choices.length ? (
        <p>
          No records for this business. Ask your host for a dated team source
          and an address check.
        </p>
      ) : (
        data.choices.map((x, i) => {
          const approved = x.token && x.token === data.approved;
          const token = approved ? null : x.token;
          return (
            <section className="personCheck" key={i} data-approved={!!approved}>
              <strong>{x.name}</strong> · {x.role}
              <small>
                {x.basis === "confirmed" ? "Role source" : "Possible role"} ·{" "}
                {x.observed ?? "Date unknown"}
              </small>
              {x.source && <small>{x.source}</small>}
              <p>{x.email ?? "Address unknown"}</p>
              <small>
                {x.check
                  ? x.check.provider +
                    " · " +
                    x.check.result +
                    " · " +
                    x.check.date +
                    " · " +
                    x.check.reference
                  : "No provider check"}
              </small>
              <div className="checkOutcome">
                {x.reason ? <CircleHelp size={17} /> : <BadgeCheck size={17} />}
                {x.reason ||
                  (approved
                    ? "Approved for internal review"
                    : "Both checks within 30 days")}
              </div>
              {x.token &&
                (confirm === token ? (
                  <div className="salesChoices">
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() => submit(token)}
                    >
                      {approved
                        ? "Confirm removal"
                        : data.approved
                          ? "Replace approved contact"
                          : "Confirm contact"}
                    </button>
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() => choose(undefined)}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => choose(token)}
                  >
                    {approved ? "Remove approval" : "Select " + x.name}
                  </button>
                ))}
            </section>
          );
        })
      )}
      {error && (
        <p role="alert">
          Couldn’t save. Reload Sales to check the latest evidence.
        </p>
      )}
    </section>
  );
}
