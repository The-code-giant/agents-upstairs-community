import { useState } from "react";
import type { Source } from "../../server/reports/metricReports";
export function MetricInput({
  source,
  busy,
  submit,
}: {
  source: Source;
  busy: boolean;
  submit: (data: object) => Promise<unknown>;
}) {
  const [result, say] = useState("");
  return (
    <details className="metricInput">
      <summary>Add a report</summary>
      <p>
        Enter monthly {source.metric.toLowerCase()}. Use a higher revision for a
        correction. An identical revision is counted once.
      </p>
      <form
        onChange={() => say("")}
        onSubmit={async (e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const input = {
            period: Number(String(data.get("period")).replace("-", "")),
            revision: Number(data.get("revision")),
            previous: Number(data.get("previous")),
            current: Number(data.get("current")),
          };
          say("");
          const response = (await submit(input)) as
            { reportResult?: string } | undefined;
          if (response)
            say(
              response.reportResult === "Duplicate"
                ? "Already received. No duplicate created."
                : response.reportResult === "Pending"
                  ? "Received. Waiting for the next eligible check."
                  : "Comparison ready for review.",
            );
        }}
      >
        <fieldset disabled={busy}>
          <label>
            Report month
            <input
              name="period"
              type="month"
              min="1900-01"
              max="9999-12"
              required
              pattern="[0-9]{4}-(0[1-9]|1[0-2])"
              placeholder="YYYY-MM"
            />
          </label>
          <label>
            Revision
            <input
              type="number"
              name="revision"
              min={1}
              max={1e10}
              required
              defaultValue="1"
            />
          </label>
          <label>
            Previous month
            <input type="number" min={0} max={1e10} required name="previous" />
          </label>
          <label>
            Current month
            <input type="number" min={0} max={1e10} required name="current" />
          </label>
          <button className="hot">Submit totals</button>
        </fieldset>
      </form>
      {result && <p role="status">{result}</p>}
    </details>
  );
}
