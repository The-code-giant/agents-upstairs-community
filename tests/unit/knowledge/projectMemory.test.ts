import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Vault } from "../../../server/workspace/vault.ts";
import { projectEvidence, projectMemory } from "../../../server/knowledge/projectMemory.ts";
import { chatImpact } from "../../../server/knowledge/chatMemory.ts";
const o = "studio";
function setup(first?: "quota" | "forget") {
  const lab = new Lab(":memory:"),
    prompts: string[] = [];
  const v = new Vault(lab);
  const save = (text: string, previous?: string) =>
    v.handle(o, {
      kind: "save",
      draft: { source: "Orchard dates", text },
      previous,
    })[0];
  const a = save("The orchard opens Monday.");
  const c = new Conversations(
    new Runner(
      lab,
      async (_, prompt) => {
        prompts.push(prompt);
        if (first === "quota" && prompts.length === 1)
          return { status: "quota", tokens: 2 };
        if (first === "forget") v.handle(o, { kind: "forget", id: a.id });
        return {
          status: "ok",
          text: prompt.includes("Do the current task")
            ? "Monday is the opening date."
            : JSON.stringify({
                action: "finish",
                reason: "Dates match the handbook.",
              }),
          tokens: 7,
        };
      },
      10,
      150000,
    ),
  );
  const b = new OfficeService(c);
  const start = () =>
    b.start(o, {
      id: randomUUID(),
      goal: "Confirm orchard dates",
      employee: "studio-researcher",
      limit: 5,
      due: "",
      recall: true,
    });
  start();
  const current = () => b.list(o)[0];
  const advance = () => b.advance(o, current());
  return { b, c, current, start, advance, v, prompts, save, a, lab };
}
test("project recall stays pinned across quota and service reopen, a correction invalidates owner review", async () => {
  const { b, c, lab, current, advance, prompts, a, v, save } = setup("quota");
  const id = current().id;
  b.notes.edit(o, {
    scope: "project",
    target: id,
    text: "orchard staff briefing",
  });
  await advance();
  assert.equal(current().state, "Assigned");
  await advance();
  assert.equal(prompts.length, 1);
  lab.db.exec("UPDATE holds SET until_ms=0");
  await new OfficeService(c).advance(o, current());
  assert.equal(current().state, "Review");
  assert.equal(current().used, 2);
  const event = current().receipts![0].event;
  assert.equal(projectEvidence(c, o, id, event).length, 2);
  assert.throws(() => projectEvidence(c, "cloud", id, event));
  assert.throws(() => projectEvidence(c, o, id, "talk-" + randomUUID()));
  await advance();
  const p = current();
  assert.equal(p.state, "Ready");
  const digest = b.currentReview(o, p);
  assert(digest);
  assert.deepEqual(chatImpact(c, o, v.read(o))[0].affectedProjects, [
    { id: p.id, goal: p.goal },
  ]);
  const revised = save("Orchard opens Friday.", a.id);
  assert.equal(
    projectEvidence(c, o, id, event).find((x) => x.status === "Superseded")
      ?.status,
    "Superseded",
  );
  assert.equal(b.currentReview(o, p), undefined);
  assert.throws(
    () => b.change(o, { op: "accept", id, revision: p.revision, digest }),
    /saved note/,
  );
  assert.throws(
    () =>
      b.change(o, { op: "revise", text: "Earlier", id, revision: p.revision }),
    /saved note/,
  );
  assert.equal(prompts.length, 3);
  v.handle(o, { kind: "forget", id: revised.id });
  assert(
    projectEvidence(c, o, id, event).some((n) => n.status === "Unavailable"),
  );
  b.change(o, { op: "cancel", id, revision: p.revision });
  assert.equal(current().state, "Canceled");
});
test("a change in a waiting checkpoint preserves cost without reusing the old answer", async () => {
  const { lab, advance, a, save, current, prompts } = setup("quota");
  await advance();
  save("Orchard closes Friday", a.id);
  lab.db.exec("UPDATE holds SET until_ms=0");
  await advance();
  assert.equal(current().state, "Needs input");
  assert.equal(current().used, 1);
  assert.equal(prompts.length, 1);
});
test("revocation in flight withholds work and preserves the attempt", async () => {
  const { current, advance, c } = setup("forget");
  await advance();
  assert.equal(current().state, "Needs input");
  assert.equal(current().used, 1);
  assert.equal(current().tickets[0].output, undefined);
  assert.equal(c.r.list(o).jobs[0]?.output, undefined);
  assert.match(current().reason!, /notes changed/);
});
test("expired writer notes stop downstream review even if the manager never had access", async () => {
  const { b, c, lab, current, prompts, advance } = setup();
  b.notes.edit(o, {
    scope: "person",
    target: "studio-researcher",
    text: "Orchard staff only",
    days: 1,
  });
  await advance();
  assert.equal(current().state, "Review");
  lab.db.exec("UPDATE note_scope SET expires=1");
  assert(projectMemory(c, o, current()).stale);
  await advance();
  assert.equal(prompts.length, 1);
  assert.equal(current().state, "Needs input");
  assert.equal(current().used, 1);
});
test("reopening after a saved answer and before the project save reuses that exact answer once", async () => {
  const { lab, current, prompts, c, advance, a } = setup();
  const before = current();
  await advance();
  assert.equal(current().state, "Review");
  lab.db
    .prepare("UPDATE projects SET body=?,revision=? WHERE office=? AND id=?")
    .run(JSON.stringify(before), before.revision, o, before.id);
  await new OfficeService(c).advance(o, current());
  assert.equal(prompts.length, 1);
  assert.equal(current().state, "Review");
  assert.equal(current().used, 1);
  assert.deepEqual(current().receipts?.[0].memory, [a.id]);
  assert.equal(current().tickets[0].output, "Monday is the opening date.");
});

test("correcting a scoped reference retires the earlier project approval without rewriting its history", async () => {
  const { b, current, advance, c, prompts } = setup();
  const id = b.notes.edit(o, {
    scope: "project",
    target: current().id,
    text: "Orchard staff briefing on Monday",
  });
  assert(id);
  await advance();
  await advance();
  await advance();
  const p = current(),
    digest = b.currentReview(o, p);
  assert(digest);
  const change = {
    kind: "previewNoteCorrection",
    id,
    text: "Orchard staff briefing on Friday",
  };
  const review = b.notes.preview(o, change);
  assert.equal(review.projects, 1);
  const before = prompts.length;
  b.notes.correct(o, {
    ...change,
    kind: "correctNote",
    digest: review.digest,
    confirm: true,
  });
  assert.equal(b.currentReview(o, p), undefined);
  assert(projectMemory(c, o, p).stale);
  assert.throws(
    () => b.change(o, { op: "accept", id: p.id, revision: p.revision, digest }),
    /saved note/,
  );
  assert.equal(prompts.length, before);
});
test("review binds the exact note, audience, dependencies and replacement, including earlier independent copies", () => {
  const { b, lab, v } = setup();
  const n = b.notes;
  const id = n.edit(o, {
    scope: "owner",
    target: "owner",
    text: "First version",
    days: 2,
  });
  assert(id);
  const expires = n.all(o)[0].expires;
  const a = { kind: "previewNoteCorrection", id, text: "Second version" };
  const action = {
    ...a,
    kind: "correctNote",
    digest: n.preview(o, a).digest,
    confirm: true,
  };
  assert.throws(() => n.preview("cloud", a));
  assert.throws(() => n.correct(o, { ...action, scope: "preference" }));
  assert.throws(() => n.correct(o, { ...action, text: "Another version" }));
  assert.throws(() => n.correct(o, { ...action, confirm: false }));
  v.handle(o, {
    kind: "save",
    draft: { source: "Owner guidance " + id, text: "First version" },
  });
  assert.throws(() => n.correct(o, action));
  const reviewed = { ...action, digest: n.preview(o, a).digest };
  lab.db.exec(
    "CREATE TRIGGER fail_note BEFORE DELETE ON notebook BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  assert.throws(() => n.correct(o, reviewed), /interrupted/);
  assert.deepEqual(
    n.all(o).map((x) => x.id),
    [id],
  );
  lab.db.exec("DROP TRIGGER fail_note");
  n.correct(o, reviewed);
  assert.throws(() => n.correct(o, reviewed));
  const next = n.all(o)[0];
  assert.equal(next.expires, expires);
  assert.equal(next.scope, "owner");
  assert.equal(
    n.preview(o, { ...a, id: next.id, text: "Third version" }).copies,
    1,
  );
  assert.equal(
    v.read(o).find((x) => x.source.endsWith(id))?.text,
    "First version",
  );
  lab.db.exec("UPDATE note_scope SET expires=1");
  assert.throws(() =>
    n.preview(o, { ...a, id: next.id, text: "Third version" }),
  );
  assert.equal(
    lab.db.prepare("SELECT count(*) n FROM note_origins").get()?.n,
    0,
  );
});
test("newly linked replies force a fresh impact check and retire old chat evidence", async () => {
  const { b, c } = setup();
  const id = b.notes.edit(o, {
    scope: "preference",
    target: o,
    text: "Orchard opening Monday",
  });
  assert(id);
  const a = {
    kind: "previewNoteCorrection",
    id,
    text: "Orchard opening Friday",
  };
  const before = b.notes.preview(o, a);
  const event = randomUUID();
  await c.ask(o, "studio-manager", "When does the orchard open?", event, true);
  const action = {
    ...a,
    kind: "correctNote",
    digest: before.digest,
    confirm: true,
  };
  assert.throws(() => b.notes.correct(o, action));
  const now = b.notes.preview(o, a);
  assert.equal(now.chats, 1);
  b.notes.correct(o, { ...action, digest: now.digest });
  assert(
    c
      .evidence(o, "studio-manager", event)
      .some((x) => x.status === "Unavailable"),
  );
});
