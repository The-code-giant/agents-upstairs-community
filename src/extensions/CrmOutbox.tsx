import { useState } from "react";
import type { CompanyToolsView } from "../../server/extensions/companyTools";

export function CrmOutbox({
  items,
  managers,
  request,
  refresh,
}: {
  managers: CompanyToolsView["managers"];
  items: NonNullable<CompanyToolsView["outbox"]>;
  request: (input: object) => Promise<unknown>;
  refresh: () => Promise<void>;
}) {
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function act(input: object) {
    setBusy(true);
    setError("");
    try {
      await request(input);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update outbox.");
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  return (
    <section>
      <h3>Outbox</h3>
      <p>
        Outside an enabled partnership rule, review the message and eligibility
        before approving a send.
      </p>
      {!items.length && <p>No messages queued.</p>}
      {items.map((item) => (
        <article key={item.id} className="googleGrant">
          <h4>
            {item.domain} · {item.state}
            {item.followUp ? " · Follow-up" : ""}
          </h4>
          <p>
            Manager:{" "}
            {managers.find((m) => m.id === item.manager)?.name ??
              "Former manager"}
            <br />
            Sender: {item.sender ?? "Unavailable"}
            <br />
            To: {item.to}
            <br />
            Subject: {item.subject}
          </p>
          <p style={{ whiteSpace: "pre-wrap" }}>{item.body}</p>
          {item.state === "Unknown" && (
            <p role="alert">
              Gmail has not confirmed this attempt. Check status to reconcile
              it. No automatic retry will occur.
            </p>
          )}
          {item.blocked && <p role="alert">{item.blocked}</p>}
          {item.messageId && <p>Message ID: {item.messageId}</p>}
          {item.threadId && <p>Thread ID: {item.threadId}</p>}
          {item.replyChecked && (
            <p>
              {item.state === "Reply detected"
                ? "Reply detected. Automatic follow-up stopped."
                : item.state === "Bounce detected"
                  ? "Bounce detected. Automatic follow-up stopped."
                  : "No reply in this thread at the last check."}{" "}
              {new Date(item.replyChecked).toLocaleString()}
            </p>
          )}
          {item.checked && !item.replyChecked && (
            <p>Checked: {new Date(item.checked).toLocaleString()}</p>
          )}
          {item.state === "Draft" &&
            item.approval &&
            item.sender &&
            !item.blocked && (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={!!confirmed[item.approval!]}
                    onChange={(e) =>
                      setConfirmed({
                        ...confirmed,
                        [item.approval!]: e.target.checked,
                      })
                    }
                  />{" "}
                  I reviewed the recipient, permission, opt-out and prior
                  contact history.
                </label>
                <button
                  className="btn"
                  disabled={busy || !confirmed[item.approval!]}
                  onClick={() => {
                    setConfirmed({ ...confirmed, [item.approval!]: false });
                    void act({
                      op: "outbox",
                      action: "send",
                      id: item.id,
                      approval: item.approval,
                      eligible: true,
                    });
                  }}
                >
                  Approve and send
                </button>
              </>
            )}
          {(item.state === "Sent" || item.state === "Unknown") && (
            <button
              className="btn"
              disabled={busy}
              onClick={() =>
                void act({ op: "outbox", action: "check", id: item.id })
              }
            >
              Check status
            </button>
          )}
          {item.state !== "Held" && (
            <button
              className="btn"
              disabled={busy}
              onClick={() => {
                if (
                  confirm(`Permanently suppress ${item.domain} from outreach?`)
                )
                  void act({ op: "outbox", action: "hold", id: item.id });
              }}
            >
              Permanently suppress domain
            </button>
          )}
        </article>
      ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
