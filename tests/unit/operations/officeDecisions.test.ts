import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { OfficeService } from "../../../server/operations/officeService";
import { Conversations } from "../../../server/conversation/conversations";
import { officeDecision, officeAssignments } from "../../../src/operations/officeDecisions";
test("the office resolves one decision per open project without exposing an answer through blocked routes", () => {
  const lab = new Lab(":memory:");
  try {
    const desk = new OfficeService(new Conversations(new Runner(lab)));
    const id = randomUUID();
    desk.start("studio", {
      id,
      goal: "Check seasonal orders",
      employee: "studio-researcher",
      due: "",
      limit: 4,
      recall: false,
    });
    const p = desk.list("studio")[0];
    const active = () => true;
    const initial = desk.view("studio").projects[0];
    assert.equal(officeDecision(initial, active), undefined);
    desk.askOwner("studio", p, "Internal marker?");
    desk.save("studio", p);
    const view = desk.view("studio");
    const item = view.projects[0];
    assert.equal(officeDecision(item, active)?.destination, "focus");
    assert.equal(
      officeDecision(item, (person) => person === p.manager)?.destination,
      "work",
    );
    assert.equal(officeAssignments(view, true)[0].request, undefined);
    assert.equal(officeAssignments(view, true)[0].question, undefined);
    const blocked = { ...item, memory: { ...item.memory, stale: true } };
    const rows = officeAssignments({ ...view, projects: [blocked] }, false);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].workReason, "Check saved notes");
    assert(!JSON.stringify(rows).includes("Internal marker"));
    const limited = {
      ...initial,
      ongoing: {} as NonNullable<typeof initial.ongoing>,
      state: "Needs input" as const,
      reason: "The remaining runs cannot cover drafting and the required reviews.",
      used: 3,
    };
    const assignment = officeAssignments({ ...view, projects: [limited] }, false)[0];
    assert.equal(assignment.workReason, "Check paused assignment");
    assert.equal(assignment.person, limited.manager);
    assert.equal(assignment.assignment.reason, limited.reason);
    assert.equal(assignment.assignment.questionId, undefined);
    assert.equal(assignment.assignment.used, 3);
    assert.equal(assignment.assignment.limit, 4);
    assert.equal(
      officeDecision({ ...blocked, recoveryHeld: true }, active)?.label,
      "Check recovery hold",
    );
    assert.equal(
      officeDecision({ ...item, checkpointWaiting: true }, active)?.destination,
      "work",
    );
    assert.equal(
      officeDecision({ ...item, handoffRequired: true }, active)?.person,
      item.manager,
    );
    assert.equal(
      officeDecision({ ...initial, state: "Ready" }, active)?.label,
      "Review result",
    );
    assert.equal(
      officeDecision({ ...initial, state: "Review" }, active),
      undefined,
    );
    for (const state of ["Complete", "Canceled"] as const)
      assert.equal(officeDecision({ ...blocked, state }, active), undefined);
  } finally {
    lab.db.close();
  }
});
