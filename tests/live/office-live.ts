import { Lab } from "../../server/lab.ts";
import { Runner } from "../../server/runtime/runner.ts";
import { Conversations } from "../../server/conversation/conversations.ts";
import { Supervisor } from "../../server/team/supervisor.ts";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
if (!process.argv.includes("--use-subscription"))
  throw Error("Requires explicit subscription use");
const r = new Runner(new Lab(":memory:"), undefined, 3, 120000);
const board = new Supervisor(new Conversations(r));
board.start("studio", {
  id: randomUUID(),
  employee: "",
  goal: "Draft two short questions a fictional bakery could ask customers about cake flavors. Evidence is the questions themselves. No research or action required.",
  limit: 3,
  due: "",
  recall: false,
});
for (let i = 0; i < 3; i++) {
  await board.advance("studio", board.list("studio")[0]);
  const p = board.list("studio")[0];
  console.log(
    p.state,
    p.used,
    p.reason,
    r.list("studio").jobs.at(0)?.attempts[0]?.tokens,
  );
  if (p.state === "Needs input") break;
}
const [p] = board.list("studio");
assert.equal(p.state, "Ready");
assert.match(p.tickets[0].output!, /\?/);
