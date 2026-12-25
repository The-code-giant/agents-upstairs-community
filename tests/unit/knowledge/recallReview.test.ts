import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { Notebook } from "../../../server/knowledge/notebook.ts";
import { Vault } from "../../../server/workspace/vault.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { reviewNotes, selectedNotes } from "../../../server/knowledge/recallReview.ts";
import { candidates, adjacent } from "../../../sdk/knowledge/recall.ts";
import { buildPlan } from "../../../server/operations/objectives.ts";
const o = "studio",
  person = "studio-researcher",
  query = "When is orchard delivery?";
function setup() {
  const lab = new Lab(":memory:"),
    prompts: string[] = [];
  let effect = () => {};
  const r = new Runner(
    lab,
    async (_, prompt) => {
      prompts.push(prompt);
      effect();
      return {
        status: "ok",
        tokens: 5,
        text: prompt.includes("ownerMessage")
          ? "Done"
          : JSON.stringify({
              deliverable: "Confirmed dates",
              nextStep: "Review the schedule",
              uncertainty: "Pending",
              lesson: "Verify against calendar",
            }),
      };
    },
    12,
    600000,
  );
  const c = new Conversations(r),
    desk = new OfficeService(c),
    notes = new Notebook(c),
    v = new Vault(lab);
  lab.db.exec(
    "CREATE TABLE IF NOT EXISTS profiles(office TEXT PRIMARY KEY,name TEXT,objective TEXT)",
  );
  const save = (source: string, text: string, previous?: string) =>
    v.handle(o, { kind: "save", draft: { source, text }, previous })[0];
  const ask = (selection?: unknown) =>
    desk.act(o, {
      kind: "ask",
      person,
      text: query,
      id: randomUUID(),
      recall: true,
      selection,
    });
  return {
    lab,
    r,
    c,
    desk,
    notes,
    v,
    prompts,
    save,
    ask,
    during: (fn: () => void) => (effect = fn),
  };
}
test("unrelated excerpts, stop words, partial words, duplicates and invisible tails are omitted", async (t) => {
  const { c, lab, notes, save, v, prompts, ask } = setup();
  t.after(() => lab.db.close());
  notes.edit(o, {
    scope: "person",
    target: person,
    text: "The benefits policy for your team",
  });
  notes.edit(o, {
    scope: "person",
    target: person,
    text: "Orchardist pay policy",
  });
  notes.edit(o, {
    scope: "owner",
    target: "owner",
    text: "Orchard private marker",
  });
  save("Orchard", "Payroll only");
  save("reference", "x".repeat(500) + " orchard");
  assert.deepEqual(reviewNotes(c, o, person, query).items, []);
  assert.deepEqual(
    notes.recall(o, person, "Can you please check this for me?"),
    [],
  );
  assert.deepEqual(v.matching(o, query), []);
  await ask();
  assert.doesNotMatch(prompts[0], /policy|Payroll|private marker|x{50}/);
  assert.match(prompts[0], /"references":\[\]/);
  assert.deepEqual(
    candidates("QA QA QA design", [
      { id: "a", text: "qa" },
      { id: "b", text: "Design QA" },
      { id: "c", text: "Design QA" },
    ]),
    ["b", "a"],
  );
  assert.deepEqual(
    adjacent(["a"], [{ from: "b", to: "c", via: "hidden", kind: "co-cited" }]),
    [],
  );
});
const quotedQuery = 'Check "orchard open" and “dock, east” for the schedule';
const matchingExcerpt = "ORCHARD   OPEN at DOCK, East";
const nonmatchingExcerpts = [
  "Orchard open at the west dock",
  "Dock, east is on the schedule",
  "An exorchard open at dock, east",
  "Orchard open at dock, eastbound",
  "Orchard open at dock east",
  "Orchard now open at dock, east",
  "Orchard open " + "x".repeat(470) + " dock, east",
];
test("quoted candidates require every complete phrase in the visible excerpt", () => {
  const entries = [
    { id: "match", text: matchingExcerpt },
    ...nonmatchingExcerpts.map((text, index) => ({ id: String(index), text })),
  ];
  for (const q of ['orchard "open', 'orchard ""', 'orchard “open"'])
    assert.deepEqual(candidates(q, entries), []);
  assert.deepEqual(
    candidates(
      'one two three four five six seven eight nine ten eleven twelve "A+"',
      [{ id: "code", text: "A+" }],
    ),
    ["code"],
  );
  assert.deepEqual(
    candidates('"a{2}" “{id}”', [
      { id: "exact", text: "a{2} {id}" },
      { id: "pattern", text: "aa {id}" },
    ]),
    ["exact"],
  );
  assert.deepEqual(candidates(quotedQuery, entries), ["match"]);
  assert.deepEqual(candidates('orchard "missing phrase"', entries), []);
});

test("quoted notebook recall and review keep only current visible exact matches", (t) => {
  const { lab, c, notes, save } = setup();
  t.after(() => lab.db.close());
  const add = (text: string) =>
    notes.edit(o, { scope: "person", target: person, text });
  const id = add(matchingExcerpt);
  assert.ok(id);
  for (const excerpt of nonmatchingExcerpts) add(excerpt);
  notes.edit(o, {
    scope: "owner",
    target: "owner",
    text: "Private: orchard open at dock, east",
  });
  const original = save("Company schedule", "Orchard open near dock, east");
  save("Company schedule", "Orchard closed near dock, east", original.id);

  assert.deepEqual(
    notes.recall(o, person, quotedQuery).map((n) => n.reference),
    [id],
  );
  const review = reviewNotes(c, o, person, quotedQuery);
  assert.deepEqual(
    review.items.map((n) => n.reference),
    [id],
  );
  const choice = { digest: review.digest, ids: [id] };
  assert.equal(selectedNotes(c, o, person, quotedQuery, choice).length, 1);

  const text = "Orchard closed near dock, east";
  const { digest } = notes.preview(o, {
    kind: "previewNoteCorrection",
    id,
    text,
  });
  notes.correct(o, { kind: "correctNote", id, text, digest, confirm: true });
  assert.deepEqual(notes.recall(o, person, quotedQuery), []);
  assert.deepEqual(reviewNotes(c, o, person, quotedQuery).items, []);
  assert.throws(
    () => selectedNotes(c, o, person, quotedQuery, choice),
    /changed/,
  );
});

async function linked(f: ReturnType<typeof setup>) {
  const a = f.save("Fruit", "Orchard open Friday"),
    b = f.save("Transport", "Truck arrives Tuesday");
  const plan = buildPlan(f.r, o, {
    employee: person,
    goal: "Review orchard and truck schedules",
    skills: false,
    recall: true,
    approved: false,
  });
  assert.deepEqual(new Set(plan.memory?.notes), new Set([a.id, b.id]));
  const job = await f.r.run(
    o,
    { employee: person, event: plan.event, chain: ["codex"] },
    false,
    plan,
  );
  assert.equal(reviewNotes(f.c, o, person, query).items.length, 1);
  f.r.review(o, job.event, true);
  const view = reviewNotes(f.c, o, person, query);
  assert.equal(view.items.length, 2);
  assert.equal(view.items[1].linkedFrom, a.id);
  assert.equal(view.items[1].via, job.event);
  const quoted = reviewNotes(f.c, o, person, "Check “orchard open”");
  assert.deepEqual(
    quoted.items.map((n) => n.reference),
    [a.id],
  );
  assert.equal(quoted.items[0].linkedFrom, undefined);
  return { a, b, view, choice: { digest: view.digest, ids: [b.id] } };
}
test("co-citations require an explicit choice and same employee, query, company and current revisions", async (t) => {
  const f = setup();
  t.after(() => f.lab.db.close());
  const { a, b, choice } = await linked(f);
  assert.equal(reviewNotes(f.c, o, "studio-manager", query).items.length, 1);
  assert.deepEqual(
    reviewNotes(f.c, "cloud", "cloud-researcher", query).items,
    [],
  );
  for (const [text, ids] of [
    [query, [b.id, b.id]],
    [query, [randomUUID()]],
    ["changed prompt", [a.id]],
  ] as const)
    assert.throws(
      () => selectedNotes(f.c, o, person, text, { ...choice, ids }),
      /changed/,
    );
  await f.ask();
  assert.match(f.prompts[1], /Orchard open/);
  assert.doesNotMatch(f.prompts[1], /Truck arrives/);
  await f.ask(choice);
  assert.match(f.prompts[2], /Truck arrives/);
  assert.doesNotMatch(f.prompts[2], /Orchard open/);
  assert.deepEqual(f.c.history(o, person).at(-1)?.memory, ["Current"]);
  f.save("Fruit", "Orchard Saturday", a.id);
  assert.equal(reviewNotes(f.c, o, person, query).items.length, 1);
  await assert.rejects(f.ask(choice), /changed/);
  assert.equal(f.prompts.length, 3);
  assert.equal(f.c.history(o, person).length, 2);
});
test("withdrawing the linking evidence mid-call suppresses the answer even if the selected note still exists", async (t) => {
  const f = setup();
  t.after(() => f.lab.db.close());
  const { a, choice } = await linked(f);
  f.during(() => f.v.handle(o, { kind: "forget", id: a.id }));
  await f.ask(choice);
  const last = f.c.history(o, person).at(-1)!;
  assert.equal(last.reply, null);
  assert.match(last.state, /Canceled/);
});

test("direct sample chat permits local replies and rejects inference even from an old tab", async (t) => {
  const { lab, c, desk, prompts } = setup();
  t.after(() => lab.db.close());
  const preview = new OfficeService(c, () => false, true);
  let approvals = 0;
  const deny = async () => {
    approvals++;
    return false;
  };
  const send = (service: OfficeService, text: string) =>
    service.act(o, { kind: "ask", person, text, id: randomUUID() }, deny);
  await send(preview, "Hi");
  assert.equal(c.history(o, person).length, 1);
  await assert.rejects(send(preview, "Draft a pitch"), /AI replies are off/);
  assert.equal(approvals, 0);
  await assert.rejects(send(desk, "Draft a pitch"), /Canceled/);
  assert.equal(approvals, 1);
  assert.equal(c.history(o, person).length, 1);
  assert.deepEqual(prompts, []);
});

test("revoking linking or selected evidence across a deferred confirmation blocks inference and hides revoked text", async (t) => {
  const f = setup();
  t.after(() => f.lab.db.close());
  const { a, b, choice } = await linked(f);
  const promptsBefore = f.prompts.length;
  const acceptedId = randomUUID();
  await f.desk.act(o, {
    kind: "ask",
    person,
    text: query,
    id: acceptedId,
    recall: true,
    selection: choice,
  });
  assert.equal(f.prompts.length, promptsBefore + 1);
  assert.deepEqual(f.c.history(o, person).at(-1)?.memory, ["Current"]);
  assert.equal(f.c.evidence(o, person, acceptedId)[0].status, "Current");

  await assert.rejects(
    f.desk.act(
      o,
      {
        kind: "ask",
        person,
        text: query,
        id: randomUUID(),
        recall: true,
        selection: choice,
      },
      async () => {
        f.v.handle(o, { kind: "forget", id: a.id });
        return true;
      },
    ),
    /changed/,
  );
  assert.equal(f.prompts.length, promptsBefore + 1);
  assert.equal(f.c.history(o, person).length, 1);

  f.v.handle(o, { kind: "forget", id: b.id });
  assert.deepEqual(f.c.evidence(o, person, acceptedId), [
    { status: "Unavailable" },
  ]);
  assert.deepEqual(f.c.history(o, person).at(-1)?.memory, ["Unavailable"]);
});
