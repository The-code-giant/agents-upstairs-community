import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { Supervisor } from "../../../server/team/supervisor.ts";
import { Registry, catalog } from "../../../server/extensions/extensions.ts";
import { buildPlan } from "../../../server/operations/objectives.ts";
test("a grant removed and replaced mid-run cannot authorize the old project or stale result", async () => {
  let release!: () => void, started!: () => void;
  const began = new Promise<void>((r) => (started = r)),
    gate = new Promise<void>((r) => (release = r));
  const lab = new Lab(":memory:"),
    runner = new Runner(lab, async (_, prompt) => {
      assert.match(prompt, /Check the source and recency/);
      started();
      await gate;
      return { status: "ok", text: "Must be discarded", tokens: 19 };
    }),
    reg = new Registry(lab.db, runner.team),
    board = new Supervisor(new Conversations(runner));
  try {
    const employee = runner.team
      .apply("studio", {
        kind: "ownerHire",
        name: "Jess",
        role: "Researcher",
        specialty: "Writing",
      })
      .employees.at(-1)!.id;
    const app = reg.apply("studio", {
      kind: "install",
      employee: "studio-researcher",
      spec: catalog[0],
    }).installed[0];
    const share = {
      kind: "share",
      id: app.spec.id,
      hash: app.hash,
      employee,
      confirm: true,
    };
    reg.apply("studio", share);
    const start = (skills: boolean) => {
      board.start("studio", {
        id: randomUUID(),
        goal: "Write a short intake report",
        limit: 5,
        due: "",
        employee,
        skills,
        recall: false,
      });
      return board.list("studio")[0];
    };
    assert.deepEqual(board.context("studio", start(false)).checklists, []);
    const p = start(true);
    assert.deepEqual(board.context("studio", p).checklists, [catalog[0].skill]);
    lab.db.exec(
      "CREATE TABLE profiles(office TEXT PRIMARY KEY,name TEXT,objective TEXT)",
    );
    const plan = buildPlan(runner, "studio", {
      employee,
      goal: p.goal,
      skills: true,
      approved: false,
      recall: false,
    });
    const pending = board.advance("studio", p);
    await began;
    const nonce = reg.check("studio", share.id, employee).nonce;
    reg.apply("studio", { ...share, kind: "unshare", nonce });
    reg.apply("studio", share);
    release();
    await pending;
    assert.equal(p.state, "Needs input");
    assert(!JSON.stringify(p).includes("Must be discarded"));
    assert.equal(runner.list("studio").jobs[0].state, "Canceled");
    assert.deepEqual(board.context("studio", p).checklists, []);
    await assert.rejects(
      runner.run(
        "studio",
        { event: plan.event, employee, chain: ["codex"] },
        false,
        plan,
      ),
    );
    assert.deepEqual(board.context("studio", start(true)).checklists, [
      catalog[0].skill,
    ]);
  } finally {
    release();
    lab.db.close();
  }
});
