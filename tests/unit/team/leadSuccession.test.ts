import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { Lab } from "../../../server/lab.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Runner } from "../../../server/runtime/runner.ts";

const office = "studio";
const manager = "studio-manager";
const department = "Editorial";

async function setup(t: import("node:test").TestContext) {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const runner = new Runner(lab);
  const service = new OfficeService(new Conversations(runner));
  const base = service.view(office).seats;
  const seat = (name: string, lead: string, group = department) => ({
    name,
    specialty: "Writing",
    department: group,
    lead,
  });
  await service.act(office, {
    kind: "structure",
    base,
    seats: [
      ...base,
      seat("Alex", "Office manager"),
      seat("Blair", "Office manager"),
      seat("Casey", "Alex"),
      seat("Drew", "Casey"),
      seat("Emery", "Office manager", "Operations"),
      seat("Finley", "Office manager"),
    ],
  });
  const person = (name: string) => {
    const employee = service.view(office).people.find((p) => p.name === name);
    assert.ok(employee);
    return employee.id;
  };
  const outgoing = person("Alex");
  const successor = person("Blair");
  const report = person("Casey");
  const writer = person("Drew");
  const outsider = person("Emery");
  const heldPeer = person("Finley");
  runner.holds.change("employee:" + JSON.stringify([office, heldPeer]), true, 0);
  await service.act(office, {
    kind: "departmentLead",
    department,
    person: outgoing,
    revision: 0,
  });
  return { lab, service, outgoing, successor, report, writer, outsider };
}

test("department lead succession preserves scoped recall and pauses an indirect writer's work for handoff", async (t) => {
  const { lab, service, outgoing, successor, report, writer, outsider } =
    await setup(t);
  const privateNote = "Marigold typography personal drafting reference";
  const sharedNote = "Marigold typography editorial review guidance";
  const personal = service.notes.edit(office, {
    scope: "person",
    target: outgoing,
    text: privateNote,
  });
  const shared = service.notes.edit(office, {
    scope: "department",
    target: department,
    text: sharedNote,
  });
  const recall = (desk: OfficeService, id: string) =>
    desk.notes.recall(office, id, "Marigold typography").map((note) => note.reference);
  assert.deepEqual(new Set(recall(service, outgoing)), new Set([personal, shared]));
  assert.deepEqual(recall(service, successor), [shared]);
  assert.deepEqual(recall(service, outsider), []);

  const id = randomUUID();
  service.start(office, {
    id,
    goal: "Write the editorial guide",
    employee: writer,
    limit: 8,
    due: "",
    recall: false,
  });
  const [project] = service.list(office);
  assert.equal(project.id, id);
  assert.equal(project.actor, writer);
  assert.deepEqual(project.tickets[0].reviewRoute, [report, outgoing, manager]);
  assert.ok(!project.tickets[0].reviewers?.includes(outgoing));

  const stale = service.departure(office, outgoing);
  assert.deepEqual(stale.reports, ["Casey"]);
  assert.deepEqual(stale.successors, [{ id: successor, name: "Blair" }]);
  assert.deepEqual(stale.projects.map((item) => item.id), [id]);

  const seats = structuredClone(service.view(office).seats);
  await service.act(office, {
    kind: "departmentLead",
    department,
    person: successor,
    revision: 1,
  });
  assert.deepEqual(service.view(office).seats, seats);
  assert.deepEqual(new Set(recall(service, outgoing)), new Set([personal, shared]));
  assert.deepEqual(recall(service, successor), [shared]);
  assert.deepEqual(recall(service, outsider), []);
  assert.throws(() => service.retire(office, outgoing, stale.digest, successor), /changed/i);

  const fresh = service.departure(office, outgoing);
  assert.notEqual(fresh.digest, stale.digest);
  const before = service.view(office);
  for (const invalid of [report, writer, outsider]) {
    assert.throws(() => service.retire(office, outgoing, fresh.digest, invalid));
    assert.deepEqual(service.view(office).seats, before.seats);
    assert.deepEqual(service.view(office).departmentLeads, before.departmentLeads);
    assert.deepEqual(service.list(office), [project]);
    assert.equal(service.departure(office, outgoing).digest, fresh.digest);
  }
  assert.throws(() => service.departure(office, manager));
  assert.throws(() => service.retire(office, manager, fresh.digest, successor));
  service.retire(office, outgoing, fresh.digest, successor);

  const restarted = new OfficeService(new Conversations(new Runner(lab)));
  assert.deepEqual(restarted.view(office).departmentLeads[department], {
    person: successor,
    revision: 2,
  });
  assert.equal(restarted.supervisor(office, report), successor);
  assert.equal(restarted.supervisor(office, writer), report);
  assert.equal(restarted.supervisor(office, successor), manager);
  assert.equal(restarted.supervisor(office, outsider), manager);
  assert.deepEqual(restarted.reviewRoute(office, writer, manager), [report, successor, manager]);
  assert.deepEqual(recall(restarted, outgoing), []);
  assert.deepEqual(recall(restarted, successor), [shared]);
  assert.deepEqual(recall(restarted, writer), [shared]);
  assert.deepEqual(recall(restarted, outsider), []);

  const [paused] = restarted.list(office);
  assert.equal(paused.id, id);
  assert.equal(paused.state, "Needs input");
  assert.equal(paused.handoffRequired, true);
  assert.ok(paused.revision > project.revision);
  assert.equal(paused.tickets[0].employee, writer);
  assert.equal(paused.used, project.used);
  restarted.change(office, {
    id,
    revision: paused.revision,
    op: "delegate",
    employee: writer,
    text: "Continue under the new review chain.",
  });
  const [resumed] = restarted.list(office);
  assert.equal(resumed.state, "Assigned");
  assert.ok(!resumed.handoffRequired);
  assert.deepEqual(resumed.tickets[0].reviewRoute, [report, successor, manager]);
  assert.equal(resumed.used, project.used);
  assert.doesNotMatch(JSON.stringify(restarted.context(office, resumed)), /personal drafting reference/);
});

test("departure without a named successor sends direct reports to the office manager", async (t) => {
  const { service, outgoing, report, writer } = await setup(t);
  const preview = service.departure(office, outgoing);
  service.retire(office, outgoing, preview.digest);
  assert.equal(service.supervisor(office, report), manager);
  assert.equal(service.supervisor(office, writer), report);
  assert.equal(service.view(office).departmentLeads[department].person, "");
});
