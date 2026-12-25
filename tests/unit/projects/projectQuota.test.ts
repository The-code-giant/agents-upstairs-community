import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { OfficeService } from "../../../server/operations/officeService";
import { projectAttempts } from "../../../server/projects/projectAttempts";
import { projectQuota } from "../../../server/projects/projectQuota";
import { quotaWaitText } from "../../../src/execution/quotaWait";
const office = "studio";
function setup(limit = 3, known = true) {
  const lab = new Lab(":memory:"),
    calls: string[] = [];
  const runner = new Runner(
    lab,
    async (_, prompt) => {
      calls.push(prompt);
      if (calls.length === 1)
        return { status: "ok", text: "Saved result", tokens: 3 };
      if (calls.length === 2)
        return {
          status: "quota",
          tokens: known ? 8 : undefined,
          reset: known ? Date.now() + 600000 : undefined,
        };
      return {
        status: "ok",
        text: JSON.stringify({ action: "finish", reason: "Reviewed" }),
        tokens: 9,
      };
    },
    20,
    500000,
  );
  const c = new Conversations(runner);
  const board = new OfficeService(c);
  board.start(office, {
    id: randomUUID(),
    goal: "Orchard report",
    employee: "studio-researcher",
    limit,
    due: "",
    recall: false,
  });
  const current = () => board.list(office)[0];
  const report = () =>
    projectAttempts(runner, office, {
      kind: "projectAttempts",
      project: current().id,
      revision: current().revision,
    });
  return {
    lab,
    c,
    board,
    calls,
    current,
    report,
    advance: () => board.advance(office, current()),
  };
}
test("A saved draft is not rewritten when a review hits quota and resumes", async (t) => {
  const { lab, c, current, advance, board, calls, report } = setup();
  t.after(() => lab.db.close());
  await advance();
  await advance();
  const v = board.view(office);
  assert.deepEqual(v.projects[0].quotaWait, { attempts: 1, estimated: false });
  const waitText = quotaWaitText(v.projects[0], v.budget);
  assert.match(waitText, /Draft saved\. Review is waiting\./);
  assert.match(waitText, /1 run left.*Next capacity check/);
  assert.doesNotMatch(waitText, /Saved result/);
  assert.doesNotMatch(waitText, /accepted|approved|ready/i);
  assert.equal(projectQuota(c.r, "cloud", current()), undefined);
  assert.equal(report().pending.length, 1);
  await board.act(office, {
    kind: "ask",
    person: "studio-manager",
    text: "Why is Orchard report waiting?",
    id: randomUUID(),
  });
  const reply = c.history(office, "studio-manager").at(-1)!.reply!;
  assert.match(reply, /Codex reached its limit/);
  assert.match(reply, /Draft saved\. Review is waiting\./);
  assert.doesNotMatch(reply, /Saved result/);
  assert.equal(calls.length, 2);
  await board.resume(office);
  assert.equal(calls.length, 2);
  lab.db.exec("UPDATE holds SET until_ms=0");
  await new OfficeService(c).resume(office);
  assert.equal(calls.length, 3);
  assert.equal(current().used, 3);
  assert.equal(current().state, "Ready");
  assert.deepEqual(
    report().steps.map((x) => x.length),
    [1, 2],
  );
  assert.equal(current().tickets[0].output, "Saved result");
  assert.equal(board.view(office).projects[0].quotaWait, undefined);
});
test("Run ceiling retains the final quota attempt exactly once and keeps unknown usage unknown", async (t) => {
  const { lab, board, advance, report, current, calls } = setup(2, false);
  t.after(() => lab.db.close());
  await advance();
  await advance();
  assert.equal(current().state, "Needs input");
  assert.match(current().reason!, /no runs left/);
  assert.equal(board.view(office).projects[0].quotaWait, undefined);
  await advance();
  await advance();
  assert.equal(current().state, "Needs input");
  assert.equal(current().used, 2);
  assert.deepEqual(
    report().steps.map((x) => x.length),
    [1, 1],
  );
  assert.equal(report().steps[1][0].tokens, undefined);
  assert.equal(report().pending.length, 0);
  assert.equal(calls.length, 2);
});
for (const op of ["settings", "pause", "cancel"])
  test(op + " during a quota hold preserves the attempt link", async (t) => {
    const { lab, board, advance, report, current, calls } = setup();
    t.after(() => lab.db.close());
    await advance();
    await advance();
    const { id, revision } = current();
    board.change(office, {
      id,
      revision,
      op,
      settings: op === "settings" ? { priority: "high" } : undefined,
    });
    assert.equal(current().used, 2);
    assert.equal(current().receipts?.[1].actor, "studio-manager");
    assert.equal(report().steps[1][0].tokens, 8);
    assert.equal(report().pending.length, 0);
    assert.throws(() => board.change(office, { id, revision, op }));
    await advance();
    assert.equal(calls.length, 2);
  });
test("quotaWaitText adds saved-draft review note only for unaccepted Review drafts without pending peer reads", () => {
  const quotaWait = { attempts: 1, estimated: false };
  const budget = { reason: "quota" };
  const note = /Draft saved\. Review is waiting\./;
  const positive = quotaWaitText(
    {
      quotaWait,
      used: 1,
      limit: 3,
      state: "Review",
      tickets: [
        { output: "Earlier accepted note", accepted: true },
        { output: "Secret draft body", accepted: false },
      ],
      reads: [{ result: "Peer checked" }],
    },
    budget,
  );
  assert.match(positive, note);
  assert.match(positive, /1 attempt counts toward this project’s limit\./);
  assert.match(positive, /1 run left\. No retry time confirmed\./);
  assert.doesNotMatch(positive, /Secret draft body|Earlier accepted note/);
  assert.doesNotMatch(positive, /accepted|approved|ready/i);
  assert.doesNotMatch(positive, /Next capacity check|Estimated next check/);

  const noRunsLeft = quotaWaitText(
    {
      quotaWait,
      used: 1,
      limit: 2,
      state: "Review",
      tickets: [{ output: "Secret draft body" }],
    },
    budget,
  );
  assert.match(noRunsLeft, note);
  assert.match(noRunsLeft, /No runs left\. Review the allowance in Work\./);
  assert.doesNotMatch(noRunsLeft, /Pause in Work to prevent a retry/);

  assert.equal(
    quotaWaitText(
      { used: 1, limit: 3, state: "Review", tickets: [{ output: "Draft" }] },
      budget,
    ),
    "",
  );
  for (const p of [
    { quotaWait, used: 1, limit: 3 },
    {
      quotaWait,
      used: 1,
      limit: 3,
      state: "Planning",
      tickets: [{ output: "Draft" }],
    },
    {
      quotaWait,
      used: 1,
      limit: 3,
      state: "Assigned",
      tickets: [{ output: "Draft" }],
    },
    {
      quotaWait,
      used: 1,
      limit: 3,
      state: "Needs input",
      tickets: [{ output: "Draft" }],
    },
    {
      quotaWait,
      used: 1,
      limit: 3,
      state: "Ready",
      tickets: [{ output: "Draft" }],
    },
    { quotaWait, used: 1, limit: 3, state: "Review" },
    { quotaWait, used: 1, limit: 3, state: "Review", tickets: [] },
    { quotaWait, used: 1, limit: 3, state: "Review", tickets: [{}] },
    {
      quotaWait,
      used: 1,
      limit: 3,
      state: "Review",
      tickets: [{ output: "" }],
    },
    {
      quotaWait,
      used: 1,
      limit: 3,
      state: "Review",
      tickets: [{ output: "   \n\t " }],
    },
    {
      quotaWait,
      used: 1,
      limit: 3,
      state: "Review",
      tickets: [{ output: "Older draft" }, { output: "" }],
    },
    {
      quotaWait,
      used: 1,
      limit: 3,
      state: "Review",
      tickets: [{ output: "Draft", accepted: true }],
    },
    {
      quotaWait,
      used: 1,
      limit: 3,
      state: "Review",
      tickets: [{ output: "Draft" }],
      reads: [{}],
    },
    {
      quotaWait,
      used: 1,
      limit: 3,
      state: "Review",
      tickets: [{ output: "Draft" }],
      reads: [{ result: "Done" }, { result: "" }],
    },
    {
      quotaWait,
      used: 1,
      limit: 3,
      state: "Review",
      tickets: [{ output: "Draft" }],
      reads: [{ result: "   " }],
    },
  ])
    assert.doesNotMatch(quotaWaitText(p, budget), note);
});
test("Persisted SQLite quota wait survives close and reopen and resumes review once without rewriting draft", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "companyos-quota-"));
  const dbPath = join(dir, "office.db");
  let openLab: Lab | undefined;
  t.after(() => {
    openLab?.db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const lab1 = new Lab(dbPath);
  openLab = lab1;
  const calls1: string[] = [];
  const runner1 = new Runner(
    lab1,
    async (_, prompt) => {
      calls1.push(prompt);
      if (calls1.length === 1)
        return { status: "ok", text: "Persisted draft", tokens: 3 };
      return {
        status: "quota",
        tokens: 8,
        reset: Date.now() + 600000,
      };
    },
    20,
    500000,
  );
  const board1 = new OfficeService(new Conversations(runner1));
  board1.start(office, {
    id: randomUUID(),
    goal: "Orchard report",
    employee: "studio-researcher",
    limit: 3,
    due: "",
    recall: false,
  });
  await board1.advance(office, board1.list(office)[0]);
  await board1.advance(office, board1.list(office)[0]);
  assert.equal(calls1.length, 2);
  assert.equal(board1.list(office)[0].state, "Review");
  lab1.db.close();
  openLab = undefined;

  const lab2 = new Lab(dbPath);
  openLab = lab2;
  const calls2: string[] = [];
  const runner2 = new Runner(
    lab2,
    async (_, prompt) => {
      calls2.push(prompt);
      return {
        status: "ok",
        text: JSON.stringify({ action: "finish", reason: "Reviewed" }),
        tokens: 9,
      };
    },
    20,
    500000,
  );
  const c2 = new Conversations(runner2);
  const board2 = new OfficeService(c2);
  const v = board2.view(office);
  assert.equal(v.projects[0].state, "Review");
  assert.deepEqual(v.projects[0].quotaWait, { attempts: 1, estimated: false });
  const waitText = quotaWaitText(v.projects[0], v.budget);
  assert.match(waitText, /Draft saved\. Review is waiting\./);
  assert.match(waitText, /1 run left.*Next capacity check/);
  assert.doesNotMatch(waitText, /Persisted draft/);

  await board2.act(office, {
    kind: "ask",
    person: "studio-manager",
    text: "Why is Orchard report waiting?",
    id: randomUUID(),
  });
  const reply = c2.history(office, "studio-manager").at(-1)!.reply!;
  assert.match(reply, /Codex reached its limit/);
  assert.match(reply, /Draft saved\. Review is waiting\./);
  assert.doesNotMatch(reply, /Persisted draft/);
  assert.equal(calls2.length, 0);

  await board2.resume(office);
  assert.equal(calls2.length, 0);

  lab2.db.exec("UPDATE holds SET until_ms=0");
  await board2.resume(office);
  await board2.resume(office);
  assert.equal(calls2.length, 1);

  const p = board2.list(office)[0];
  assert.equal(p.state, "Ready");
  assert.equal(p.used, 3);
  assert.equal(p.tickets.length, 1);
  assert.equal(p.tickets[0].output, "Persisted draft");
  assert.equal(p.tickets[0].accepted, true);
  assert.equal(board2.view(office).projects[0].quotaWait, undefined);
  const attempts = projectAttempts(runner2, office, {
    kind: "projectAttempts",
    project: p.id,
    revision: p.revision,
  });
  assert.deepEqual(
    attempts.steps.map((x) => x.length),
    [1, 2],
  );
  assert.equal(attempts.pending.length, 0);
});
