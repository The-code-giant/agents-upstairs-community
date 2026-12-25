import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import type { Outcome } from "../../../server/runtime/cli";
import { Conversations } from "../../../server/conversation/conversations";
import { OfficeService } from "../../../server/operations/officeService";
import { chart, organize } from "../../../server/team/organization";
import { hashText } from "../../../server/projects/projects";
import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
const o = "studio",
  employee = "studio-researcher";
const reject = (reason: string) => JSON.stringify({ action: "revise", reason });
const start = (limit = 12) => ({
  goal: "Review shipping policy",
  employee,
  id: randomUUID(),
  limit,
  due: "",
  recall: false,
});
function fixture(queue: (string | Outcome)[]) {
  const lab = new Lab(":memory:"),
    prompts: string[] = [];
  const runner = new Runner(
    lab,
    async (_, p) => {
      prompts.push(p);
      const next = queue.shift();
      return typeof next === "object" ? next : { status: "ok", tokens: 8, text: next };
    },
    20,
    480000,
  );
  const c = new Conversations(runner),
    desk = new OfficeService(c);
  return { lab, prompts, runner, c, desk };
}
test("a manager-assigned draft recovers invalid output without owner input", async () => {
  const invalid: Outcome = { status: "error", failure: "malformed-output" };
  const queue = [
    "",
    invalid,
    JSON.stringify({ action: "guide", reason: "Write a short plain-text summary from the reference." }),
    "Standard shipping takes three days.",
    JSON.stringify({ action: "finish", reason: "The draft matches the supplied policy." }),
  ];
  const { desk, c, lab, prompts } = fixture(queue);
  try {
    const name = c.people(o).find((person) => person.id === employee)!.name;
    queue[0] = JSON.stringify({
      action: "assign",
      employee: name,
      task: "Extract verified delivery conditions",
      criteria: "Use only the supplied reference",
      reason: "A specialist can summarize this source",
    });
    desk.start(o, { ...start(5), employee: "", attachment: "Standard shipping takes three days." });
    await desk.resume();
    const [p] = desk.list(o);
    assert.equal(p.state, "Ready");
    assert.equal(p.used, 5);
    assert.equal(p.question, undefined);
    assert.equal(p.tickets[0].assignedBy, p.manager);
    assert.equal(p.receipts?.[1].result, "Sent invalid worker response to manager for guidance");
    assert.equal(p.receipts?.[2].actor, p.manager);
    assert.match(prompts[3], /short plain-text summary/);
    assert.equal(p.summary, "The draft matches the supplied policy.");
  } finally {
    lab.db.close();
  }
});
test("an owner-assigned draft keeps its manual recovery path", async () => {
  const { desk, lab, prompts } = fixture([{ status: "error", failure: "malformed-output" }]);
  try {
    desk.start(o, start(5));
    await desk.resume();
    const [p] = desk.list(o);
    assert.equal(p.state, "Needs input");
    assert.equal(p.tickets[0].assignedBy, "Owner");
    assert.equal(p.clarification, undefined);
    assert.equal(prompts.length, 1);
  } finally {
    lab.db.close();
  }
});
test("mixed lead and manager returns stop automatic work across restart, handoff and later rejection", async () => {
  const { desk, runner, lab, c, prompts } = fixture([
    "unreviewed",
    reject("Add a source"),
    "PRIVATE_PREVIOUS_DRAFT",
    JSON.stringify({ action: "approve", reason: "Cited" }),
    reject("Clarify dates"),
    "Fresh draft",
    reject("Missing link"),
  ]);
  try {
    const lead = runner.team
      .apply(o, { kind: "ownerHire", role: "Reviewer", name: "Rae" })
      .employees.at(-1)!;
    const peer = runner.team
      .apply(o, { kind: "ownerHire", role: "Researcher", name: "Sam" })
      .employees.at(-1)!;
    const [a, b, d] = chart(c, o);
    organize(c, o, [{ ...a, lead: lead.name }, b, d], true);
    desk.start(o, start());
    await desk.resume();
    const next = new OfficeService(new Conversations(runner));
    await next.resume();
    await next.resume();
    const [p] = next.list(o);
    assert.equal(p.state, "Needs input");
    assert.equal(p.used, 5);
    assert.equal(prompts.length, 5);
    const events = p.log.filter((e) => e.returned);
    assert.deepEqual(
      events.map((e) => [e.person, e.text]),
      [
        [lead.id, "Add a source"],
        [p.manager, "Clarify dates"],
      ],
    );
    assert.equal(p.reviewPause?.digest, hashText("PRIVATE_PREVIOUS_DRAFT"));
    assert.equal(p.tickets[0].output, "PRIVATE_PREVIOUS_DRAFT");
    for (const e of events)
      assert.ok(
        p.receipts?.some((r) => r.event === e.event && r.actor === e.person),
      );
    const action = {
      id: p.id,
      revision: p.revision,
      op: "delegate",
      text: "Write fresh copy from verified dates",
      employee: peer.id,
      ticket: p.tickets[0].id,
      digest: p.reviewPause?.digest,
    };
    for (const patch of [
      { op: "continue" },
      { op: "accept" },
      { op: "approve" },
      { digest: "fake" },
      { ticket: "other" },
      { revision: 0 },
      { extraRuns: 1 },
      { text: " " },
    ])
      assert.throws(() => next.change(o, { ...action, ...patch }));
    assert.deepEqual(next.list(o)[0].reviewPause, p.reviewPause);
    next.change(o, action);
    assert.equal(next.list(o)[0].reviewPause, undefined);
    assert.throws(() => next.change(o, action));
    await next.resume();
    assert.doesNotMatch(prompts[5], /PRIVATE_PREVIOUS_DRAFT/);
    assert.match(prompts[5], /Write fresh copy/);
    const [again] = next.list(o);
    assert.equal(again.state, "Needs input");
    assert.equal(prompts.length, 7);
    assert.equal(again.log.filter((e) => e.returned).length, 3);
    assert.equal(again.tickets[0].id, p.tickets[0].id);
    next.change(o, { id: p.id, revision: again.revision, op: "cancel" });
    await next.resume();
    assert.equal(next.list(o)[0].state, "Canceled");
    assert.equal(prompts.length, 7);
  } finally {
    lab.db.close();
  }
});
test("short allowance needs explicit bounded extension and cannot exceed twenty", async () => {
  const { lab, desk, prompts } = fixture([
    "v1",
    reject("Add terms"),
    "v2",
    JSON.stringify({ action: "finish", reason: "Accepted" }),
  ]);
  try {
    desk.start(o, start(2));
    await desk.resume();
    const [p] = desk.list(o);
    assert.equal(p.used, 2);
    assert.equal(p.state, "Needs input");
    const change = {
      op: "revise",
      revision: p.revision,
      id: p.id,
      digest: p.reviewPause?.digest,
      ticket: p.tickets[0].id,
      text: "Add cancellation terms",
    };
    for (const extraRuns of [undefined, 1, 4])
      assert.throws(() => desk.change(o, { ...change, extraRuns }));
    assert.equal(desk.list(o)[0].limit, 2);
    desk.change(o, { ...change, extraRuns: 2 });
    await desk.resume();
    const [ready] = desk.list(o);
    assert.equal(ready.state, "Ready");
    assert.equal(ready.limit, 4);
    assert.equal(ready.reviewPause, undefined);
    desk.change(o, {
      op: "accept",
      id: ready.id,
      revision: ready.revision,
      digest: desk.currentReview(o, ready),
    });
    const [complete] = desk.list(o);
    assert.equal(complete.state, "Complete");
    assert.equal(complete.reviewPause, undefined);
    for (const op of ["continue", "revise", "delegate"])
      assert.throws(() =>
        desk.change(o, {
          op,
          id: complete.id,
          revision: complete.revision,
          text: "Cannot reopen",
        }),
      );
    assert.equal(prompts.length, 4);
    desk.start(o, start(20));
    const [full] = desk.list(o);
    full.used = 20;
    desk.decide(o, full, "last draft");
    desk.decide(o, full, reject("Add verification"));
    desk.save(o, full);
    assert.throws(
      () =>
        desk.change(o, {
          ...change,
          id: full.id,
          revision: full.revision,
          digest: full.reviewPause?.digest,
          ticket: full.tickets[0].id,
          extraRuns: 2,
        }),
      /20 run/,
    );
    assert.equal(desk.list(o)[0].tickets[0].output, "last draft");
  } finally {
    lab.db.close();
  }
});
test("a separate downstream ticket gets its own correction allowance", async () => {
  const { desk, runner, lab, prompts } = fixture([
    "initial",
    reject("Include regions"),
    "Canada",
    JSON.stringify({
      action: "handoff",
      employee: "Sam",
      reason: "Next",
      task: "Write headline",
      criteria: "Short",
    }),
    "too long",
    reject("Shorten"),
    "Local delivery",
    JSON.stringify({ action: "finish", reason: "Done" }),
  ]);
  try {
    runner.team.apply(o, {
      kind: "ownerHire",
      role: "Researcher",
      name: "Sam",
    });
    desk.start(o, { ...start(), followUp: "Write headline" });
    await desk.resume();
    const [p] = desk.list(o);
    assert.equal(p.state, "Ready");
    assert.equal(p.tickets.length, 2);
    assert.equal(prompts.length, 8);
    for (const t of p.tickets)
      assert.equal(
        p.log.filter((e) => e.returned && e.ticket === t.id).length,
        1,
      );
  } finally {
    lab.db.close();
  }
});
test("resuming at a run boundary keeps the assigned reviewer before the general manager", async () => {
  const { desk, c, runner, lab, prompts } = fixture([
    "Draft",
    JSON.stringify({ action: "approve", reason: "Checked" }),
    JSON.stringify({ action: "finish", reason: "Accepted" }),
  ]);
  try {
    const lead = runner.team
      .apply(o, { kind: "ownerHire", role: "Reviewer", name: "Rae" })
      .employees.at(-1)!;
    const [a, b] = chart(c, o);
    organize(c, o, [{ ...a, lead: lead.name }, b], true);
    desk.start(o, start(2));
    const [p] = desk.list(o);
    await desk.advance(o, p);
    assert.equal(p.actor, lead.id);
    desk.block(p, "Check before review");
    desk.save(o, p);
    desk.change(o, {
      id: p.id,
      revision: p.revision,
      op: "continue",
      text: "Proceed with review",
    });
    assert.equal(desk.list(o)[0].actor, lead.id);
    await desk.resume();
    const [held] = desk.list(o);
    assert.equal(held.state, "Needs input");
    assert.equal(held.used, 2);
    desk.change(o, {
      id: p.id,
      revision: held.revision,
      increase: (() => {
        const { amount, signature, expires } =
          desk.view(o).projects[0].runOffer!;
        return { amount, signature, expires };
      })(),
      op: "continue",
      text: "Finish the review",
    });
    await desk.resume();
    const [ready] = desk.list(o);
    assert.equal(ready.state, "Ready");
    assert.equal(prompts.length, 3);
    assert.deepEqual(ready.tickets[0].reviewers, [lead.id, p.manager]);
  } finally {
    lab.db.close();
  }
});

test("an unchanged automatic correction stops before another review and retains the exact draft", async () => {
  const original = "Open Monday\nCheck time";
  const { lab, desk, runner, prompts } = fixture([
    original,
    reject("Confirm Tuesday"),
    "Open Monday\r\nCheck time ",
    "Open Tuesday",
    JSON.stringify({ action: "finish", reason: "Updated" }),
  ]);
  try {
    desk.start(o, start());
    await desk.resume();
    const next = new OfficeService(new Conversations(runner));
    await next.resume();
    const [p] = next.list(o);
    assert.equal(prompts.length, 3);
    assert.match(prompts[2], /Confirm Tuesday/);
    assert.match(prompts[2], /returnedDraft":"Open Monday/);
    assert.equal(p.used, 3);
    assert.equal(p.state, "Needs input");
    assert.equal(p.reviewPause?.unchanged, true);
    assert.equal(p.reviewPause?.digest, hashText(original));
    assert.equal(p.tickets[0].output, original);
    assert.equal(p.log.filter((x) => x.kind === "draft").length, 1);
    assert.equal(p.receipts?.length, 3);
    const action = {
      id: p.id,
      revision: p.revision,
      op: "revise",
      ticket: p.tickets[0].id,
      digest: p.reviewPause?.digest,
      text: "Owner confirms Tuesday",
    };
    assert.throws(() => next.change(o, { ...action, op: "continue" }));
    next.change(o, action);
    await next.resume();
    assert.equal(next.list(o)[0].state, "Ready");
    assert.equal(prompts.length, 5);
    assert.doesNotMatch(prompts[3], /returnedDraft|Open Monday/);
  } finally {
    lab.db.close();
  }
});

test("manager continuation can make another corrected draft after two distinct review returns", async () => {
  const queue = [
    "",
    "Draft one", reject("Add proof"), "Draft two", reject("Clarify scope"),
    "Draft three", reject("Use the verified figure"), "Draft four",
    JSON.stringify({ action: "finish", reason: "The verified figure is included." }),
  ];
  const { lab, desk, prompts, c } = fixture(queue);
  try {
    const employeeName = c.people(o).find((person) => person.id === employee)!.name;
    queue[0] = JSON.stringify({ action: "assign", employee: employeeName,
      task: "Summarize the verified figure", criteria: "Include 42 and its source.",
      reason: "A specialist can prepare the internal summary." });
    desk.start(o, { ...start(9), employee: "", attachment: "Verified figure: 42." });
    const [p] = desk.list(o);
    const goalId = randomUUID();
    p.ongoing = { goalId, slot: 1, maxAssignments: 1 } as NonNullable<typeof p.ongoing>;
    desk.save(o, p);
    lab.db.prepare("INSERT INTO ongoing_goals(office,version,body) VALUES(?,0,?)").run(o, JSON.stringify({
      id: goalId, goal: p.goal, status: "Active", maxAssignments: 1,
      managerContinuation: true, runCap: 9, projects: [p.id],
    }));
    await desk.resume();
    const [finished] = desk.list(o);
    assert.equal(finished.state, "Ready");
    assert.equal(finished.used, 9);
    assert.equal(finished.log.filter((entry) => entry.returned && entry.ticket === finished.tickets[0].id).length, 3);
    assert.equal(prompts.length, 9);
  } finally {
    lab.db.close();
  }
});

for (const changeWriter of [true, false])
  test(
    "correction budget follows " +
      (changeWriter ? "replacement" : "original") +
      " writer",
    async () => {
      const { lab, desk, runner, c, prompts } = fixture([
        "First text",
        reject("Fix dates"),
        "Corrected",
        ...(changeWriter
          ? []
          : [JSON.stringify({ action: "approve", reason: "Checked" })]),
        JSON.stringify({ action: "finish", reason: "Verified" }),
      ]);
      try {
        const lead = runner.team
          .apply(o, { kind: "ownerHire", role: "Reviewer", name: "Rae" })
          .employees.at(-1)!;
        const peer = runner.team
          .apply(o, { kind: "ownerHire", role: "Researcher", name: "Sam" })
          .employees.at(-1)!;
        const [a, b, d] = chart(c, o);
        organize(c, o, [{ ...a, lead: lead.name }, b, d], true);
        desk.start(o, start(4));
        await desk.resume();
        const [p] = desk.list(o);
        assert.equal(p.used, 2);
        assert.match(p.reason!, /3 more runs/);
        const action = {
          id: p.id,
          revision: p.revision,
          op: "revise",
          ticket: p.tickets[0].id,
          digest: p.reviewPause?.digest,
          text: "Verify dates",
        };
        assert.throws(() => desk.change(o, action), /enough runs/);
        const delegate = { ...action, op: "delegate", employee: peer.id };
        assert.throws(
          () => desk.change(o, { ...delegate, extraRuns: 1 }),
          /enough runs/,
        );
        desk.change(o, changeWriter ? delegate : { ...action, extraRuns: 1 });
        await desk.resume();
        assert.equal(desk.list(o)[0].state, "Ready");
        assert.equal(prompts.length, changeWriter ? 4 : 5);
        assert.doesNotMatch(prompts[2], /First text/);
      } finally {
        lab.db.close();
      }
    },
  );

test("replacing a correction removes the previous automatic draft and feedback", async () => {
  const { lab, desk, prompts } = fixture([
    "FIRST_DRAFT",
    reject("Old feedback"),
    "Updated",
    JSON.stringify({ action: "finish", reason: "Verified" }),
  ]);
  try {
    desk.start(o, start());
    const [p] = desk.list(o);
    await desk.advance(o, p);
    await desk.advance(o, p);
    assert.equal(p.tickets[0].automaticCorrection, true);
    desk.change(o, {
      id: p.id,
      revision: p.revision,
      op: "replace",
      text: "Use the new dates",
    });
    await desk.resume();
    assert.match(prompts[2], /Use the new dates/);
    assert.doesNotMatch(prompts[2], /FIRST_DRAFT|returnedDraft|Old feedback/);
  } finally {
    lab.db.close();
  }
});

test("a document correction does not reinsert the released draft or private source", async () => {
  const text = "PRIVATE_SAMPLE",
    draft = "PRIVATE_ANSWER";
  const { lab, desk, prompts } = fixture([
    draft,
    reject("Review dates"),
    "New summary",
    JSON.stringify({ action: "finish", reason: "Verified" }),
  ]);
  try {
    desk.start(o, {
      ...start(),
      document: {
        employee,
        text,
        confirm: true,
        name: "terms.md",
        fileHash: hashText(text),
        excerptHash: hashText(text),
        first: 1,
        last: 1,
      },
    });
    await desk.resume();
    const [p] = desk.list(o);
    desk.change(o, {
      id: p.id,
      revision: p.revision,
      op: "releaseDraft",
      digest: hashText(draft),
      release: "RELEASED_TEXT",
    });
    await desk.resume();
    assert.match(prompts[1], /RELEASED_TEXT/);
    assert.match(prompts[2], /Review dates/);
    assert.doesNotMatch(
      prompts[2],
      /returnedDraft|RELEASED_TEXT|PRIVATE_SAMPLE|PRIVATE_ANSWER/,
    );
  } finally {
    lab.db.close();
  }
});

test("two returns reach only the project manager and advice cannot resume or expose a draft", async () => {
  const { lab, desk, runner, prompts } = fixture([
    "PRIVATE_DRAFT_FIRST",
    reject("PRIVATE_COMMENT_FIRST"),
    "PRIVATE_DRAFT_SECOND",
    reject("PRIVATE_COMMENT_SECOND"),
    "Choose a correction.",
    "Direct suggestion.",
  ]);
  try {
    desk.start(o, start());
    await desk.resume();
    const restored = new OfficeService(new Conversations(runner));
    const p = restored.view(o).projects[0];
    assert.equal(p.reviewReturns, 2);
    assert.equal(prompts.length, 4);
    const before = restored.list(o);
    const ask = (text: string, person = p.manager, revision = p.revision) =>
      restored.projectThread(o, {
        kind: "projectThread",
        person,
        project: p.id,
        turn: { id: randomUUID(), revision, text },
      });
    await assert.rejects(ask("Project status", employee));
    await assert.rejects(ask("Project status", p.manager, p.revision - 1));
    const snapshot = await ask("Project status");
    assert.match(
      snapshot.history.at(-1)?.reply ?? "",
      /Escalated to me after 2 returns/,
    );
    assert.equal(prompts.length, 4);
    for (const person of [p.manager, employee]) {
      await restored.act(o, {
        kind: "ask",
        person,
        id: randomUUID(),
        text: "What do you need from me?",
      });
      const reply = restored.c.history(o, person).at(-1)?.reply ?? "";
      assert.equal(
        reply.includes("Escalated after 2 returns"),
        person === p.manager,
      );
    }
    assert.equal(prompts.length, 4);
    await ask("What could I do next about this repeated rejection?");
    await restored.act(o, {
      kind: "ask",
      person: p.manager,
      id: randomUUID(),
      text: "Suggest ways to get unstuck.",
    });
    assert.equal(prompts.length, 6);
    for (const prompt of prompts.slice(4)) {
      assert.match(prompt, /reviewReturns":2/);
      assert.doesNotMatch(prompt, /PRIVATE_DRAFT|PRIVATE_COMMENT/);
    }
    assert.deepEqual(restored.list(o), before);
    const altered = structuredClone(before[0]);
    altered.tickets.at(-1)!.output = "Tampered";
    restored.save(o, altered);
    assert.equal(restored.view(o).projects[0].reviewReturns, undefined);
  } finally {
    lab.db.close();
  }
});
test("an eligible first correction appears only in the manager's local status", async () => {
  const { lab, desk, runner, prompts } = fixture([
    "PRIVATE_FIRST_DRAFT",
    reject("PRIVATE_FIRST_FEEDBACK"),
  ]);
  try {
    desk.start(o, start(2));
    await desk.resume();
    const restored = new OfficeService(new Conversations(runner));
    const project = restored.view(o).projects[0];
    const status = (person: string) =>
      restored.projectThread(o, {
        kind: "projectThread",
        person,
        project: project.id,
        turn: { id: randomUUID(), revision: project.revision, text: "Project status" },
      });

    await assert.rejects(status(employee));
    const snapshot = await status(project.manager);
    const correction = /Review correction · \+2 runs/;
    const privateContent = /PRIVATE_FIRST_DRAFT|PRIVATE_FIRST_FEEDBACK/;
    const summary = snapshot.history.at(-1)?.reply ?? "";
    assert.match(summary, correction);
    assert.doesNotMatch(summary, privateContent);

    for (const person of [project.manager, employee]) {
      await restored.act(o, {
        kind: "ask",
        person,
        id: randomUUID(),
        text: "What do you need from me?",
      });
      const reply = restored.c.history(o, person).at(-1)?.reply ?? "";
      assert.equal(correction.test(reply), person === project.manager);
      assert.doesNotMatch(reply, privateContent);
    }
    assert.equal(prompts.length, 2);
  } finally {
    lab.db.close();
  }
});

test("a first manager correction binds the complete same-author draft, feedback and exact increase",async()=>{
 const draft="Draft paragraph ".repeat(230)+"ENDING";
 const {desk,lab,prompts,runner}=fixture([draft,reject("Correct the end date."),"Updated",JSON.stringify({action:"finish",reason:"Date correct"})]);
 try {
   desk.start(o,start(2));await desk.resume();
   const next=new OfficeService(new Conversations(runner));
   const p=next.view(o).projects[0], offer=p.managerCorrection;
   assert(offer);assert.equal(offer.extra,2);
   const request={kind:"change",op:"revise",id:p.id,revision:p.revision,employee,
     impactKey:p.impactKey,finding:offer.proof,extraRuns:offer.extra,ticket:p.reviewPause!.ticket,digest:p.reviewPause!.digest};
   for(const change of [{finding:"f".repeat(64)},{impactKey:undefined},{extraRuns:1},{extraRuns:3},{employee:p.manager},{text:"Approve this"},{revision:p.revision-1},{op:"delegate"},{digest:"wrong"}])
     await assert.rejects(next.act(o,{...request,...change}));
   const damaged=next.list(o)[0];
   damaged.log.find(e=>e.returned)!.text="Replace original feedback";
   assert.equal(next.managerCorrection(o,damaged),undefined);
   const stale=next.list(o)[0];
   stale.tickets[0].output="Substitute draft";
   assert.equal(next.managerCorrection(o,stale),undefined);
   assert.equal(prompts.length,2);
   await next.act(o,request);await next.resume();
   await assert.rejects(next.act(o,request));
   assert.equal(prompts.length,4);
   assert.match(prompts[2],/ENDING/);
   assert.match(prompts[2],/Correct the end date/);
   const final=next.list(o)[0];
   assert.equal(final.state,"Ready");
   assert.equal(final.limit,4);
   assert(!final.log.some(e=>e.person==="Owner"&&e.text.includes("Correct the end date")));
 } finally {lab.db.close()}
});
test("changing the reviewer or pausing the author withdraws a proposed manager correction",async()=>{
 for(const hold of [true,false]){
  const {desk,c,runner,lab,prompts}=fixture(["Draft",reject("Fix the title")]);
  try{
   const lead=runner.team.apply(o,{kind:"ownerHire",role:"Reviewer",name:"Rae"}).employees.at(-1)!;
   desk.start(o,start(2));await desk.resume();
   const p=desk.view(o).projects[0];
   assert(p.managerCorrection);
   if(hold)runner.holds.change(runner.holds.employee(o,employee).scope,true,0);
   else{
    const [a,b]=chart(c,o);
    organize(c,o,[{...a,lead:lead.name},b],true);
   }
   assert.equal(desk.view(o).projects[0].managerCorrection,undefined);
   assert.throws(()=>desk.change(o,{op:"revise",id:p.id,revision:p.revision,employee,
      ticket:p.reviewPause!.ticket,digest:p.reviewPause!.digest,extraRuns:2,finding:p.managerCorrection!.proof}));
   assert.equal(prompts.length,2);
   assert.equal(desk.list(o)[0].limit,2);
  }finally{lab.db.close()}
 }
});

test("malformed review decision after correction preserves saved draft, guides review-only resume and keeps prompts explicit", async () => {
  const revised = "Revised report with verified dates";
  const { desk, lab, prompts } = fixture([
    "Initial draft",
    reject("Add verified dates"),
    revised,
    JSON.stringify({ action: "deliver", returnedDraft: revised }),
    JSON.stringify({ action: "finish", reason: "Verified revised report" }),
  ]);
  try {
    desk.start(o, start(4));
    await desk.resume();
    const [blocked] = desk.list(o);
    assert.equal(prompts.length, 4);
    assert.equal(blocked.state, "Needs input");
    assert.equal(blocked.actor, blocked.manager);
    assert.equal(blocked.used, 4);
    assert.equal(blocked.tickets[0].output, revised);
    assert.equal(blocked.tickets[0].accepted, undefined);
    assert.deepEqual(blocked.tickets[0].reviewers, []);
    assert.equal(blocked.summary, undefined);
    assert.equal(blocked.approval, undefined);
    assert.match(blocked.reason!, /manager did not return a valid review decision/i);
    assert.match(blocked.reason!, /draft is saved/i);
    assert.match(blocked.reason!, /resume to retry the review/i);
    assert.match(blocked.reason!, /extra allowance/i);
    assert.doesNotMatch(blocked.reason!, /Check the assignee/);

    // Ordinary drafting, correction drafting and manager review prompts stay explicit.
    assert.match(prompts[0], /plain text or Markdown/i);
    assert.match(prompts[0], /delivery envelope/i);
    assert.match(prompts[0], /"action":"ask"/);
    assert.doesNotMatch(prompts[0], /returnedDraft/);
    assert.match(prompts[2], /returnedDraft/);
    assert.match(prompts[2], /plain text or Markdown/i);
    assert.match(prompts[2], /never wrapped in JSON/i);
    for (const reviewPrompt of [prompts[1], prompts[3]]) {
      assert.match(reviewPrompt, /"action":"finish","reason":/);
      assert.match(reviewPrompt, /"action":"revise","reason":/);
      assert.match(reviewPrompt, /"action":"ask","reason":/);
      assert.match(reviewPrompt, /never imitate JSON envelopes/i);
      assert.match(reviewPrompt, /Never use handoff/);
      assert.doesNotMatch(reviewPrompt, /"employee":"exact employee name"/);
    }

    // Strict validation never translates deliver into finish or mutates the saved draft.
    const reviewCheck = structuredClone(blocked);
    reviewCheck.state = "Review";
    assert.throws(() =>
      desk.decide(
        o,
        reviewCheck,
        JSON.stringify({ action: "deliver", reason: "Looks good" }),
      ),
    );
    assert.equal(reviewCheck.tickets[0].output, revised);
    assert.equal(reviewCheck.tickets[0].accepted, undefined);
    assert.deepEqual(reviewCheck.tickets[0].reviewers, []);

    const offer = desk.view(o).projects[0].runOffer!;
    assert.equal(offer.amount, 1);
    assert.equal(offer.stage, "the remaining review");
    desk.change(o, {
      id: blocked.id,
      revision: blocked.revision,
      op: "continue",
      text: "Retry manager review",
      increase: {
        amount: offer.amount,
        signature: offer.signature,
        expires: offer.expires,
      },
    });
    assert.equal(desk.list(o)[0].state, "Review");
    assert.equal(desk.list(o)[0].actor, blocked.manager);
    await desk.resume();

    const [ready] = desk.list(o);
    assert.equal(prompts.length, 5);
    assert.equal(ready.state, "Ready");
    assert.equal(ready.used, 5);
    assert.equal(ready.tickets[0].output, revised);
    assert.equal(ready.summary, "Verified revised report");
    assert.equal(ready.approval, undefined);
    assert.deepEqual(
      ready.receipts?.map((r) => [r.stage, r.actor]),
      [
        ["Assigned", employee],
        ["Review", ready.manager],
        ["Assigned", employee],
        ["Review", ready.manager],
        ["Review", ready.manager],
      ],
    );
    desk.change(o, {
      id: ready.id,
      revision: ready.revision,
      op: "accept",
      digest: desk.currentReview(o, ready),
    });
    assert.equal(desk.list(o)[0].state, "Complete");
  } finally {
    lab.db.close();
  }
});

test("supervisor invalid review keeps review chain intact and review prompts vary by actor and follow-up", async () => {
  const leadFlow = fixture([
    "Draft for lead review",
    JSON.stringify({ action: "finish", reason: "Trying to finish early" }),
    JSON.stringify({ action: "approve", reason: "Verified by lead" }),
    JSON.stringify({ action: "finish", reason: "Manager confirmed" }),
  ]);
  try {
    const jo = leadFlow.runner.team
      .apply(o, { kind: "ownerHire", role: "Researcher", name: "Jo" })
      .employees.at(-1)!;
    const [a, b] = chart(leadFlow.c, o);
    organize(leadFlow.c, o, [{ ...a, lead: jo.name }, b], true);
    leadFlow.desk.start(o, start(6));
    await leadFlow.desk.resume();

    const [blocked] = leadFlow.desk.list(o);
    assert.equal(leadFlow.prompts.length, 2);
    assert.equal(blocked.state, "Needs input");
    assert.equal(blocked.actor, jo.id);
    assert.equal(blocked.tickets[0].output, "Draft for lead review");
    assert.deepEqual(blocked.tickets[0].reviewers, []);
    assert.match(blocked.reason!, /supervisor did not return a valid review decision/i);
    assert.match(blocked.reason!, /draft is saved/i);
    assert.match(blocked.reason!, /resume to retry the review/i);
    assert.doesNotMatch(blocked.reason!, /Check the assignee/);
    assert.match(leadFlow.prompts[1], /"action":"approve","reason":/);
    assert.match(leadFlow.prompts[1], /"action":"revise","reason":/);
    assert.match(leadFlow.prompts[1], /"action":"ask","reason":/);
    assert.match(leadFlow.prompts[1], /Never use finish or handoff/);
    assert.doesNotMatch(leadFlow.prompts[1], /"employee":"exact employee name"/);

    leadFlow.desk.change(o, {
      id: blocked.id,
      revision: blocked.revision,
      op: "continue",
      text: "Retry supervisor review",
    });
    assert.equal(leadFlow.desk.list(o)[0].state, "Review");
    assert.equal(leadFlow.desk.list(o)[0].actor, jo.id);
    await leadFlow.desk.resume();

    const [ready] = leadFlow.desk.list(o);
    assert.equal(leadFlow.prompts.length, 4);
    assert.equal(ready.state, "Ready");
    assert.deepEqual(ready.tickets[0].reviewers, [jo.id, ready.manager]);
    assert.deepEqual(
      ready.receipts?.map((r) => [r.stage, r.actor]),
      [
        ["Assigned", employee],
        ["Review", jo.id],
        ["Review", jo.id],
        ["Review", ready.manager],
      ],
    );
  } finally {
    leadFlow.lab.db.close();
  }

  const followUpFlow = fixture([
    JSON.stringify({
      action: "assign",
      employee: "Maya Chen",
      task: "Draft policy",
      criteria: "Cite sources",
      reason: "Best fit",
    }),
    "Draft policy text",
    JSON.stringify({ action: "approve", reason: "Checked by reviewer" }),
    JSON.stringify({ action: "finish", reason: "Complete without follow-up" }),
  ]);
  try {
    const reviewer = followUpFlow.runner.team
      .apply(o, { kind: "ownerHire", role: "Reviewer", name: "Rae" })
      .employees.at(-1)!;
    followUpFlow.runner.team.apply(o, {
      kind: "ownerHire",
      role: "Researcher",
      name: "Sam",
    });
    const [a, b, d] = chart(followUpFlow.c, o);
    organize(followUpFlow.c, o, [{ ...a, lead: reviewer.name }, b, d], true);
    followUpFlow.desk.start(o, {
      ...start(6),
      employee: "",
      followUp: "Fact check",
    });
    await followUpFlow.desk.resume();

    assert.equal(followUpFlow.prompts.length, 4);
    assert.equal(followUpFlow.desk.list(o)[0].state, "Ready");
    // Planning prompt keeps its existing planning schema.
    assert.match(
      followUpFlow.prompts[0],
      /"action":"\.\.\.","employee":"exact employee name"/,
    );
    // Pure Reviewer cannot consult the manager with ask.
    assert.match(followUpFlow.prompts[2], /"action":"approve","reason":/);
    assert.match(followUpFlow.prompts[2], /"action":"revise","reason":/);
    assert.match(followUpFlow.prompts[2], /Never use ask\./);
    assert.doesNotMatch(followUpFlow.prompts[2], /"action":"ask"/);
    // Manager review with optional follow-up includes conditional handoff shape.
    assert.match(followUpFlow.prompts[3], /"action":"finish","reason":/);
    assert.match(
      followUpFlow.prompts[3],
      /"action":"handoff","employee":"exact employee name"/,
    );
    assert.match(followUpFlow.prompts[3], /optionalFollowUp/);
    assert.match(followUpFlow.prompts[3], /"action":"ask","reason":/);
  } finally {
    followUpFlow.lab.db.close();
  }
});
