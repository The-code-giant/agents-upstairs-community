import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Host } from "../../../server/operations/workflows.ts";
import assert from "node:assert/strict";
import test from "node:test";

const request = {
  kind: "plan",
  generation: "manager",
  objective: "Review inventory stock and reorder demand",
};
async function review(host: Host, office: "studio" | "cloud" = "studio") {
  const plan = await host.handle(office, request);
  assert.ok("staffingReview" in plan && plan.temporary);
  assert.equal(plan.temporary.expires, 0);
  return {
    ...request,
    kind: "queue",
    confirm: true,
    digest: plan.id,
    reviewTicket: plan.staffingReview.ticket,
  };
}
test("one-job approval is scoped to one preview, host, office, goal and ten minutes", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let time = Date.now(),
    prompts = 0;
  const runner = new Runner(lab, async () => {
    throw Error("unexpected run");
  });
  const host = new Host(
    runner,
    () => false,
    async () => {
      prompts++;
      return false;
    },
    () => time,
  );
  for (const o of ["studio", "cloud"] as const)
    host.manager.temps.configure(o, { limit: 1, hours: 4, revision: 0 });
  const queue = await review(host);
  const other = await review(host, "cloud");
  await assert.rejects(
    host.handle("cloud", { ...other, reviewTicket: queue.reviewTicket }),
    /expired/,
  );
  await assert.rejects(
    host.handle("studio", { ...queue, reviewTicket: undefined }),
    /expired/,
  );
  await assert.rejects(
    new Host(runner, () => false).handle("studio", queue),
    /expired/,
  );
  await assert.rejects(
    host.handle("studio", { ...queue, objective: "Another stock review" }),
    /expired/,
  );
  time += 600000;
  await assert.rejects(host.handle("studio", queue), /expired/);
  assert.equal(prompts, 0);
  const declined = await review(host);
  await assert.rejects(host.handle("studio", declined), /approved/);
  await assert.rejects(host.handle("studio", declined), /expired/);
  assert.equal(prompts, 1);
  assert.equal(
    host.view("studio").missions.length + host.view("cloud").missions.length,
    0,
  );
});
test("one-job confirmation consumes before waiting and rechecks expiry and policy after waiting", async (t) => {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  let time = Date.now();
  const runner = new Runner(lab, async () => {
    throw Error("unexpected run");
  });
  let approve!: (value: boolean) => void;
  const pending = new Promise<boolean>((resolve) => {
    approve = resolve;
  });
  const host = new Host(
    runner,
    () => false,
    () => pending,
    () => time,
  );
  host.manager.temps.configure("studio", { limit: 1, hours: 4, revision: 0 });
  const queue = await review(host);
  const first = host.handle("studio", queue);
  await assert.rejects(host.handle("studio", queue), /expired/);
  time += 600000;
  approve(true);
  await assert.rejects(first, /approved/);
  const next = await review(host);
  const changed = host.handle("studio", next);
  host.manager.temps.configure("studio", { limit: 1, hours: 1, revision: 1 });
  await assert.rejects(changed, /changed/);
  assert.equal(host.view("studio").missions.length, 0);
});
