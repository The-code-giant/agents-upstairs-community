import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { unlinkSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { OfficeService } from "../../../server/operations/officeService";
import { Registry, catalog } from "../../../server/extensions/extensions";

function fixture(path = ":memory:") {
  const runner = new Runner(new Lab(path));
  const desk = new OfficeService(new Conversations(runner));
  const registry = new Registry(runner.db, runner.team);
  const office = "studio" as const;
  const at = () => desk.view(office).access;
  const original = desk.view(office);
  const hire = (requests: unknown[], role = "Researcher") =>
    desk.act(office, {
      kind: "structure",
      teamRevision: original.teamRevision,
      base: original.seats,
      seats: [
        ...original.seats,
        {
          name: "Sky",
          specialty: "Sales",
          role,
          department: "",
          lead: "Office manager",
          requests,
        },
      ],
    });
  const install = () =>
    registry.apply(office, {
      kind: "install",
      employee: "studio-researcher",
      spec: catalog[0],
    }).installed[0];
  return { runner, desk, registry, at, hire, install, office };
}
test("hire requests are separate from permission and follow live assignment, revocation and version changes", async () => {
  const { runner, desk, registry, at, hire, install, office } = fixture();
  const app = install();
  const request = { id: app.spec.id, revision: app.hash };
  await hire([request]);
  const employee = desk.view(office).people.find((p) => p.name === "Sky")!.id;
  const status = () => at().requests[0].status;
  assert.equal(status(), "Needs access");
  assert.throws(() => registry.check(office, request.id, employee));
  assert.equal(desk.view("cloud").access.requests.length, 0);
  const target = { id: request.id, hash: app.hash, employee, confirm: true };
  const grant = registry.apply(office, { ...target, kind: "share" })
    .installed[0].shares[0];
  assert.equal(status(), "Assigned");
  registry.apply(office, { ...target, kind: "unshare", nonce: grant.nonce });
  assert.equal(status(), "Needs access");
  assert.throws(() => registry.check(office, request.id, employee));
  assert.ok(registry.check(office, request.id, "studio-researcher"));
  registry.apply(office, { ...target, kind: "suspend" });
  assert.equal(status(), "Review changes");
  assert.equal(runner.db.prepare("select * from work").all().length, 0);
});
test("catalog requests need setup and stale, invalid and reviewer requests roll back the entire hire", async () => {
  const { desk, at, hire, install, office } = fixture();
  const { id, revision } = at().choices.find((c) => c.id === "intake-review")!;
  const request = { id, revision };
  await assert.rejects(hire([request], "Reviewer"));
  await assert.rejects(hire([request, request]));
  await assert.rejects(hire([{ id: "unknown", revision }]));
  install();
  await assert.rejects(hire([request]));
  assert.equal(desk.view(office).people.length, 2);
  assert.equal(at().requests.length, 0);
  const crm = at().choices.find((c) => c.id === "pipeline-summary")!;
  await hire([{ id: crm.id, revision: crm.revision }]);
  assert.equal(at().requests[0].status, "Needs installation");
});

test("uninstalled local checklist remains reviewable without restoring access on replacement", async () => {
  const { runner, desk, registry, office, hire, at } = fixture();
  const spec = { ...catalog[0], id: "local-audit" };
  const install = { kind: "install", employee: "studio-researcher", spec };
  const first = registry.apply(office, install).installed[0];
  await hire([{ id: spec.id, revision: first.hash }]);
  const employee = desk.view(office).people.find((p) => p.name === "Sky")!.id;
  registry.apply(office, {
    kind: "share",
    id: spec.id,
    hash: first.hash,
    employee,
    confirm: true,
  });
  registry.apply(office, {
    kind: "remove",
    id: spec.id,
    hash: first.hash,
    shareDigest: registry.list(office).installed[0].shareDigest,
  });
  assert.equal(at().requests[0].status, "Review changes");
  assert.equal(
    at().choices.some((c) => c.id === spec.id),
    false,
  );
  registry.apply(office, install);
  assert.equal(at().requests[0].status, "Review changes");
  assert.throws(() => registry.check(office, spec.id, employee));
  const restarted = new OfficeService(new Conversations(runner));
  assert.equal(
    restarted.view(office).access.requests[0].status,
    "Review changes",
  );
  await assert.rejects(
    restarted.act("cloud", {
      kind: "dismissRequest",
      id: spec.id,
      person: employee,
      revision: first.hash,
    }),
  );
  assert.equal(at().requests.length, 1);
});

test("pending requests survive a database reopen and disappear for ineligible employees", async () => {
  const file = join(tmpdir(), "companyos-test-" + randomUUID() + ".sqlite");
  let current = fixture(file);
  try {
    const { id, revision } = current.at().choices[0];
    await current.hire([{ id, revision }]);
    const expected = current.at().requests;
    current.runner.db.close();
    current = fixture(file);
    assert.deepEqual(current.at().requests, expected);
    const roster = current.runner.team.get("studio");
    roster.employees.find((e) => e.id === expected[0].employee)!.role =
      "Reviewer";
    current.runner.db
      .prepare("UPDATE staff_rosters SET body=? WHERE office='studio'")
      .run(JSON.stringify(roster));
    assert.equal(current.at().requests.length, 0);
    assert.throws(() =>
      current.registry.dismissRequest(
        "studio",
        expected[0].employee,
        id,
        revision,
      ),
    );
  } finally {
    current.runner.db.close();
    unlinkSync(file);
  }
});
