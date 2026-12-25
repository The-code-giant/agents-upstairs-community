import { monthlyCounts } from "./monthlyEvidence";
import { reportPeriod } from "./reportPeriod";

// This view only derives from the exact locally selected lines, never the file name.
export function ReportPreview({
  text,
  month,
}: {
  text: string;
  month: string;
}) {
  const counts = reportPeriod(text, month)
    ? monthlyCounts(text.replace(/^\s*month\s*:\s*\d{4}-\d\d\s*$/im, ""))
    : undefined;
  const chart = counts?.values.at(-1)?.month === month ? counts : undefined;
  const peak = Math.max(1, ...(chart?.values.map((row) => row.count) ?? []));
  return (
    <div className="localPreview">
      <strong>Preview</strong>
      {chart && (
        <figure aria-label="Local monthly comparison">
          <figcaption>{chart.metric}</figcaption>
          {chart.values.map((row) => (
            <div key={row.month}>
              <time dateTime={row.month}>{row.month}</time>
              <span aria-hidden="true">
                <i style={{ width: (100 * row.count) / peak + "%" }} />
              </span>
              <b>{row.count.toLocaleString()}</b>
            </div>
          ))}
        </figure>
      )}
      <pre tabIndex={0} aria-label="Exact selected lines">
        {text}
      </pre>
    </div>
  );
}
