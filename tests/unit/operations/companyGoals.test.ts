import { formerChat } from "../../../server/conversation/formerChat.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { Conversations } from "../../../server/conversation/conversations";
import { OfficeService } from "../../../server/operations/officeService";
import { localDay } from "../../../server/operations/companyGoals";
const o = "studio",
  manager = "studio-manager",
  worker = "studio-researcher",
  today = localDay();
function fixture() {
  const lab = new Lab(":memory:");
  const calls: string[] = [];
  const c = new Conversations(
    new Runner(lab, async (_, p) => {
      calls.push(p);
      return {
        status: "ok",
        tokens: 6,
        text:
          calls.length === 1
            ? "Draft content"
            : JSON.stringify({ action: "finish", reason: "Checked" }),
      };
    }),
  );
  const desk = new OfficeService(c);
  const id = randomUUID();
  const create = {
    op: "create",
    id,
    title: "GOAL_SENTINEL",
    unit: "Median hours",
    owner: manager,
    review: today,
    baseline: 24,
    target: 6,
  };
  const project = {
    id: randomUUID(),
    goal: "Draft a checklist",
    due: "",
    employee: worker,
    recall: false,
    limit: 5,
  };
  const view = () => desk.view(o).outcomes.goals[0];
  const act = (a: object) =>
    desk.companyGoals.act(o, { id, version: view().version, ...a });
  return { lab, c, desk, calls, id, create, project, view, act };
}
test("company goals stay out of prompts and preserve approvals, artifact history and corrections", async () => {
  const { lab, c, desk, calls, id, create, project, view, act } = fixture();
  try {
    desk.companyGoals.act(o, create);
    desk.start(o, { ...project, companyGoal: { id, version: 0 } });
    const [p] = desk.list(o);
    const measure = {
      op: "measure",
      day: today,
      value: 5,
      source: "EVIDENCE_SENTINEL",
    };
    const review = {
      op: "review",
      decision: "Achieved",
      note: "Reviewed independent evidence",
    };
    assert.throws(() => act(review));
    assert.throws(() => act({ op: "link", project: p.id, attach: true }));
    assert.throws(() =>
      act({ op: "measure", day: today, value: 5, source: "password: bad" }),
    );
    assert.equal(calls.length, 0);
    await desk.advance(o, p);
    await desk.advance(o, p);
    assert.equal(p.state, "Ready");
    const digest = desk.currentReview(o, p)!;
    const artifact = { project: p.id, ticket: p.tickets[0].id, digest };
    assert.throws(() => act({ ...measure, artifact }));
    desk.change(o, { op: "accept", digest, id: p.id, revision: p.revision });
    const snapshot = JSON.stringify(desk.list(o));
    assert.equal(view().latest, undefined);
    assert.throws(() => act(review));
    assert.throws(() =>
      act({ ...measure, artifact: { ...artifact, digest: "a".repeat(64) } }),
    );
    act({ ...measure, artifact, value: 9 });
    assert.throws(() => act(review));
    assert.throws(() => act({ ...measure, artifact }));
    act({ ...measure, artifact, correction: true });
    assert.equal(view().status, "Active");
    assert.equal(view().latest?.value, 5);
    assert.equal(view().events.filter((e) => e.op === "measure").length, 2);
    act({ op: "link", project: p.id, attach: false });
    assert.deepEqual(view().stale, []);
    act(review);
    assert.equal(view().status, "Achieved");
    assert.throws(() => act(review));
    assert.equal(JSON.stringify(desk.list(o)), snapshot);
    const reopened = new OfficeService(c);
    assert.equal(reopened.view(o).outcomes.goals[0].status, "Achieved");
    act({ ...review, decision: "Reopen", next: "2099-01-01" });
    assert.equal(view().review, "2099-01-01");
    lab.db
      .prepare(
        "UPDATE projects SET body=json_set(body,'$.tickets[0].output','Changed') WHERE office=?",
      )
      .run(o);
    assert.deepEqual(view().stale, [1, 2]);
    assert.throws(() => act(review));
    assert.equal(calls.length, 2);
    assert.doesNotMatch(calls.join(" "), /SENTINEL/);
  } finally {
    lab.db.close();
  }
});
test("tampered goal, cross-office links, stale creation rollback and accountable lead departure", () => {
  const { lab, desk, calls, id, create, project, view, act } = fixture();
  try {
    const goals = desk.companyGoals;
    for (const patch of [
      { review: "bad" },
      { owner: "cloud-manager" },
      { baseline: 6 },
      { unit: "" },
      { target: Infinity },
      { review: "2020-01-01" },
    ])
      assert.throws(() => goals.act(o, { ...create, ...patch }));
    goals.act(o, create);
    assert.throws(() => goals.act(o, create));
    assert.equal(desk.view("cloud").outcomes.goals.length, 0);
    assert.throws(() =>
      goals.act("cloud", {
        id,
        version: 0,
        op: "measure",
        day: today,
        value: 7,
        source: "Source",
      }),
    );
    assert.throws(() =>
      act({ op: "link", attach: true, project: randomUUID() }),
    );
    assert.throws(() =>
      act({ op: "measure", day: "2099-01-01", value: 3, source: "Report" }),
    );
    act({ op: "measure", day: today, value: 7, source: "Report" });
    assert.throws(() =>
      desk.start(o, { ...project, companyGoal: { id, version: 0 } }),
    );
    assert.deepEqual(desk.list(o), []);
    assert.throws(() => act({ op: "owner", owner: worker }));
    const teammate = desk.c.r.team
      .apply(o, { kind: "ownerHire", name: "River", role: "Researcher" })
      .employees.at(-1)!;
    lab.db
      .prepare("INSERT OR REPLACE INTO reporting VALUES(?,?,?,?)")
      .run(o, teammate.id, "Research", worker);
    act({ op: "owner", owner: worker });
    assert.equal(view().owner.id, worker);
    lab.db
      .prepare("DELETE FROM reporting WHERE office=? AND id=?")
      .run(o, teammate.id);
    assert.equal(view().missing, true);
    assert.throws(() =>
      act({ op: "review", decision: "Stopped", note: "No manager" }),
    );
    act({ op: "owner", owner: manager });
    assert.equal(view().missing, false);
    assert.equal(view().events.at(-1)?.accountable.id, worker);
    assert.equal(calls.length, 0);
  } finally {
    lab.db.close();
  }
});
test("departure preview covers new responsibilities and requires reconfirmation", () => {
  const { lab, desk, calls, create, view, act } = fixture();
  try {
    const teammate = desk.c.r.team
      .apply(o, { kind: "ownerHire", name: "Robin", role: "Researcher" })
      .employees.at(-1)!;
    lab.db
      .prepare("INSERT OR REPLACE INTO reporting VALUES(?,?,?,?)")
      .run(o, teammate.id, "Support", worker);
    const before = desk.departure(o, worker);
    desk.companyGoals.act(o, { ...create, owner: worker });
    assert.throws(() => desk.retire(o, worker, before.digest), /Work changed/);
    const after = desk.departure(o, worker);
    assert.equal(after.goals[0].title, create.title);
    desk.retire(o, worker, after.digest);
    const archived = () =>
      formerChat(desk, o, { kind: "formerChat", person: worker });
    assert.deepEqual(archived().goals, [create.title]);
    assert.equal(view().missing, true);
    act({ op: "owner", owner: manager });
    assert.deepEqual(archived().goals, []);
    assert.equal(view().missing, false);
    assert.equal(calls.length, 0);
  } finally {
    lab.db.close();
  }
});
