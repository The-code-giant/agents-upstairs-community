import type { Page } from "playwright-core";
type Axe = typeof import("axe-core");
export async function auditWork(
  page: Page,
  width: number,
  label: string,
  failures: string[],
) {
  const issues = await page.evaluate(async () => {
    const result = await (window as typeof window & { axe: Axe }).axe.run(
      document,
      {
        runOnly: {
          type: "tag",
          values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
        },
      },
    );
    return result.violations.map((v) => [
      v.id,
      v.nodes.slice(0, 3).map((n) => [n.target, n.failureSummary]),
    ]);
  });
  if (issues.length) failures.push(JSON.stringify([width, label, issues]));
}
