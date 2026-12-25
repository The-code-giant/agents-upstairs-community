import { test } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { Supervisor } from "../../../server/team/supervisor";
import { Registry, catalog } from "../../../server/extensions/extensions";
import { buildPlan } from "../../../server/operations/objectives";
import { randomUUID } from "node:crypto";
import { serve } from "../../../server/http";
const office = "studio",
  employee = "studio-researcher";
test("only relevant approved bodies enter direct and delegated work, even after reopening", () => {
  const lab = new Lab(":memory:"),
    server = serve(lab),
    runner = new Runner(lab);
  try {
    const reg = new Registry(lab.db, runner.team);
    const install = (id: string, title: string, skill: string) =>
      reg.apply(office, {
        kind: "install",
        employee,
        spec: { ...catalog[0], id, title, skill },
      });
    for (let i = 0; i < 10; i++)
      install(
        "aaa-unrelated-" + i,
        "Draft a report about bananas",
        "Canary irrelevant mango " + i,
      );
    install("zzz-mango", "Mango harvest", "Selected fruit marker");
    const options = {
      goal: "Draft a mango report",
      skills: true,
      employee,
      approved: false,
      recall: false,
    };
    const direct = buildPlan(runner, office, options);
    assert.match(direct.prompt, /Selected fruit marker/);
    assert.doesNotMatch(direct.prompt, /Canary irrelevant/);
    assert.equal(direct.checklistPins?.length, 1);
    assert.equal(
      buildPlan(runner, office, {
        ...options,
        goal: "Write a report about aviation",
      }).checklistPins?.length,
      0,
    );
    const items = reg.checklists(office);
    assert(!JSON.stringify(items).includes("Canary"));
    const chosen = items.find((x) => x.id === "aaa-unrelated-4")!.nonce;
    assert.match(
      buildPlan(runner, office, { ...options, checklist: chosen }).prompt,
      /Canary irrelevant mango 4/,
    );
    assert.throws(() =>
      buildPlan(runner, office, { ...options, checklist: "removed" }),
    );
    const board = new Supervisor(new Conversations(runner));
    const request = { ...options, id: randomUUID(), limit: 4, due: "" };
    board.start(office, request);
    const b = new Supervisor(new Conversations(runner));
    const p = b.list(office)[0];
    assert.deepEqual(b.context(office, p).checklists, [
      "Selected fruit marker",
    ]);
    p.tickets[0].task = "Investigate new airline routes";
    assert.deepEqual(b.context(office, p).checklists, []);
    install("aviation-check", "Airline routes", "Added after approval");
    assert.deepEqual(b.context(office, p).checklists, []);
    assert.throws(() =>
      b.start(office, { ...request, id: randomUUID(), checklist: "stale" }),
    );
    b.start(office, { ...request, id: randomUUID(), checklist: chosen });
    assert.deepEqual(b.context(office, b.list(office)[0]).checklists, [
      "Canary irrelevant mango 4",
    ]);
  } finally {
    server.close();
    lab.db.close();
  }
});

test("cap matches at two and pause on revoked project selection without launching inference", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(lab, async () => {
    calls++;
    return { status: "error" };
  });
  const registry = new Registry(lab.db, r.team);
  const board = new Supervisor(new Conversations(r));
  try {
    for (const [id, title] of [
      ["bbb-green", "Green"],
      ["aaa-green", "Green"],
      ["ccc-green", "Green apples"],
    ]) {
      registry.apply(office, {
        kind: "install",
        employee,
        spec: { ...catalog[0], id, title, skill: "Body " + id },
      });
    }
    const req = {
      goal: "Compare green apples",
      employee,
      skills: true,
      limit: 3,
      recall: false,
      due: "",
      id: randomUUID(),
    };
    assert.throws(
      () => board.start(office, { ...req, reviewedGrants: "0".repeat(64) }),
      /access changed/,
    );
    board.start(office, req);
    const project = board.list(office)[0];
    assert.deepEqual(board.context(office, project).checklists, [
      "Body ccc-green",
      "Body aaa-green",
    ]);
    const app = registry
      .list(office)
      .installed.find((a) => a.spec.id === "ccc-green")!;
    registry.apply(office, {
      kind: "suspend",
      hash: app.hash,
      id: app.spec.id,
    });
    await board.advance(office, project);
    assert.equal(project.state, "Needs input");
    assert.equal(calls, 0);
    assert.equal(project.staleSkills, true);
    board.change(office, {
      op: "continue",
      id: project.id,
      revision: project.revision,
      text: "Proceed without checklists",
    });
    const recovered = board.list(office)[0];
    assert.equal(recovered.state, "Assigned");
    assert.deepEqual(board.context(office, recovered).checklists, []);
  } finally {
    lab.db.close();
  }
});

import { grantDigest } from "../../../server/projects/projects";
import { matchChecklists } from "../../../src/extensions/checklistMatch";
test("the project fingerprint covers assignment identity at scale and matches ignore plural filler", () => {
  const items = Array.from({ length: 500 }, (_, i) => ({
    employee: "person" + i,
    nonce: String(i),
  }));
  assert.equal(grantDigest(items).length, 64);
  assert.equal(grantDigest(items), grantDigest([...items].reverse()));
  assert.notEqual(
    grantDigest(items),
    grantDigest(items.map((x) => ({ ...x, employee: "shifted" }))),
  );
  const options = [
    {
      id: "field-reports",
      employee,
      nonce: "pin",
      title: "Reports",
      version: "1",
      description: "Seasonal strawberry inventory",
    },
  ];
  assert.equal(matchChecklists(options, "Draft weekly reports").length, 0);
  assert.equal(
    matchChecklists(options, "Compare strawberry availability").length,
    1,
  );
});
