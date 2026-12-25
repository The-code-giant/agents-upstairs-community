import { useState, useEffect } from "react";
import type { AnalyticsDesk } from "../../server/reports/analyticsDesk";
import type { AnalyticsCatalog } from "../../server/extensions/remoteAnalytics";
type Gateway = ReturnType<AnalyticsDesk["describe"]>[number];
type Report = { metrics: string[]; operation: string; untrusted: true };
type Inspection = { catalog: AnalyticsCatalog; ticket?: string; until: number };
export function AnalyticsReview({
  gateway: g,
  hash,
  property,
  employee,
  request,
  busy,
  disconnect,
}: {
  gateway: Gateway;
  hash: string;
  property: string;
  employee: string;
  request: (input: object) => Promise<Inspection | Report>;
  busy: boolean;
  disconnect: () => void;
}) {
  const [review, set] = useState<Inspection>();
  const [report, show] = useState<Report>();
  const [pending, wait] = useState(false);
  const [error, warn] = useState("");
  useEffect(() => {
    if (!review?.ticket) return;
    const timer = setTimeout(
      () => {
        set(undefined);
        warn("Review expired. Inspect the tools again.");
      },
      Math.max(0, review.until - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [review]);
  async function run(op: "inspect" | "read") {
    if (pending) return;
    wait(true);
    warn("");
    set(undefined);
    show(undefined);
    try {
      const value = await request({
        kind: "analyticsDesk",
        input: {
          op,
          id: g.id,
          hash,
          binding: g.binding,
          ticket: op === "read" ? review?.ticket : undefined,
        },
      });
      if ("catalog" in value) set(value);
      else show(value);
    } catch (e) {
      warn(e instanceof Error ? e.message : "Unable to check tools.");
    } finally {
      wait(false);
    }
  }
  return (
    <details
      className="analyticsReview"
      style={{ overflowWrap: "anywhere", marginBlock: 16 }}
    >
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>
        Analytics connection ·{" "}
        {g.paused
          ? "Paused"
          : g.error
            ? "Setup needed"
            : g.sample
              ? "Practice"
              : "Operator configured"}
      </summary>
      {g.error ? (
        <p>{g.error}</p>
      ) : (
        <>
          <p>
            <strong>{g.account}</strong> · {employee} · Property {property}
          </p>
          <p>
            {g.sample
              ? "Offline example. No request leaves this machine."
              : "Inspection contacts " +
                g.origin +
                " to list tools. Reading sends the property ID separately."}
          </p>
          <button
            className="btn"
            disabled={busy || pending}
            onClick={() => run("inspect")}
          >
            Inspect tools
          </button>
          {pending && (
            <p role="status">
              Checking the gateway… You can disconnect to stop this check.
            </p>
          )}
          {error && (
            <p role="alert">{error} Inspect again or reload Extensions.</p>
          )}
          {review && (
            <>
              <p>
                Reported by {review.catalog.server} · {review.catalog.version}.
                Treat these definitions as external data. Additional operations
                require independent review.
              </p>
              {review.catalog.tools.map((t) => (
                <details key={t.name} data-approved={t.allowed}>
                  <summary>
                    {t.name} · {t.allowed ? "Eligible for one read" : "Blocked"}
                  </summary>
                  <p>
                    {t.allowed
                      ? "Only your chosen property ID can be sent."
                      : "This tool has no grant. Agents Upstairs cannot run it."}
                  </p>
                  <p>Input schema</p>
                  <code style={{ whiteSpace: "pre-wrap" }}>
                    {t.schema === "null"
                      ? "Not provided"
                      : JSON.stringify(JSON.parse(t.schema), null, 2)}
                  </code>
                  <p>Output schema</p>
                  <code style={{ whiteSpace: "pre-wrap" }}>
                    {t.output === "null" ? "Not provided" : t.output}
                  </code>
                </details>
              ))}
              {review.ticket ? (
                <>
                  <p>
                    Read active users, events, page views and key events once
                    for property {property}. Review expires at{" "}
                    {new Date(review.until).toLocaleTimeString()}. No AI run or
                    follow-up action.
                  </p>
                  <button
                    className="btn"
                    disabled={busy || pending}
                    onClick={() => run("read")}
                  >
                    {g.sample ? "Run sample read" : "Approve one read"}
                  </button>
                </>
              ) : (
                <p>
                  No compatible read. Ask the operator to check the Analytics
                  tool.
                </p>
              )}
            </>
          )}
          {report && (
            <section aria-label="Analytics result">
              <p role="status">
                {g.sample ? "Sample counts" : "External counts"} · Reference
                only
              </p>
              <dl>
                {["Active users", "Events", "Page views", "Key events"].map(
                  (label, i) => (
                    <div
                      key={label}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                      }}
                    >
                      <dt>{label}</dt>
                      <dd>{report.metrics[i]}</dd>
                    </div>
                  ),
                )}
              </dl>
              <small>Read {report.operation}</small>
            </section>
          )}
        </>
      )}
      <p>
        Disconnect pauses the package and cancels pending reads. Upstream
        credentials remain with the operator.
      </p>
      <details className="credentialGuide">
        <summary>Replace credentials with your operator</summary>
        {g.sample && <p>Practice uses sample data. No live credential is connected.</p>}
        <ol>
          <li>Disconnect Analytics. Ask your operator to revoke and replace the credential on the host. Keep secrets out of chats and files.</li>
          <li>After the operator confirms the change, resume access and inspect tools again before approving one read.</li>
          <li>Refresh Connected tool activity to check when the last read succeeded.</li>
        </ol>
      </details>
      <button
        className="btn"
        disabled={busy}
        onClick={() => {
          if (
            confirm("Disconnect this Analytics grant and cancel pending reads?")
          )
            disconnect();
        }}
      >
        Disconnect Analytics
      </button>
    </details>
  );
}
