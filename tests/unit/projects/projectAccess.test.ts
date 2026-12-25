import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { OfficeService } from "../../../server/operations/officeService";
import { Registry, catalog } from "../../../server/extensions/extensions";
function fixture(wait?: () => Promise<void>) {
  const lab = new Lab(":memory:"),
    calls: string[] = [];
  const runner = new Runner(
    lab,
    async (_, prompt) => {
      calls.push(prompt);
      if (wait) await wait();
      return {
        status: "ok",
        tokens: 15,
        text:
          calls.length === 1
            ? "Sample report"
            : JSON.stringify({
                action: "finish",
                reason: "Ready for internal review",
              }),
      };
    },
    10,
    300000,
  );
  const reg = new Registry(lab.db, runner.team),
    board = new OfficeService(new Conversations(runner));
  const employee = runner.team
    .apply("studio", {
      kind: "ownerHire",
      role: "Researcher",
      name: "Jess",
      specialty: "Writer",
    })
    .employees.at(-1)!.id;
  const app = reg.apply("studio", {
    kind: "install",
    spec: catalog[0],
    employee: "studio-researcher",
  }).installed[0];
  const loan = { employee, hash: app.hash, id: app.spec.id, confirm: true };
  const start = {
    id: randomUUID(),
    goal: "Check the intake",
    limit: 6,
    due: "",
    employee,
    loan,
    recall: false,
  };
  return { lab, runner, board, reg, employee, loan, start, calls };
}
test("temporary checklist is bound to one specialist, revision and project and ends at acceptance", async () => {
  const { lab, runner, board, reg, employee, loan, start, calls } = fixture();
  try {
    for (const change of [
      { employee: "studio-researcher" },
      { loan: { ...loan, confirm: false } },
      { loan: { ...loan, hash: "x".repeat(64) } },
      { skills: true },
    ])
      assert.throws(() => board.start("studio", { ...start, ...change }));
    assert.throws(() => board.start("cloud", start));
    board.start("studio", { ...start, id: randomUUID(), loan: undefined });
    board.start("studio", start);
    const [p, other] = new OfficeService(new Conversations(runner)).list(
      "studio",
    );
    assert.deepEqual(board.context("studio", p).checklists, [catalog[0].skill]);
    assert.deepEqual(board.context("studio", other).checklists, []);
    assert.throws(() => reg.check("studio", loan.id, employee));
    assert(!reg.checklists("studio").some((x) => x.employee === employee));
    for (const pin of [
      { project: other.id, revision: 0 },
      { project: p.id, revision: 1 },
      { project: p.id, revision: 0, nonce: randomUUID() },
      {},
    ]) {
      await assert.rejects(
        board.c.infer(
          "studio",
          employee,
          p.step,
          "draft",
          {},
          undefined,
          undefined,
          [{ id: loan.id, nonce: p.loan!.nonce, ...pin }],
        ),
      );
    }
    assert.equal(calls.length, 0);
    await board.advance("studio", p);
    assert.equal(p.state, "Review");
    assert.deepEqual(board.context("studio", p).checklists, []);
    await board.advance("studio", p);
    assert.equal(p.state, "Ready");
    assert(calls[0].includes(catalog[0].skill));
    assert(!calls[1].includes(catalog[0].skill));
    board.change("studio", {
      op: "accept",
      id: p.id,
      revision: p.revision,
      digest: board.currentReview("studio", p),
    });
    assert(!board.list("studio")[0].loan);
  } finally {
    lab.db.close();
  }
});
for (const op of ["revokeLoan", "cancel", "suspend"])
  test(
    op + " during a pending draft discards late results and preserves budget",
    async () => {
      let begin!: () => void, end!: () => void;
      const started = new Promise<void>((r) => (begin = r)),
        gate = new Promise<void>((r) => (end = r));
      const { lab, board, runner, loan, start, calls, reg } = fixture(
        async () => {
          begin();
          await gate;
        },
      );
      try {
        board.start("studio", start);
        const p = board.list("studio")[0];
        const priorStep = p.step;
        const waiting = board.advance("studio", p);
        await started;
        if (op === "suspend") {
          const disabled = reg.apply("studio", {
            kind: "suspend",
            id: loan.id,
            hash: loan.hash,
          }).installed[0];
          reg.apply("studio", {
            kind: "resume",
            id: loan.id,
            hash: disabled.hash,
          });
        } else
          await board.act("studio", {
            kind: "change",
            op,
            id: p.id,
            revision: p.revision,
          });
        end();
        if (op === "suspend") await waiting;
        else await assert.rejects(waiting, /Work changed/);
        assert.deepEqual(board.context("studio", p).checklists, []);
        const after = board.list("studio")[0];
        assert.equal(after.state, op === "cancel" ? "Canceled" : "Needs input");
        assert(!after.tickets[0].output);
        assert.equal(runner.list("studio").jobs[0].state, "Canceled");
        assert.equal(calls.length, 1);
        assert.notEqual(after.step, priorStep);
        assert.equal(after.used, 1);
        if (op !== "cancel") {
          board.change("studio", {
            op: "continue",
            id: p.id,
            revision: after.revision,
            text: "Continue without the checklist",
          });
          assert.deepEqual(
            board.context("studio", board.list("studio")[0]).checklists,
            [],
          );
        }
        assert(!board.list("studio")[0].loan);
      } finally {
        end();
        lab.db.close();
      }
    },
  );
test("corrections retain the named specialist's access without transferring it to another writer", async () => {
  const { lab, board, start, runner } = fixture();
  try {
    board.start("studio", start);
    const p = board.list("studio")[0];
    await board.advance("studio", p);
    const edit = {
      id: p.id,
      revision: p.revision,
      op: "revise",
      text: "Check the deadline again",
    };
    board.change("studio", edit);
    const updated = board.list("studio")[0];
    assert.deepEqual(board.context("studio", updated).checklists, [
      catalog[0].skill,
    ]);
    const employee = runner.team
      .apply("studio", {
        kind: "ownerHire",
        role: "Researcher",
        name: "Tom",
        specialty: "Writing",
      })
      .employees.at(-1)!.id;
    board.change("studio", {
      ...edit,
      op: "delegate",
      employee,
      revision: updated.revision,
    });
    assert.deepEqual(
      board.context("studio", board.list("studio")[0]).checklists,
      [],
    );
    assert.deepEqual(board.context("studio", updated).checklists, []);
  } finally {
    lab.db.close();
  }
});
test("stale installation before dispatch pauses without a run or extra charge on revoke", () => {
  const { lab, board, start, reg, loan, calls } = fixture();
  return (async () => {
    try {
      board.start("studio", start);
      const p = board.list("studio")[0];
      reg.apply("studio", { kind: "suspend", id: loan.id, hash: loan.hash });
      await board.advance("studio", p);
      const paused = board.list("studio")[0];
      assert.equal(paused.state, "Needs input");
      assert.equal(calls.length, 0);
      board.change("studio", {
        id: p.id,
        revision: paused.revision,
        op: "revokeLoan",
      });
      const revoked = board.list("studio")[0];
      assert.notEqual(revoked.step, paused.step);
      board.change("studio", {
        id: p.id,
        revision: revoked.revision,
        op: "cancel",
      });
      assert.equal(board.list("studio")[0].used, 0);
    } finally {
      lab.db.close();
    }
  })();
});
