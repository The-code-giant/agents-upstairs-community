import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { OfficeService } from "../../../server/operations/officeService";
import { Conversations } from "../../../server/conversation/conversations";
import { hashText } from "../../../server/projects/projects";
const done = JSON.stringify({ action: "finish", reason: "Confirmed" });
function setup(hold: number, doc = false, planning = false, limit = 5) {
  const lab = new Lab(":memory:");
  let release!: () => void, enter!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    started = new Promise<void>((r) => (enter = r));
  const calls: string[] = [],
    signals: AbortSignal[] = [];
  const worker = "studio-researcher";
  const runner = new Runner(
    lab,
    async (_, prompt, signal) => {
      calls.push(prompt);
      signals.push(signal);
      const i = calls.length;
      if (i === hold) {
        enter();
        await gate;
      }
      return {
        status: "ok",
        tokens: i * 12,
        text:
          planning && i <= 2
            ? JSON.stringify({
                action: "assign",
                employee: "Maya Chen",
                task: i === 1 ? "Stale brief" : "Updated brief",
                criteria: "State date",
                reason: "Within scope",
              })
            : i === 1 && hold === 1
              ? "Prior draft"
              : prompt.includes("Do the current task.")
                ? "Friday"
                : done,
      };
    },
    12,
    500000,
  );
  const board = new OfficeService(new Conversations(runner));
  const id = randomUUID();
  board.start("studio", {
    id,
    employee: planning ? "" : worker,
    limit,
    goal: "Check delivery date",
    recall: false,
    due: "",
    document: doc
      ? {
          name: "order.md",
          employee: worker,
          first: 1,
          last: 1,
          text: "PRIVATE_INPUT",
          confirm: true,
          excerptHash: hashText("PRIVATE_INPUT"),
          fileHash: hashText("PRIVATE_INPUT"),
        }
      : undefined,
  });
  const current = () => board.view("studio").projects[0];
  const act = (op: string, text?: string, revision = current().revision) =>
    board.act("studio", { id, revision, kind: "change", op, text });
  return {
    lab,
    board,
    id,
    runner,
    act,
    current,
    signals,
    calls,
    release,
    started,
  };
}
for (const hold of [1, 2, 0]) {
  test(
    "queue at " +
      (hold === 1 ? "draft" : hold === 2 ? "review" : "planning") +
      " keeps one checkpoint and prevents stale decisions",
    async () => {
      const f = setup(hold || 1, false, !hold);
      try {
        const working = f.board.resume();
        await f.started;
        const p = f.current();
        assert.throws(() =>
          f.board.change("cloud", {
            id: p.id,
            revision: p.revision,
            op: "queue",
            text: "Other",
          }),
        );
        await assert.rejects(f.act("queue", "secret=abc"));
        await f.act("queue", "Include local time");
        assert.equal(f.current().step, p.step);
        assert.equal(f.current().afterStep?.text, "Include local time");
        assert(!f.signals.at(-1)?.aborted);
        await assert.rejects(f.act("queue", "Second note"));
        f.release();
        await working;
        const after = f.current();
        assert.equal(after.state, "Ready");
        assert(!after.afterStep);
        assert.equal(after.used, hold === 1 ? 2 : hold === 2 ? 3 : 4);
        assert.equal(after.limit, 5);
        assert.match(f.calls[hold || 1], /Include local time/);
        assert.doesNotMatch(f.calls[0], /Include local time/);
        assert.equal(after.log.filter((x) => x.kind === "queued").length, 1);
        if (!hold) assert.equal(after.tickets[0].task, "Updated brief");
        assert.equal(after.receipts?.length, after.used);
        await assert.rejects(f.act("queue", "Too late", p.revision));
        await f.board.resume();
        assert.equal(f.calls.length, after.used);
      } finally {
        f.release();
        f.lab.db.close();
      }
    },
  );
}
test("replace aborts the worker, ignores late output and continues immediately with accurate receipts", async () => {
  const f = setup(1);
  try {
    const work = f.board.resume();
    await f.started;
    const p = f.current();
    await f.act("queue", "Discard this note");
    await assert.rejects(f.act("replace", "Stale edit"), /queued note changed/);
    await f.board.act("studio", {
      kind: "change",
      id: f.id,
      revision: p.revision,
      op: "replace",
      text: "Use confirmed dates",
      queuedAt: f.current().afterStep!.at,
    });
    assert(f.signals[0].aborted);
    assert.equal(f.current().used, 1);
    assert.equal(f.current().receipts![0].tokens, undefined);
    await assert.rejects(f.act("pause", undefined, p.revision));
    f.release();
    await work;
    const after = f.current();
    assert.equal(after.used, 3);
    assert.equal(after.limit, 5);
    assert.equal(after.state, "Ready");
    assert.equal(after.receipts![0].tokens, 12);
    assert.equal(after.receipts![0].result, "Interrupted");
    assert.doesNotMatch(JSON.stringify(after), /Prior draft/);
    assert.doesNotMatch(f.calls[1], /Discard this note/);
    assert.match(f.calls[1], /Use confirmed dates/);
    assert.equal(after.tickets[0].output, "Friday");
  } finally {
    f.release();
    f.lab.db.close();
  }
});
test("pausing a private read ends access, survives service recreation and never replays the excerpt", async () => {
  const f = setup(1, true);
  try {
    const work = f.board.resume();
    await f.started;
    await assert.rejects(f.act("replace", "Retry"));
    await f.act("pause");
    f.release();
    await work;
    assert.equal(f.current().document?.state, "Revoked");
    assert.equal(
      f.lab.db.prepare("SELECT COUNT(*) n FROM private_excerpts").get()?.n,
      0,
    );
    const reloaded = new OfficeService(new Conversations(f.runner));
    await reloaded.resume();
    assert.equal(f.calls.length, 1);
    assert.equal(f.current().ownerPause, "Assigned");
    reloaded.change("studio", {
      op: "continue",
      text: "Use public facts",
      id: f.id,
      revision: f.current().revision,
    });
    await reloaded.resume();
    assert.equal(f.current().state, "Ready");
    assert.equal(f.current().used, 3);
    assert.doesNotMatch(
      f.calls.slice(1).join(" "),
      /PRIVATE_INPUT|Prior draft/,
    );
  } finally {
    f.release();
    f.lab.db.close();
  }
});
test("pause during review retains the draft and resumes at review without rewriting it", async () => {
  const f = setup(2);
  try {
    const work = f.board.resume();
    await f.started;
    await f.act("pause");
    f.release();
    await work;
    assert.equal(f.current().tickets[0].output, "Friday");
    assert.equal(f.current().ownerPause, "Review");
    assert.equal(f.current().used, 2);
    f.board.change("studio", {
      id: f.id,
      op: "continue",
      revision: f.current().revision,
      text: "Review it again",
    });
    await f.board.resume();
    assert.equal(f.current().state, "Ready");
    assert.equal(f.current().ownerPause, undefined);
    assert.equal(f.calls.length, 3);
    assert.match(f.calls[2], /Review it again/);
  } finally {
    f.release();
    f.lab.db.close();
  }
});
test("queueing during the last permitted review cannot accept or expand the allowance", async () => {
  const f = setup(2, false, false, 2);
  try {
    const work = f.board.resume();
    await f.started;
    await assert.rejects(f.act("replace", "Change it now"), /remaining runs/);
    assert(!f.signals[1].aborted);
    await f.act("queue", "Review the changed deadline");
    f.release();
    await work;
    const p = f.current();
    assert.equal(p.state, "Needs input");
    assert.equal(p.limit, 2);
    assert.equal(p.used, 2);
    assert.equal(p.tickets[0].output, "Friday");
    assert(!p.reviewDigest);
    assert(!p.approval);
    assert.match(
      JSON.stringify(f.board.context("studio", p)),
      /changed deadline/,
    );
    await f.board.resume();
    assert.equal(f.calls.length, 2);
  } finally {
    f.release();
    f.lab.db.close();
  }
});
test("a pause from the same step wins over a concurrently queued instruction and does not silently apply it", async () => {
  const f = setup(1);
  try {
    const work = f.board.resume();
    await f.started;
    const before = f.current();
    await f.act("queue", "QUEUED_BEFORE_PAUSE");
    await f.act("pause", undefined, before.revision);
    f.release();
    await work;
    const p = f.current();
    assert.equal(p.state, "Needs input");
    assert.equal(p.ownerPause, "Assigned");
    assert(!p.afterStep);
    assert.equal(p.used, 1);
    assert(p.log.some((x) => x.text.includes("Withdrew queued instruction")));
    assert.doesNotMatch(
      JSON.stringify(f.board.context("studio", p)),
      /QUEUED_BEFORE_PAUSE/,
    );
  } finally {
    f.release();
    f.lab.db.close();
  }
});
test("a reviewed pause rejects a queue change even when project revision stays fixed", async () => {
  const f = setup(1);
  try {
    const work = f.board.resume();
    await f.started;
    const before = f.board.view("studio").projects[0];
    const pause = {
      kind: "change",
      op: "pause",
      id: f.id,
      revision: before.revision,
      impactKey: before.impactKey,
    };
    await assert.rejects(
      f.board.act("studio", pause, async () => {
        await f.act("queue", "Concurrent note");
        return true;
      }),
      /work changed/,
    );
    const after = f.board.view("studio").projects[0];
    assert.equal(after.revision, before.revision);
    assert.notEqual(after.impactKey, before.impactKey);
    assert.equal(after.afterStep?.text, "Concurrent note");
    assert.equal(f.signals[0].aborted, false);
    assert.equal(f.calls.length, 1);
    await f.board.act("studio", { ...pause, impactKey: after.impactKey });
    assert(f.signals[0].aborted);
    f.release();
    await work;
    assert.equal(f.current().state, "Needs input");
    assert(!f.current().afterStep);
  } finally {
    f.release();
    f.lab.db.close();
  }
});
