import { reviewedCounts, monthlyCounts } from "./monthlyEvidence";
import type { WorkProject } from "../projects/taskHandoff";
import "./monthlyChart.css";

const count = new Intl.NumberFormat();
const change = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumSignificantDigits: 3,
  signDisplay: "exceptZero",
});
function monthName(date: string) {
  return new Date(date + "-01T00:00:00Z").toLocaleDateString(undefined, {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
export function MonthlyChart({
  project,
  index,
}: {
  project: WorkProject;
  index: number;
}) {
  const series = reviewedCounts(project, index);
  if (!series) return null;
  const { metric, values, delta, ratio, source } = series;
  const peak = Math.max(1, ...values.map((v) => v.count));
  return (
    <figure className="monthlyChart">
      <figcaption>
        <strong>{metric}</strong>
        <span>{ratio === null ? "Zero baseline" : change.format(ratio)}</span>
      </figcaption>
      <p>
        {monthName(values[0].month)} to {monthName(values.at(-1)!.month)} ·{" "}
        {delta === 0
          ? "No change"
          : (delta > 0 ? "Up " : "Down ") + count.format(Math.abs(delta))}
      </p>
      <table aria-label={metric + " by month"}>
        <tbody>
          {values.map(({ month, count: n }) => (
            <tr key={month}>
              <th scope="row">
                <time dateTime={month}>{monthName(month)}</time>
              </th>
              <td>
                <div aria-hidden="true">
                  <i style={{ width: (n / peak) * 100 + "%" }} />
                </div>
              </td>
              <td>{count.format(n)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <small>
        {source} · Draft {project.comparisons[index].versions.length}
      </small>
    </figure>
  );
}
export function ReferenceFormat({ text }: { text: string }) {
  const valid = monthlyCounts(text);
  return (
    <details className="referenceFormat">
      <summary>
        {valid
          ? "Monthly chart available after review"
          : "How to include monthly counts"}
      </summary>
      <p>
        Use two columns with 2–12 consecutive months and whole counts. CSV,
        tab-separated text and Markdown tables work. Keep other notes in the
        brief.
      </p>
      <pre>{"Month,Visits\n2025-02,1000\n2025-03,1120"}</pre>
      <small>
        {valid
          ? valid.metric + " · " + valid.values.length + " months detected."
          : "Other references remain plain text."}
      </small>
    </details>
  );
}
