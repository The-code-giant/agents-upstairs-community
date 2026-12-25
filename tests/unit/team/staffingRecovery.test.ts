import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Host } from "../../../server/operations/workflows.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { staffingPage, decideStaffing } from "../../../server/team/staffingRecovery.ts";
function fixture() {
  const lab = new Lab(":memory:");
  const h = new Host(
    new Runner(lab, async () => {
      throw Error("No runs");
    }),
    () => false,
  );
  const m = h.manager.plan("studio", "manager", "Review inventory and stock");
  h.manager.enqueue(m);
  lab.db
    .prepare(
      "UPDATE missions SET body=json_set(body,'$.state','Needs reassignment') WHERE id=?",
    )
    .run(m.id);
  return { lab, h, id: m.id };
}
const row = (lab: Lab, id: string, office = "studio") =>
  lab.db
    .prepare("SELECT body FROM missions WHERE office = ? AND id = ?")
    .get(office, id);
const body = (lab: Lab, id: string) => JSON.parse(String(row(lab, id)!.body));
const put = (lab: Lab, id: string, b: unknown) =>
  lab.db
    .prepare("UPDATE missions SET body = ? WHERE office = ? AND id = ?")
    .run(JSON.stringify(b), "studio", id);
const snap = (lab: Lab) =>
  JSON.stringify(
    lab.db
      .prepare("SELECT office, id, body FROM missions ORDER BY office, id")
      .all(),
  );
const item = (h: Host, id: string, office: "studio" | "cloud" = "studio") =>
  staffingPage(h, office, 0).items.find((i: { id: string }) => i.id === id)!;
const run = (fn: (f: ReturnType<typeof fixture>) => void) => () => {
  const f = fixture();
  try {
    fn(f);
  } finally {
    f.lab.db.close();
  }
};

test(
  "lists only the sole studio mission, with staff and no next page",
  run(({ h, id }) => {
    const p = staffingPage(h, "studio", 0);
    assert.deepEqual(
      p.items.map((i: { id: string }) => i.id),
      [id],
    );
    assert.equal(p.next, null);
    assert.equal(p.items[0].canResume, true);
    assert.ok(p.people.length > 0);
  }),
);

test(
  "stale revision throws synchronously and writes nothing",
  run(({ lab, h, id }) => {
    const { revision } = item(h, id),
      before = snap(lab);
    assert.throws(() =>
      decideStaffing(h, "studio", {
        id,
        revision: "f".repeat(64),
        choice: "stop",
      }),
    );
    assert.equal(snap(lab), before);
    assert.equal(item(h, id).revision, revision);
  }),
);

test(
  "cross-office: cloud sees nothing and cannot decide studio work",
  run(({ lab, h, id }) => {
    const { revision } = item(h, id),
      before = snap(lab);
    assert.deepEqual(staffingPage(h, "cloud", 0).items, []);
    assert.equal(row(lab, id, "cloud"), undefined);
    assert.throws(() =>
      decideStaffing(h, "cloud", { id, revision, choice: "stop" }),
    );
    assert.equal(snap(lab), before);
  }),
);

test(
  "replaying a used decision throws and leaves the first result intact",
  run(({ lab, h, id }) => {
    const { revision } = item(h, id),
      before = snap(lab),
      emp = staffingPage(h, "studio", 0).people[0].id;
    decideStaffing(h, "studio", { id, revision, choice: "stop" });
    const after = snap(lab);
    assert.notEqual(after, before);
    assert.throws(() =>
      decideStaffing(h, "studio", { id, revision, choice: "stop" }),
    );
    assert.throws(() =>
      decideStaffing(h, "studio", {
        id,
        revision,
        choice: "resume",
        employee: emp,
      }),
    );
    assert.equal(snap(lab), after);
    assert.equal(body(lab, id).state, "Canceled");
  }),
);

test(
  "paused office blocks resume but still allows stop",
  run(({ lab, h, id }) => {
    h.runner.holds.change("studio", true, 0);
    const it = item(h, id),
      emp = staffingPage(h, "studio", 0).people[0].id,
      before = snap(lab);
    assert.equal(it.canResume, false);
    assert.throws(() =>
      decideStaffing(h, "studio", {
        id,
        revision: it.revision,
        choice: "resume",
        employee: emp,
      }),
    );
    assert.equal(snap(lab), before);
    decideStaffing(h, "studio", { id, revision: it.revision, choice: "stop" });
    assert.equal(body(lab, id).state, "Canceled");
  }),
);

test(
  "mismatched signed grant generation may only stop",
  run(({ lab, h, id }) => {
    const b = body(lab, id),
      gen = b.grant.generation + 1;
    put(lab, id, { ...b, grant: { ...b.grant, generation: gen } });
    const it = item(h, id),
      emp = staffingPage(h, "studio", 0).people[0].id;
    assert.equal(it.canResume, false);
    assert.throws(() =>
      decideStaffing(h, "studio", {
        id,
        revision: it.revision,
        choice: "resume",
        employee: emp,
      }),
    );
    decideStaffing(h, "studio", { id, revision: it.revision, choice: "stop" });
    assert.equal(body(lab, id).grant.generation, gen);
  }),
);

test(
  "resume needs a real employee, keeps grant and objective, and queues without dispatch",
  run(({ lab, h, id }) => {
    const b = body(lab, id),
      p = staffingPage(h, "studio", 0),
      { revision } = p.items[0];
    assert.throws(() =>
      decideStaffing(h, "studio", { id, revision, choice: "resume" }),
    );
    assert.throws(() =>
      decideStaffing(h, "studio", {
        id,
        revision,
        choice: "resume",
        employee: "ghost-not-staff",
      }),
    );
    decideStaffing(h, "studio", {
      id,
      revision,
      choice: "resume",
      employee: p.people[0].id,
    });
    const a = body(lab, id);
    assert.equal(a.grant.generation, b.grant.generation);
    assert.equal(a.state, "Queued");
    assert.equal(a.objective, b.objective);
    assert.notEqual(a.state, "running");
    assert.deepEqual(staffingPage(h, "cloud", 0).items, []);
  }),
);
