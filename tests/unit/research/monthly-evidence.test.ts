import { test } from "node:test";
import assert from "node:assert/strict";
import { monthlyCounts, reviewedCounts } from "../../../src/reports/monthlyEvidence";
import { Lab } from "../../../server/lab";
import { OfficeService } from "../../../server/operations/officeService";
import { Conversations } from "../../../server/conversation/conversations";
import { Runner } from "../../../server/runtime/runner";
import { randomUUID } from "node:crypto";
const table = "Month,Visits\n2025-02,1000\n2025-03,1120";
test("monthly counts require a complete unambiguous series", () => {
  assert.equal(monthlyCounts(table)?.ratio, 0.12);
  assert.equal(
    monthlyCounts("Month\tLeads\r\n2025-12\t0\r\n2026-01\t1")?.ratio,
    null,
  );
  assert.equal(
    monthlyCounts("| Month | Leads |\n|---|---:|\n|2025-01|4|\n|2025-02|0|")
      ?.ratio,
    -1,
  );
  for (const invalid of [
    table + "\nOther text",
    table + "\n2025-04,5,0",
    table.replace("2025-03", "2025-04"),
    table.replace("2025-02", "2025-03"),
    table.replace("2025-02", "2025-13"),
    "Visits rose by 12%",
    ...["", "0.1", "01", "-3", "1,000", "=2", "1e2", "1000000000000"].map((x) =>
      table.replace("1120", x),
    ),
  ]) {
    assert.equal(monthlyCounts(invalid), undefined, invalid);
  }
});
test("reviewed source, never draft numbers, supplies the chart and changed input invalidates it", async () => {
  const lab = new Lab(":memory:");
  try {
    let calls = 0;
    const desk = new OfficeService(
      new Conversations(
        new Runner(lab, async () => ({
          status: "ok",
          tokens: 1,
          text:
            ++calls === 1
              ? table.replace("1120", "9876")
              : JSON.stringify({ action: "finish", reason: "Checked" }),
        })),
      ),
    );
    desk.start("studio", {
      id: randomUUID(),
      goal: "Audit site visits",
      due: "",
      attachment: table,
      employee: "studio-researcher",
      limit: 3,
      recall: false,
    });
    const current = () => desk.view("studio").projects[0];
    assert(!reviewedCounts(current(), 0));
    await desk.resume("studio");
    const view = current();
    assert.equal(reviewedCounts(view, 0)?.delta, 120);
    assert(!reviewedCounts({ ...view, reviewDigest: undefined }, 0));
    assert(
      !reviewedCounts({ ...view, memory: { ...view.memory, stale: true } }, 0),
    );
    await desk.act("studio", {
      kind: "change",
      op: "accept",
      id: view.id,
      revision: view.revision,
      digest: view.reviewDigest,
    });
    assert.equal(current().state, "Complete");
    assert.equal(reviewedCounts(current(), 0)?.delta, 120);
    assert(!reviewedCounts({ ...current(), acceptedInternally: false }, 0));
    const [project] = desk.list("studio");
    project.attachment = table.replace("1120", "4040");
    desk.save("studio", project);
    assert(!reviewedCounts(current(), 0));
    assert.equal(calls, 2);
  } finally {
    lab.db.close();
  }
});
