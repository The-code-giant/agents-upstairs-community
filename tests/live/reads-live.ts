import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { Lab } from "../../server/lab";
import { Runner } from "../../server/runtime/runner";
import { OfficeService } from "../../server/operations/officeService";
import { Conversations } from "../../server/conversation/conversations";
import { invoke } from "../../server/runtime/cli";
if (!process.argv.includes("--use-subscription"))
  throw Error("Explicit subscription approval required.");
const db = new Lab(":memory:");
try {
  let active = 0,
    peak = 0,
    count = 0;
  const runner = new Runner(
    db,
    async (...args) => {
      if (++count > 4) throw Error("No extra calls");
      peak = Math.max(peak, ++active);
      try {
        return await invoke(...args);
      } finally {
        active--;
      }
    },
    4,
    120000,
  );
  const hire = (name: string) =>
    runner.team
      .apply("studio", {
        kind: "ownerHire",
        role: "Researcher",
        name,
        specialty: "Reference analysis",
      })
      .employees.at(-1)!.id;
  const desk = new OfficeService(new Conversations(runner));
  desk.start("studio", {
    id: randomUUID(),
    employee: "studio-researcher",
    goal: "Write a one-sentence internal summary stating the exact pickup day and price for this fictional bakery. Use only the reference and report any disagreement.",
    attachment: "Bakery counter notice. Friday pickup. Each cake costs 23 CAD.",
    reads: [
      { employee: hire("Amir"), question: "What pickup day is specified?" },
      {
        employee: hire("Jess"),
        question: "What is the price per cake and currency?",
      },
    ],
    limit: 4,
    due: "",
    recall: false,
  });
  await desk.resume();
  const p = desk.view("studio").projects[0];
  console.log(
    "Peak concurrent CLI invocations",
    peak,
    "calls",
    count,
    "project",
    p.state,
    "receipts",
    p.receipts?.map((x) => [x.stage, x.result, x.tokens]),
  );
  assert.equal(peak, 2);
  assert.equal(p.used, 4);
  assert.match(p.reads![0].result!, /Friday/i);
  assert.match(p.reads![1].result!, /23/);
  assert.match(p.tickets[0].output!, /Friday/i);
  assert.match(p.tickets[0].output!, /23/);
  assert.equal(p.state, "Ready");
  assert(!p.approval);
  console.log("Owner acceptance pending by design");
} finally {
  db.db.close();
}
