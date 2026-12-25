import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Director } from "../../../server/operations/director.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { SkillWorkshop } from "../../../server/extensions/skillWorkshop.ts";
import { chatImpact, workEvidence } from "../../../server/knowledge/chatMemory.ts";
import { Vault } from "../../../server/workspace/vault.ts";
import { buildPlan, type Plan } from "../../../server/operations/objectives.ts";
import { traceMemory, lessonCurrent } from "../../../server/knowledge/workMemory.ts";
import assert from "node:assert/strict";
import test from "node:test";
const o = "studio",
  employee = "studio-researcher";
function setup() {
  const lab = new Lab(":memory:");
  serve(lab, "fixture").close();
  const v = new Vault(lab);
  const save = (text: string, previous?: string) =>
    v.handle(o, {
      kind: "save",
      draft: { source: "Orchard", text },
      previous,
    })[0];
  const note = save("Orchard marker 8274");
  const prompts: string[] = [];
  let edit = () => {};
  const r = new Runner(
    lab,
    async (_, prompt) => {
      prompts.push(prompt);
      edit();
      return {
        status: "ok",
        tokens: 9,
        text: JSON.stringify({
          deliverable: "Evidence present. Risks remain.",
          nextStep: "Review the evidence",
          uncertainty: "Unknown",
          lesson: "Advice number " + prompts.length,
        }),
      };
    },
    15,
    600000,
  );
  const c = new Conversations(r);
  const plan = (goal: string, recall = false, approved = true) =>
    buildPlan(r, o, { employee, goal, recall, approved, skills: false });
  const run = (p: Plan) =>
    r.run(o, { employee, event: p.event, chain: ["codex"] }, false, p);
  return {
    c,
    r,
    v,
    plan,
    run,
    save,
    note,
    lab,
    prompts,
    during: (f: () => void) => {
      edit = f;
    },
  };
}
test("a corrected fact stops new reviews and derived reuse across two approved lessons, export and workshop", async () => {
  const { r, c, plan, run, note, v, save, lab } = setup();
  const first = await run(plan("Check orchard stock", true));
  assert.deepEqual(first.memory?.notes, [note.id]);
  r.review(o, first.event, true, true);
  const second = await run(plan("Review shipping costs"));
  assert.deepEqual(second.memory?.lessons, [first.event]);
  r.review(o, second.event, true, true);
  const pending = await run(plan("Prepare purchase order"));
  const future = plan("Assess a future order");
  assert.match(future.prompt, /Advice number 2/);
  assert.equal(chatImpact(c, o, v.read(o))[0].linkedWork, 3);
  assert.equal(workEvidence(c, o, pending.event).length, 3);
  assert.throws(() => workEvidence(c, "cloud", pending.event));
  assert.match(v.exportNotes(o), /Advice number 2/);
  assert.equal(new SkillWorkshop(r, true).list(o, employee).sources.length, 2);
  const next = save("Orchard revised", note.id);
  assert(!lessonCurrent(lab.db, o, second.event));
  assert.doesNotMatch(plan("Another purchase").prompt, /Advice number/);
  assert.doesNotMatch(v.exportNotes(o), /Advice number/);
  assert.equal(new SkillWorkshop(r, true).list(o, employee).sources.length, 0);
  assert.equal(workEvidence(c, o, pending.event)[0].status, "Superseded");
  await assert.rejects(run(future), /source changed/);
  assert.throws(() => r.review(o, pending.event, true, true), /source changed/);
  r.review(o, pending.event, false);
  assert.equal(r.list(o).jobs[0].state, "Rejected");
  v.handle(o, { kind: "forget", id: next.id });
  assert(
    workEvidence(c, o, pending.event).every((x) => x.status === "Unavailable"),
  );
});
test("expired, withdrawn, missing and cyclic ancestors fail closed", async () => {
  const { r, lab, plan, run } = setup();
  const a = await run(plan("First stock check"));
  r.review(o, a.event, true, true);
  const b = await run(plan("Second stock check"));
  r.review(o, b.event, true, true);
  assert(lessonCurrent(lab.db, o, b.event));
  assert(!lessonCurrent(lab.db, "cloud", b.event));
  lab.db
    .prepare(
      "UPDATE work SET body=json_set(body,'$.memory.lessons',json_array(?)) WHERE event=?",
    )
    .run(b.event, a.event);
  assert(!lessonCurrent(lab.db, o, b.event));
  lab.db
    .prepare(
      "UPDATE work SET body=json_set(body,'$.memory.lessons',json_array()) WHERE event=?",
    )
    .run(a.event);
  r.forgetLesson(o, a.event);
  assert(!lessonCurrent(lab.db, o, b.event));
  assert(traceMemory(lab.db, o, { lessons: ["missing"], notes: [] }).stale);
  const pending = await run(plan("Check orchard use", true, false));
  lab.db
    .prepare("INSERT OR REPLACE INTO knowledge_life VALUES(?,?,NULL,1)")
    .run(o, pending.memory!.notes[0]);
  assert.throws(() => r.review(o, pending.event, true));
});
test("late provider result cannot be reviewed after a source edit", async () => {
  const { save, note, run, plan, during, r } = setup();
  during(() => save("Orchard hours changed", note.id));
  const job = await run(plan("Orchard recommendations", true));
  assert.equal(job.state, "Canceled");
  assert.equal(job.output, undefined);
  assert.equal(r.list(o).used, 1);
});
test("stored missions retain IDs only, including after upgrade, and queued work checks parent approval", async () => {
  const { lab, v, r, prompts, note } = setup();
  const d = new Director(r);
  const plan = d.plan(o, "manager", "Review orchard inventory stock", true);
  assert.match(plan.refs[0].text, /8274/);
  d.enqueue(plan);
  const raw = (id: string) =>
    String(
      lab.db.prepare("SELECT body FROM missions WHERE id=?").get(id)?.body,
    );
  assert.doesNotMatch(raw(plan.id), /Orchard marker 8274/);
  assert.deepEqual(JSON.parse(raw(plan.id)).refs, [{id:note.id}]);
  lab.db
    .prepare("UPDATE missions SET body=? WHERE id=?")
    .run(JSON.stringify(plan), plan.id);
  await new Director(r).drain(o);
  assert.doesNotMatch(raw(plan.id), /Orchard marker 8274/);
  assert.deepEqual(JSON.parse(raw(plan.id)).refs, [{id:note.id}]);
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /Orchard marker 8274/);
  const done = d.list(o).missions[0];
  const event = done.artifacts[1].event;
  r.review(o, event, true, true);
  const trial = d.plan(o, "manager", "Next inventory stock report", true);
  assert.equal(trial.lesson?.event, event);
  d.enqueue(trial);
  assert.deepEqual(JSON.parse(raw(trial.id)).lesson, { event });
  v.handle(o, { kind: "forget", id: note.id });
  assert.equal(d.lesson(o, "manager", done.grant.slug), undefined);
  await d.drain(o);
  assert.equal(prompts.length, 2);
  assert.equal(d.list(o).missions[0].state, "Needs reassignment");
  assert.throws(() => r.review(o, done.artifacts[0].event, true));
  r.review(o, done.artifacts[0].event, false);
});
