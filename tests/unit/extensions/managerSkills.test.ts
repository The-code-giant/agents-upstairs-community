import { RepositorySkills, sampleRepository } from "../../../server/extensions/repository";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab";
import { OfficeService } from "../../../server/operations/officeService";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { Registry, catalog } from "../../../server/extensions/extensions";
function setup(
  name = "Bea",
  task = "Summarize intake sources",
  before = async () => {},
) {
  const lab = new Lab(":memory:"),
    calls: string[] = [];
  const r = new Runner(
    lab,
    async (_, p) => {
      calls.push(p);
      await before();
      return {
        status: "ok",
        tokens: 6,
        text: JSON.stringify({
          action: "assign",
          employee: name,
          task,
          criteria: "Include source",
          reason: "Intake experience",
        }),
      };
    },
    10,
    300000,
  );
  const board = new OfficeService(new Conversations(r)),
    reg = new Registry(lab.db, r.team),
    policy = board.managerSkills();
  const employee = r.team
    .apply("studio", { kind: "ownerHire", name: "Bea", role: "Researcher" })
    .employees.at(-1)!.id;
  const request = (id = "intake-review") => ({
    op: "allow",
    id,
    employee,
    pin: reg.access("studio").choices.find((c) => c.id === id)!.revision,
    confirm: true,
  });
  const start = (managerPermission?: string) => {
    board.start("studio", {
      id: randomUUID(),
      employee: "",
      limit: 5,
      recall: false,
      due: "",
      goal: "Review the intake for errors",
      managerPermission,
    });
    return board.list("studio")[0];
  };
  const history = () =>
    lab.db
      .prepare("SELECT reason FROM manager_permission_history ORDER BY rowid")
      .all()
      .map((x) => x.reason);
  return {
    lab,
    r,
    board,
    reg,
    policy,
    employee,
    request,
    start,
    calls,
    history,
  };
}
test("explicit one-use approval installs only once across two pending projects, never for plain work", async () => {
  const { lab, board, reg, policy, employee, request, start, calls, history } =
    setup();
  try {
    assert.throws(() => policy.change("studio", request("pipeline-summary")));
    assert.throws(() =>
      policy.change("studio", { ...request(), confirm: false }),
    );
    assert.throws(() => policy.change("cloud", request()));
    policy.change("studio", request());
    assert.equal(reg.checklists("studio").length, 0);
    const token = policy.list("studio")[0].token;
    const plain = start();
    await board.advance("studio", plain);
    assert.equal(reg.checklists("studio").length, 0);
    const first = start(token),
      second = start(token);
    await board.advance("studio", first);
    assert.deepEqual(history(), ["consumed"]);
    assert.equal(policy.list("studio").length, 0);
    assert.equal(
      reg.check("studio", catalog[0].id, employee).nonce,
      first.checklist,
    );
    assert.deepEqual(board.context("studio", first).checklists, [
      catalog[0].skill,
    ]);
    assert.deepEqual(board.context("studio", plain).checklists, []);
    await board.advance("studio", second);
    assert.equal(second.state, "Needs input");
    assert.equal(reg.checklists("studio").length, 1);
    assert.equal(calls.length, 3);
    assert.throws(() => start(token));
  } finally {
    lab.db.close();
  }
});
for (const [name, task] of [
  ["Maya Chen", "Analyze intake"],
  ["Bea", "Plan the picnic"],
])
  test("no grant for " + name + " on " + task, async () => {
    const { lab, board, reg, policy, request, start } = setup(name, task);
    try {
      policy.change("studio", request());
      const p = start(policy.list("studio")[0].token);
      await board.advance("studio", p);
      assert.equal(p.state, "Needs input");
      assert.equal(reg.checklists("studio").length, 0);
      assert.equal(policy.list("studio").length, 1);
    } finally {
      lab.db.close();
    }
  });
test("withdrawal during planning remains final even if approved again", async () => {
  let withdraw = () => {};
  const { lab, board, reg, policy, request, start, history } = setup(
    undefined,
    undefined,
    async () => withdraw(),
  );
  try {
    policy.change("studio", request());
    const token = policy.list("studio")[0].token;
    const p = start(token);
    withdraw = () => {
      policy.change("studio", { op: "revoke", token });
      policy.change("studio", request());
    };
    await board.advance("studio", p);
    assert.equal(p.state, "Needs input");
    assert.deepEqual(history(), ["revoked"]);
    assert.equal(reg.checklists("studio").length, 0);
    assert.notEqual(policy.list("studio")[0].token, token);
  } finally {
    lab.db.close();
  }
});
test("local sharing rolls back with project write, replay uses saved decision, revoke and rollback never restore permission", async () => {
  const { lab, board, reg, policy, request, start, calls, employee, history } =
    setup();
  try {
    const spec = {
      ...catalog[0],
      id: "invoice-intake",
      title: "Invoice intake",
    };
    const install = reg.apply("studio", {
      kind: "install",
      employee: "studio-researcher",
      spec,
    }).installed[0];
    policy.change("studio", request(spec.id));
    const p = start(policy.list("studio")[0].token);
    lab.db.exec(
      "CREATE TRIGGER reject_save BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT,'fixture failure'); END",
    );
    await assert.rejects(board.advance("studio", p), /fixture failure/);
    assert.equal(policy.list("studio").length, 1);
    assert.deepEqual(history(), []);
    assert.throws(() => reg.check("studio", spec.id, employee));
    lab.db.exec("DROP TRIGGER reject_save");
    await board.advance("studio", board.list("studio")[0]);
    assert.equal(calls.length, 1);
    const nonce = reg.check("studio", spec.id, employee).nonce;
    reg.apply("studio", {
      kind: "unshare",
      employee,
      nonce,
      id: spec.id,
      hash: install.hash,
      confirm: true,
    });
    assert.equal(policy.list("studio").length, 0);
    policy.change("studio", request(spec.id));
    const upgraded = reg.apply("studio", {
      kind: "upgrade",
      spec: { ...spec, version: "1.1.0" },
      hash: install.hash,
    }).installed[0];
    reg.apply("studio", { kind: "rollback", id: spec.id, hash: upgraded.hash });
    assert.equal(policy.list("studio").length, 0);
    assert.deepEqual(history(), ["consumed", "invalidated"]);
  } finally {
    lab.db.close();
  }
});
test("third-party repositories and unrelated title terms cannot confer manager authority", async () => {
  const { lab, reg, policy, request, employee } = setup();
  try {
    const repo = new RepositorySkills(reg, false, sampleRepository(1));
    const preview = await repo.preview(
      "studio",
      (await repo.scan("studio", "sample/team-skills")).token,
      "skills/source-check/SKILL.md",
      "studio-researcher",
    );
    repo.approve("studio", preview.token, "studio-researcher", preview.body);
    assert.throws(() =>
      policy.change("studio", request(reg.list("studio").installed[0].spec.id)),
    );
    const spec = { ...catalog[0], id: "brand-invoice", title: "Brand invoice" };
    reg.apply("studio", {
      kind: "install",
      employee: "studio-researcher",
      spec,
    });
    policy.change("studio", request(spec.id));
    const token = policy.list("studio")[0].token;
    lab.db.exec("BEGIN IMMEDIATE");
    assert.equal(
      policy.consume(
        "studio",
        token,
        employee,
        "Compare brand colors",
        "Calculate invoice total",
      ),
      undefined,
    );
    lab.db.exec("COMMIT");
    assert.equal(policy.list("studio").length, 1);
    assert.throws(() => reg.check("studio", spec.id, employee));
  } finally {
    lab.db.close();
  }
});
test("suspend and resume, direct update, and roster replacement cannot revive preapprovals", () => {
  const { lab, policy, request, reg, history } = setup();
  try {
    const app = reg.apply("studio", {
      kind: "install",
      employee: "studio-researcher",
      spec: catalog[0],
    }).installed[0];
    policy.change("studio", request());
    const pause = reg.apply("studio", {
      kind: "suspend",
      id: app.spec.id,
      hash: app.hash,
    }).installed[0];
    reg.apply("studio", { kind: "resume", id: app.spec.id, hash: pause.hash });
    assert.equal(policy.list("studio").length, 0);
    policy.change("studio", request());
    lab.db.exec("UPDATE extensions SET body=body WHERE office='studio'");
    assert.equal(policy.list("studio").length, 0);
    policy.change("studio", request());
    lab.db.exec(
      "INSERT OR REPLACE INTO staff_rosters SELECT * FROM staff_rosters WHERE office='studio'",
    );
    assert.equal(policy.list("studio").length, 0);
    assert.deepEqual(history(), ["invalidated", "invalidated", "invalidated"]);
  } finally {
    lab.db.close();
  }
});
test("a new direction during planning detaches the previous project installation approval", async () => {
  let hold!: () => void, enter!: () => void;
  const gate = new Promise<void>((r) => (hold = r)),
    started = new Promise<void>((r) => (enter = r));
  const { lab, board, policy, request, start, reg } = setup(
    "Bea",
    "Review intake",
    async () => {
      enter();
      await gate;
    },
  );
  try {
    policy.change("studio", request());
    const token = policy.list("studio")[0].token;
    const p = start(token);
    const working = board.advance("studio", p);
    await started;
    board.change("studio", {
      id: p.id,
      revision: p.revision,
      op: "queue",
      text: "Check only fresh intake.",
    });
    assert.throws(
      () =>
        board.change("studio", {
          op: "accept",
          id: p.id,
          revision: p.revision,
          managerPermission: token,
        }),
      /queued instruction/,
    );
    assert.throws(
      () =>
        board.change("studio", {
          op: "settings",
          id: p.id,
          revision: p.revision,
          managerPermission: token,
        }),
      /queued instruction/,
    );
    assert.equal(reg.checklists("studio").length, 0);
    hold();
    await working;
    assert.equal(p.state, "Planning");
    assert(!p.managerPermission);
    await board.advance("studio", p);
    assert.equal(p.state, "Assigned");
    assert.equal(reg.checklists("studio").length, 0);
    assert.equal(policy.list("studio")[0].token, token);
  } finally {
    hold();
    lab.db.close();
  }
});
