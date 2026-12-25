import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rmSync } from "node:fs";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { DeadlineConflict } from "../../../server/projects/taskDeadlines.ts";
import { workReply, workReport } from "../../../src/projects/workLookup.ts";
const office = "studio";
const input = () => ({
  id: randomUUID(),
  goal: "Check the inventory",
  employee: "studio-researcher",
  limit: 3,
  due: "2099-01-01",
  recall: false,
});
test("owner metadata survives restart without waking workers or changing evidence", async () => {
  const path = join(tmpdir(), "deadlines-" + randomUUID() + ".sqlite");
  let lab = new Lab(path);
  let calls = 0;
  const service = () =>
    new OfficeService(
      new Conversations(
        new Runner(lab, async () => {
          calls++;
          throw Error("Unexpected attempt");
        }),
      ),
    );
  try {
    const desk = service();
    desk.start(office, input());
    const [p] = desk.list(office);
    const ticket = p.tickets[0].id;
    const due = Date.UTC(2025, 9, 1, 22);
    const action = {
      kind: "taskDeadline",
      project: p.id,
      ticket,
      revision: p.revision,
      version: 0,
      due,
    };
    const before = desk.view(office).projects[0];
    let wakes = 0;
    desk.resume = async () => {
      wakes++;
    };
    const view = await desk.act(office, action, async () => {
      throw Error("No AI approval needed");
    });
    assert.equal(wakes, 0);
    assert.equal(calls, 0);
    assert.equal(view.projects[0].lateTasks, 1);
    assert.equal(view.projects[0].reviewDigest, before.reviewDigest);
    assert.deepEqual(desk.list(office), [p]);
    assert.equal(desk.deadlines.forOffice(office, due - 1)(p).lateTasks, 0);
    assert.equal(desk.deadlines.forOffice(office, due)(p).lateTasks, 1);
    const q = { mode: "attention" } as const;
    const people = desk.c.people(office);
    const report = workReply(
      q,
      workReport(
        q,
        people.find((e) => e.role === "Manager")!,
        people,
        view.projects,
      ),
    );
    assert.match(report, /1 overdue task/);
    assert.doesNotMatch(report, /Overdue 2099/);
    for (const state of ["Complete", "Canceled"] as const)
      assert.equal(
        desk.deadlines.forOffice(office)({ ...p, state }).lateTasks,
        0,
      );
    assert.equal(
      desk.deadlines.forOffice(office)({
        ...p,
        tickets: [{ ...p.tickets[0], accepted: true }],
      }).lateTasks,
      0,
    );
    lab.db.close();
    lab = new Lab(path);
    const fresh = service();
    assert.equal(fresh.view(office).projects[0].deadlines[ticket].due, due);
    assert.equal(fresh.deadlines.forOffice("cloud")(p).lateTasks, 0);
    await assert.rejects(fresh.act("cloud", action), DeadlineConflict);
    for (const delta of [
      { ticket: randomUUID() },
      { project: randomUUID() },
      { revision: p.revision + 1, version: 1 },
      { version: 0 },
    ])
      await assert.rejects(
        fresh.act(office, { ...action, due: due + 60000, ...delta }),
        DeadlineConflict,
      );
    for (const value of ["2027-01-01", 1, -60000, Number.MAX_SAFE_INTEGER])
      await assert.rejects(
        fresh.act(office, { ...action, version: 1, due: value }),
      );
    await fresh.act(office, { ...action, version: 1, due: null });
    await assert.rejects(fresh.act(office, action), DeadlineConflict);
    assert.equal(fresh.view(office).projects[0].deadlines[ticket].version, 2);
    for (let version = 2; version < 8; version++)
      await fresh.act(office, {
        ...action,
        version,
        due: due + version * 60000,
      });
    assert.deepEqual(
      fresh
        .view(office)
        .projects[0].deadlines[ticket].history.map((h) => h.version),
      [8, 7, 6, 5, 4],
    );
    assert.deepEqual(fresh.deadlines.forOffice("cloud")(p).deadlines, {});
    assert.deepEqual(fresh.list(office), [p]);
    assert.equal(calls, 0);
  } finally {
    lab.db.close();
    rmSync(path, { force: true });
  }
});
test("reviewed work retains its approval digest and rejects deadline edits", async () => {
  const lab = new Lab(":memory:");
  try {
    let calls = 0;
    const desk = new OfficeService(
      new Conversations(
        new Runner(lab, async () => ({
          status: "ok",
          tokens: 1,
          text:
            ++calls === 1
              ? "Inventory draft"
              : JSON.stringify({ action: "finish", reason: "Checked" }),
        })),
      ),
    );
    desk.start(office, input());
    const [p] = desk.list(office);
    const action = {
      kind: "taskDeadline",
      project: p.id,
      ticket: p.tickets[0].id,
      revision: p.revision,
      version: 0,
      due: Date.UTC(2025, 0, 1),
    };
    await desk.act(office, action);
    await desk.resume(office);
    const [ready] = desk.view(office).projects;
    assert.equal(ready.state, "Ready");
    assert(ready.reviewDigest);
    assert.equal(ready.lateTasks, 0);
    await assert.rejects(
      desk.act(office, {
        ...action,
        revision: ready.revision,
        version: 1,
        due: null,
      }),
      DeadlineConflict,
    );
    assert.equal(
      desk.view(office).projects[0].reviewDigest,
      ready.reviewDigest,
    );
    assert.equal(calls, 2);
  } finally {
    lab.db.close();
  }
});
