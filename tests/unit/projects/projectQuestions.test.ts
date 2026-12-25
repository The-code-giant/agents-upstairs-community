import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab";
import { Runner } from "../../../server/runtime/runner";
import { OfficeService } from "../../../server/operations/officeService";
import { Conversations } from "../../../server/conversation/conversations";
const o = "studio",
  manager = "studio-manager",
  worker = "studio-researcher";
const ask = (reason: string) => JSON.stringify({ action: "ask", reason });
function setup(replies: string[], thirdCallQuota = false) {
  const lab = new Lab(":memory:"),
    calls: string[] = [];
  const c = new Conversations(
    new Runner(
      lab,
      async (_, p) => {
        calls.push(p);
        if (thirdCallQuota && calls.length === 3)
          return { status: "quota", tokens: 0 };
        return {
          status: "ok",
          tokens: 4,
          text: replies[calls.length - 1] ?? "Unexpected",
        };
      },
      20,
      500000,
    ),
  );
  const b = new OfficeService(c);
  const start = (employee = "", limit = 8) =>
    b.start(o, {
      id: randomUUID(),
      goal: "Draft the guide",
      due: "",
      employee,
      recall: false,
      limit,
    });
  const current = () => b.list(o)[0];
  const answer = () => {
    const p = current();
    return {
      kind: "answerQuestion",
      id: p.id,
      revision: p.revision,
      actor: p.actor,
      question: p.question!.id,
      text: "Canada only",
    };
  };
  return { lab, c, calls, b, start, current, answer };
}
const robinAssignment = {
  task: "Write guide",
  criteria: "One page",
  reason: "Best fit",
};
const delegateToLead = JSON.stringify({
  ...robinAssignment,
  employee: "Maya Chen",
  action: "delegate",
});
const assignToRobin = JSON.stringify({
  ...robinAssignment,
  employee: "Robin",
  action: "assign",
});

function hireRobin(f: ReturnType<typeof setup>) {
  const robin = f.c.r.team
    .apply(o, { kind: "ownerHire", role: "Researcher", name: "Robin" })
    .employees.at(-1)!;
  f.lab.db
    .prepare("INSERT OR REPLACE INTO reporting VALUES(?,?,?,?)")
    .run(o, robin.id, "Research", worker);
  return robin.id;
}

test("delegated planning and review receive manager guidance after reopening", async () => {
  const draft = "Canadian guide for new readers";
  const f = setup([
    delegateToLead,
    ask("Which region?"),
    JSON.stringify({ action: "guide", reason: "Cover Canada only" }),
    assignToRobin,
    draft,
    ask("Which sources count?"),
    JSON.stringify({ action: "guide", reason: "Use official Canadian sources" }),
    JSON.stringify({ action: "approve", reason: "Verified" }),
    JSON.stringify({ action: "finish", reason: "Ready" }),
  ]);
  try {
    const robin = hireRobin(f);
    f.start("", 9);
    let service = f.b;
    for (const [steps, stage, question] of [
      [2, "Planning", "Which region?"],
      [3, "Review", "Which sources count?"],
    ] as const) {
      for (let step = 0; step < steps; step++)
        await service.advance(o, f.current());
      const pending = f.current();
      assert.equal(pending.actor, manager);
      assert.equal(pending.question, undefined);
      assert.equal(pending.leadConsultation?.lead, worker);
      assert.equal(pending.leadConsultation?.stage, stage);
      assert.equal(pending.leadConsultation?.text, question);
      if (stage === "Review") assert.equal(pending.tickets[0].output, draft);

      service = new OfficeService(new Conversations(f.c.r));
      await service.advance(o, f.current());
      assert.equal(f.current().actor, worker);
      assert.equal(f.current().question, undefined);
    }

    await service.resume();
    const completed = f.current();
    assert.equal(completed.state, "Ready");
    assert.equal(completed.question, undefined);
    assert.equal(completed.leadConsultation, undefined);
    assert.equal(completed.tickets[0].output, draft);
    assert.equal(completed.used, 9);
    assert.deepEqual(completed.receipts?.map((receipt) => receipt.actor), [
      manager, worker, manager, worker, robin, worker, manager, worker, manager,
    ]);
    assert.match(f.calls[2], /Which region/);
    assert.match(f.calls[3], /Cover Canada only/);
    assert.match(f.calls[6], /Which sources count/);
    assert.match(f.calls[7], /Use official Canadian sources/);
    assert.ok(f.calls[7].includes(draft));
    assert.ok(f.calls[8].includes(draft));
  } finally {
    f.lab.db.close();
  }
});

for (const stage of ["Planning", "Review"] as const) {
  test(`a repeated delegated ${stage.toLowerCase()} question stops after one consultation`, async () => {
    const draft = "Canadian guide";
    const review = stage === "Review";
    const question = ask("Which sources count?");
    const f = setup([
      delegateToLead,
      ...(review ? [assignToRobin, draft] : []),
      question,
      JSON.stringify({ action: "guide", reason: "Use official sources" }),
      question,
    ]);
    try {
      hireRobin(f);
      f.start("", 9);
      await f.b.resume();
      await new OfficeService(new Conversations(f.c.r)).resume();
      const stopped = f.current();
      assert.equal(f.calls.length, review ? 6 : 4);
      assert.equal(stopped.state, "Needs input");
      assert.equal(stopped.question, undefined);
      assert.equal(stopped.leadConsultation, undefined);
      assert.match(stopped.reason!, /repeated question/i);
      if (review) assert.equal(stopped.tickets[0].output, draft);
    } finally {
      f.lab.db.close();
    }
  });
}

test("delegated planner receives exact answer once after restart, worker and reviewer keep their own stages", async () => {
  const assign = {
    employee: "Robin",
    task: "Write guide",
    criteria: "One page",
    reason: "Best fit",
  };
  const f = setup([
    JSON.stringify({ ...assign, employee: "Maya Chen", action: "delegate" }),
    ask("Which region?"),
    ask("Which market should the guide cover?"),
    JSON.stringify({ ...assign, action: "assign" }),
    ask("Which format?"),
    JSON.stringify({ action: "guide", reason: "Plain text" }),
    "Canadian guide",
    ask("Confirm scope?"),
    ask("Can you confirm the Canadian scope?"),
    JSON.stringify({ action: "approve", reason: "Verified" }),
    JSON.stringify({ action: "finish", reason: "Ready" }),
  ]);
  try {
    hireRobin(f);
    f.start("", 11);
    await f.b.resume();
    assert.equal(f.current().question?.actor, worker);
    assert.equal(f.current().question?.stage, "Planning");
    assert.equal(f.current().question?.text, "Which market should the guide cover?");
    assert.equal(f.calls.length, 3);
    const reopened = new OfficeService(f.c);
    const a = f.answer();
    await f.c.ask(o, worker, "hi", randomUUID());
    await reopened.resume();
    assert.equal(f.calls.length, 3);
    for (const patch of [
      { actor: manager },
      { question: randomUUID() },
      { revision: a.revision - 1 },
      { extra: 1 },
      { op: "releaseDraft" },
      { skills: true },
      { text: "password: bad" },
    ])
      await assert.rejects(reopened.act(o, { ...a, ...patch }));
    await assert.rejects(reopened.act("cloud", a));
    assert.throws(() => reopened.change(o, { ...a, op: "continue" }));
    assert.equal(f.calls.length, 3);
    reopened.answerOwner(o, a);
    assert.equal(f.current().actor, worker);
    assert.equal(f.current().state, "Planning");
    assert.throws(() => f.b.answerOwner(o, a));
    await reopened.resume();
    assert.match(f.calls[3], /Which market should the guide cover/);
    assert.match(f.calls[3], /Canada only/);
    assert.match(f.calls[5], /Which format/);
    assert.match(f.calls[6], /Plain text/);
    assert.equal(f.current().receipts?.[5].actor, manager);
    assert.equal(f.current().question?.stage, "Review");
    assert.equal(f.current().question?.text, "Can you confirm the Canadian scope?");
    assert.equal(f.current().actor, worker);
    reopened.answerOwner(o, { ...f.answer(), text: "Confirmed" });
    await reopened.resume();
    assert.match(f.calls[9], /Can you confirm the Canadian scope/);
    assert.match(f.calls[9], /Confirmed/);
    assert.equal(f.current().state, "Ready");
    assert.equal(f.current().log.filter((e) => e.replyTo).length, 2);
    assert.equal(f.current().used, 11);
    assert.equal(f.calls.length, 11);
  } finally {
    f.lab.db.close();
  }
});
test("explicit cap increase, stale answer, cancellation and duplicate submission", async () => {
  const f = setup([ask("Which audience?"), ask("Which audience?")]);
  try {
    f.start(worker, 1);
    await f.b.resume();
    const first = f.answer();
    assert.throws(() => f.b.answerOwner(o, first));
    assert.equal(f.current().limit, 1);
    const pair = await Promise.allSettled([
      f.b.act(o, { ...first, extra: 1 }),
      f.b.act(o, { ...first, extra: 1 }),
    ]);
    assert.equal(pair.filter((x) => x.status === "fulfilled").length, 1);
    while (f.b.busy) await new Promise((r) => setTimeout(r, 1));
    const second = f.answer();
    assert.notEqual(first.question, second.question);
    assert.equal(f.current().limit, 2);
    assert.throws(() =>
      f.b.answerOwner(o, { ...first, revision: second.revision, extra: 1 }),
    );
    f.b.change(o, { op: "cancel", id: second.id, revision: second.revision });
    assert.equal(f.current().question, undefined);
    await assert.rejects(f.b.act(o, { ...second, extra: 1 }));
    await f.b.resume();
    assert.equal(f.calls.length, 2);
  } finally {
    f.lab.db.close();
  }
});
test("system blocks and malformed requests never become a question or confer authority", async () => {
  const f = setup([
    JSON.stringify({ action: "ask", reason: "Add access?", grant: true }),
  ]);
  try {
    f.start(worker);
    await f.b.resume();
    assert.equal(f.current().state, "Needs input");
    assert.equal(f.current().question, undefined);
    assert.equal(f.current().grants, undefined);
    assert.equal(f.calls.length, 1);
  } finally {
    f.lab.db.close();
  }
});

test("monthly private report stays blocked through replacement, validation and explicit release", async () => {
  const { hashText } = await import("../../../server/projects/projects");
  const month = "2026-10";
  const f = setup([
    JSON.stringify({
      action: "ask",
      reason: "Traffic report?",
      reportMonth: month,
    }),
    JSON.stringify({ action: "reject" }),
    "not a verdict",
    JSON.stringify({ action: "match", month: "2026-09", draft: "Wrong" }),
    JSON.stringify({ action: "match", month, draft: "Private figures" }),
    JSON.stringify({ action: "finish", reason: "Checked" }),
  ]);
  try {
    f.start(worker);
    await f.b.resume();
    const offer = (text = "Month: " + month + "\nPRIVATE_DATA") => {
      const { text: _, ...a } = f.answer();
      return {
        ...a,
        excerptRevision: f.b.view(o).projects[0].reportRevision,
        report: {
          name: "private-payroll.txt",
          employee: worker,
          first: 1,
          last: text.split("\n").length,
          confirm: true,
          text,
          fileHash: hashText(text),
          excerptHash: hashText(text),
        },
      };
    };
    assert.equal(f.current().question?.reportMonth, month);
    assert.throws(() => f.b.answerOwner(o, f.answer()));
    for (const bad of [
      "Month: 2026-09",
      "Month: 2026-10\nMonth: 2026-09",
      "Month: 2026-10\nMonth: 2026-10",
      "Missing header",
    ]) {
      assert.throws(() => f.b.answerOwner(o, offer(bad)));
    }
    const before = offer();
    f.c.r.settings.set(o, worker, { effort: "high" });
    assert.throws(() => f.b.answerOwner(o, before), /processing settings/);
    const hold = f.c.r.holds.employee(o, worker);
    f.c.r.holds.change(hold.scope, true, hold.revision);
    assert.throws(() => f.b.answerOwner(o, offer()));
    f.c.r.holds.change(
      hold.scope,
      false,
      f.c.r.holds.employee(o, worker).revision,
    );
    assert.equal(f.calls.length, 1);
    assert.equal(
      f.lab.db.prepare("SELECT count(*) n FROM private_excerpts").get()?.n,
      0,
    );
    const stale = offer();
    for (let n = 0; n < 4; n++) {
      f.b.answerOwner(o, offer());
      assert.throws(() => f.b.answerOwner(o, stale));
      assert.equal(f.current().document?.state, "Approved");
      await f.b.resume();
      assert.match(f.calls[n + 1], /PRIVATE_DATA/);
      const p = f.current();
      assert.equal(p.state, "Needs input");
      assert.doesNotMatch(
        JSON.stringify(f.b.view(o)),
        /private-payroll|PRIVATE_DATA|Private figures/,
      );
      if (n < 3) {
        assert.equal(p.question?.reportMonth, month);
        assert.equal(
          f.lab.db.prepare("SELECT count(*) n FROM private_excerpts").get()?.n,
          0,
        );
      } else {
        assert.equal(p.document?.state, "Private draft");
        f.b.change(o, {
          id: p.id,
          revision: p.revision,
          op: "releaseDraft",
          digest: p.document?.draftHash,
          release: "Approved trend",
        });
        await f.b.resume();
        assert.match(f.calls.at(-1)!, /Approved trend/);
        assert.doesNotMatch(
          f.calls.at(-1)!,
          /private-payroll|PRIVATE_DATA|Private figures/,
        );
      }
    }
  } finally {
    f.lab.db.close();
  }
});

test("report reassignment invalidates the old request without a file or inference", async () => {
  const f = setup([
    JSON.stringify({
      action: "ask",
      reason: "Which report?",
      reportMonth: "2026-10",
    }),
  ]);
  try {
    const alternate = f.c.r.team
      .apply(o, {
        kind: "ownerHire",
        role: "Researcher",
        name: "Lee",
        specialty: "Analytics",
      })
      .employees.at(-1)!;
    f.start(worker);
    await f.b.resume();
    const { text: _, ...request } = f.answer();
    assert.throws(() => f.b.answerOwner(o, { ...request, reassign: manager }));
    f.b.answerOwner(o, { ...request, reassign: alternate.id });
    const p = f.current();
    assert.equal(p.actor, alternate.id);
    assert.equal(p.state, "Needs input");
    assert.equal(p.question?.reportMonth, "2026-10");
    assert.equal(p.tickets.at(-1)?.employee, alternate.id);
    assert.notEqual(p.question?.id, request.question);
    assert.equal(f.calls.length, 1);
    assert.throws(() =>
      f.b.answerOwner(o, { ...request, reassign: alternate.id }),
    );
    assert.equal(
      f.lab.db.prepare("SELECT count(*) n FROM private_excerpts").get()?.n,
      0,
    );
  } finally {
    f.lab.db.close();
  }
});

test("a single owner-approved peer answers the original writer and manager within the limit", async () => {
  const f = setup([
    ask("What day is stated?"),
    "Friday per line one",
    "Publish date is Friday",
    JSON.stringify({ action: "finish", reason: "Reviewed" }),
  ]);
  try {
    const reader = f.c.r.team
      .apply(o, { kind: "ownerHire", role: "Researcher", name: "Jess" })
      .employees.at(-1)!.id;
    f.b.start(o, {
      id: randomUUID(),
      goal: "Draft the guide",
      attachment: "The event is Friday.",
      employee: worker,
      recall: false,
      limit: 4,
      due: "",
    });
    await f.b.resume();
    const p = f.b.view(o).projects[0];
    const option = p.peerChoices!.options[0];
    assert.equal(option.id, reader);
    assert.equal(p.peerChoices!.runs, 3);
    const a = {
      ...f.answer(),
      text: undefined,
      peer: { id: reader, confirm: true, proof: option.proof },
    };
    for (const bad of [
      { ...a, text: "skip" },
      { ...a, extra: 1 },
      { ...a, peer: { ...a.peer, id: worker } },
      { ...a, peer: { ...a.peer, confirm: false } },
      { ...a, peer: { ...a.peer, proof: "0".repeat(64) } },
    ])
      assert.throws(() => f.b.answerOwner(o, bad));
    assert.equal(f.calls.length, 1);
    f.b.answerOwner(o, a);
    assert.throws(() => f.b.answerOwner(o, a));
    const resumed = new OfficeService(new Conversations(f.c.r));
    await resumed.resume();
    const end = f.current();
    assert.equal(end.state, "Ready");
    assert.equal(end.used, 4);
    assert.deepEqual(
      end.receipts?.map((x) => x.actor),
      [worker, reader, worker, manager],
    );
    assert.equal(end.tickets.length, 1);
    assert.equal(end.reads?.[0].result, "Friday per line one");
    assert.match(f.calls[1], /What day is stated/);
    assert.match(f.calls[1], /The event is Friday/);
    assert.deepEqual(JSON.parse(f.calls[1].split("\n").at(-1)!).data, {
      goal: "Draft the guide",
      reference: "The event is Friday.",
      question: "What day is stated?",
    });
    assert.match(f.calls[2], /Friday per line one/);
    assert.match(f.calls[3], /Friday per line one/);
  } finally {
    f.lab.db.close();
  }
});

test("changed peer settings before approval or dispatch need a fresh decision", async () => {
  const f = setup([
    ask("What day?"),
    "Friday",
    "Draft",
    JSON.stringify({ action: "finish", reason: "Checked" }),
  ]);
  try {
    const id = f.c.r.team
      .apply(o, { kind: "ownerHire", role: "Researcher", name: "Jess" })
      .employees.at(-1)!.id;
    f.b.start(o, {
      id: randomUUID(),
      goal: "Draft the guide",
      attachment: "Friday.",
      employee: worker,
      recall: false,
      limit: 5,
      due: "",
    });
    await f.b.resume();
    const proposal = () => ({
      ...f.answer(),
      text: undefined,
      peer: {
        id,
        confirm: true,
        proof: f.b.view(o).projects[0].peerChoices!.options[0].proof,
      },
    });
    const first = proposal();
    f.c.r.settings.set(o, id, { effort: "medium" });
    assert.throws(() => f.b.answerOwner(o, first), /Review this question/);
    f.b.answerOwner(o, proposal());
    f.c.r.settings.set(o, id, { effort: "high" });
    await f.b.resume();
    const saved = f.b.view(o).projects[0];
    assert.equal(saved.state, "Needs input");
    assert.match(saved.reason!, /processing settings/);
    assert.equal(f.calls.length, 1);
    const retry = {
      id: saved.id,
      revision: saved.revision,
      op: "continue",
      readers: [id],
      text: "Resume the check",
    };
    assert.throws(() => f.b.change(o, retry), /processing settings/);
    f.b.change(o, { ...retry, peerProcessor: saved.peerRetries![0].processor });
    await f.b.resume();
    assert.equal(f.current().state, "Ready");
    assert.equal(f.calls.length, 4);
  } finally {
    f.lab.db.close();
  }
});

test("peer questions stay closed for private context, insufficient runs or missing shared material", async () => {
  for (const overrides of [
    { limit: 3 },
    { recall: true },
    { attachment: "" },
  ]) {
    const f = setup([ask("Which day?")]);
    try {
      const id = f.c.r.team
        .apply(o, { kind: "ownerHire", role: "Researcher", name: "Jess" })
        .employees.at(-1)!.id;
      f.b.start(o, {
        id: randomUUID(),
        goal: "Draft the guide",
        attachment: "Friday",
        employee: worker,
        recall: false,
        limit: 5,
        due: "",
        ...overrides,
      });
      await f.b.resume();
      const p = f.current();
      assert.ok(p.question);
      assert.equal(f.b.view(o).projects[0].peerChoices, undefined);
      assert.throws(() =>
        f.b.answerOwner(o, {
          ...f.answer(),
          text: undefined,
          peer: { id, confirm: true, proof: "0".repeat(64) },
        }),
      );
      assert.deepEqual(f.current(), p);
      assert.equal(f.calls.length, 1);
    } finally {
      f.lab.db.close();
    }
  }
});

const plan=JSON.stringify({action:"assign",employee:"Maya Chen",task:"Prepare guide",criteria:"Cite evidence",reason:"Research"});
const guidance=JSON.stringify({action:"guide",reason:"Use an appendix and flag unknowns."});
const finish=JSON.stringify({action:"finish",reason:"Evidence checked"});
test("internal questions survive restart, manager guides once and reviews the actual draft",async()=>{
  const f=setup([plan,ask("Appendix?"),guidance,"Draft with supported facts",finish]);
  try{
    f.start("",5);
    await f.b.advance(o,f.current());
    await f.b.advance(o,f.current());
    const p=f.current();
    assert.equal(p.actor,manager);
    assert.equal(p.clarification?.worker,worker);
    assert.equal(p.question,undefined);
    assert.equal(p.tickets[0].output,undefined);
    const fresh=new OfficeService(f.c);
    await fresh.resume();
    assert.match(f.calls[2],/Appendix/);
    assert.match(f.calls[3],/flag unknowns/);
    assert.equal(f.current().state,"Ready");
    assert.deepEqual(f.current().receipts?.map(r=>r.actor),[manager,worker,manager,worker,manager]);
    assert.equal(f.current().tickets[0].output,"Draft with supported facts");
    assert.equal(f.current().used,5);
  }finally{f.lab.db.close()}
});
for (const limit of [5, 6]) {
  const retryGuidance = limit === 6;
  test(`manager guidance quota recovery with a ${limit}-call limit`, async () => {
    const draft = "Draft with supported facts";
    const f = setup([
      plan,
      ask("Appendix?"),
      "",
      ...(retryGuidance ? [guidance] : []),
      draft,
      finish,
    ], true);
    try {
      f.start("", limit);
      await f.b.advance(o, f.current());
      await f.b.advance(o, f.current());
      await f.b.advance(o, f.current());

      const pending = f.current();
      assert.equal(pending.actor, manager);
      assert.equal(pending.clarification?.worker, worker);
      assert.equal(pending.used, 2);
      assert.equal(f.calls.length, 3);
      assert.match(f.calls[2], /Appendix/);

      const reopened = new OfficeService(f.c);
      await reopened.advance(o, f.current());
      assert.equal(f.calls.length, 3);
      assert.equal(f.current().used, 2);

      f.lab.db.exec("UPDATE holds SET until_ms=0");
      await reopened.resume();

      const completed = f.current();
      assert.equal(completed.state, "Ready");
      assert.equal(completed.clarification, undefined);
      assert.equal(completed.tickets[0].output, draft);
      assert.equal(completed.used, limit);
      assert.equal(f.calls.length, limit);
      assert.deepEqual(completed.receipts?.map((receipt) => receipt.actor), [
        manager,
        worker,
        manager,
        worker,
        manager,
      ]);
      if (retryGuidance) {
        assert.match(f.calls[3], /Appendix/);
        assert.match(f.calls[4], /flag unknowns/);
      } else {
        assert.match(f.calls[3], /compact appendix/);
        assert.equal(completed.receipts?.[2].result, "Provider limit");
        assert.doesNotMatch(f.calls[3], /flag unknowns/);
      }
      assert.ok(f.calls.at(-1)?.includes(draft));
    } finally {
      f.lab.db.close();
    }
  });
}
test("a legacy question can return to the team without consuming the last review slot",async()=>{
  const f=setup([ask("Format?"),"Supported draft",finish]);
  try{
    f.start(worker,3);
    await f.b.resume();
    const a={...f.answer(),text:undefined,manager:true};
    assert.throws(()=>f.b.answerOwner(o,{...a,extra:1}));
    assert.throws(()=>f.b.answerOwner(o,{...a,revision:a.revision-1}));
    f.b.answerOwner(o,a);
    assert.throws(()=>f.b.answerOwner(o,a));
    await f.b.resume();
    assert.match(f.calls[1],/compact appendix/);
    assert.equal(f.current().state,"Ready");
    assert.equal(f.current().used,3);
  }finally{f.lab.db.close()}
});
test("a second specialist question stops once without looping or creating another owner question",async()=>{
  const f=setup([plan,ask("Appendix?"),guidance,ask("Appendix?")]);
  try{
    f.start();
    await f.b.resume();await f.b.resume();
    assert.equal(f.calls.length,4);
    assert.equal(f.current().question,undefined);
    assert.match(f.current().reason!,/repeated question/);
    assert.equal(f.current().tickets[0].output,undefined);
  }finally{f.lab.db.close()}
});
test("manager may escalate a missing owner fact but cannot grant authority",async()=>{
  for(const reply of [ask("Which private region?"),JSON.stringify({action:"guide",reason:"Go",grant:true})]){
    const f=setup([plan,ask("Missing region?"),reply]);
    try{
      f.start();await f.b.resume();
      assert.equal(f.current().state,"Needs input");
      assert.equal(f.current().actor,worker);
      assert.equal(f.current().clarification,undefined);
      assert.equal(f.current().question?.text,reply.includes("grant")?undefined:"Which private region?");
      assert.equal(f.calls.length,3);
    }finally{f.lab.db.close()}
  }
});
test("pause, cancellation and owner replacement cannot leave an orphaned manager request",async()=>{
  for(const op of ["pause","cancel","replace"]){
    const f=setup([plan,ask("Which format?"),"Revised draft",finish]);
    try{
      f.start();
      await f.b.advance(o,f.current());
      await f.b.advance(o,f.current());
      const pending=f.current();
      assert.equal(pending.actor,manager);
      f.b.change(o,{id:pending.id,revision:pending.revision,op,...(op==="replace"?{text:"Use a brief table"}:{})});
      assert.equal(f.current().clarification,undefined);
      await f.b.resume();
      assert.equal(f.calls.length,op==="replace"?4:2);
      if(op==="replace"){
        assert.match(f.calls[2],/Use a brief table/);
        assert.equal(f.current().receipts?.[2].actor,worker);
        assert.equal(f.current().state,"Ready");
      }
    }finally{f.lab.db.close()}
  }
});
test("a pending clarification cannot be applied to a different ticket, author or reviewer",async()=>{
  const f=setup([plan,ask("Appendix?")]);
  try{
    f.start();
    await f.b.advance(o,f.current());
    await f.b.advance(o,f.current());
    for(const change of ["ticket","worker","actor","replacement"]){
      const p=f.current();
      if(change==="actor")p.actor=worker;
      else if(change==="replacement")p.tickets[0].needsReplacement=true;
      else p.clarification![change as "ticket"|"worker"]=randomUUID();
      f.b.decide(o,p,guidance);
      assert.equal(p.state,"Needs input");
      assert.equal(p.direction,undefined);
      assert.equal(p.tickets[0].output,undefined);
    }
  }finally{f.lab.db.close()}
});
test("manager clarifies and corrects before final review, manual lower cap still pauses",async()=>{
  for(const limit of [7,6]){
    const f=setup([plan,ask("May I include notes?"),guidance,"First draft",JSON.stringify({action:"revise",reason:"Mark sources clearly"}),"Revised and sourced",finish]);
    try{
      f.start("",limit);await f.b.resume();
      const p=f.current();
      assert.equal(p.limit,limit);
      assert.equal(f.calls.length,limit===7?7:5);
      assert.equal(p.state,limit===7?"Ready":"Needs input");
      assert.equal(!!p.reviewPause,limit===6);
      if(limit===7)assert.deepEqual(p.receipts?.map(r=>r.actor),[manager,worker,manager,worker,manager,worker,manager]);
    }finally{f.lab.db.close()}
  }
});

test("local status follows manager guidance and task deadlines without exposing private text", async () => {
  const f = setup([
    plan,
    ask("Which PRIVATE_QUESTION details belong in the appendix?"),
    JSON.stringify({ action: "guide", reason: "Use PRIVATE_GUIDANCE." }),
    "PRIVATE_DRAFT",
  ]);
  const desk = f.b;
  const hidden = /PRIVATE_QUESTION|PRIVATE_GUIDANCE|PRIVATE_DRAFT/;
  const workStatus = async (person: string) => {
    await desk.act(o, {
      kind: "ask",
      person,
      id: randomUUID(),
      text: "What are you working on?",
    });
    const reply = f.c.history(o, person).at(-1)?.reply ?? "";
    assert.doesNotMatch(reply, hidden);
    return reply;
  };
  const projectStatus = async () => {
    const p = f.current();
    const result = await desk.projectThread(o, {
      kind: "projectThread",
      person: manager,
      project: p.id,
      turn: { id: randomUUID(), revision: p.revision, text: "Project status" },
    });
    const reply = result.history.at(-1)?.reply ?? "";
    assert.doesNotMatch(reply, hidden);
    return reply;
  };
  try {
    f.start("", 5);
    await desk.advance(o, f.current());
    await desk.advance(o, f.current());
    const pending = f.current();
    assert.equal(pending.clarification?.worker, worker);
    assert.equal(pending.question, undefined);
    for (const person of [manager, worker])
      assert.match(await workStatus(person), /Waiting for manager guidance/);
    assert.match(await projectStatus(), /Waiting for manager guidance/);
    assert.equal(f.calls.length, 2);

    await desk.act(o, {
      kind: "taskDeadline",
      project: pending.id,
      ticket: pending.tickets[0].id,
      revision: pending.revision,
      version: 0,
      due: Date.UTC(2020, 0, 1),
    });
    const overdue = await workStatus(manager);
    assert.match(overdue, /overdue/i);
    assert.match(overdue, /0 waiting for you/);
    assert.equal(f.current().question, undefined);
    assert.equal(f.calls.length, 2);

    await desk.advance(o, f.current());
    for (const person of [manager, worker])
      assert.match(await workStatus(person), /Manager guidance received/);
    assert.match(await projectStatus(), /Manager guidance received/);
    assert.equal(f.calls.length, 3);

    await desk.advance(o, f.current());
    assert.equal(f.current().state, "Review");
    assert.match(f.calls[3], /PRIVATE_GUIDANCE/);
    assert.equal(desk.context(o, f.current()).managerGuidance, undefined);
    const guidanceLabel = /Waiting for manager guidance|Manager guidance received/;
    for (const person of [manager, worker])
      assert.doesNotMatch(await workStatus(person), guidanceLabel);
    assert.doesNotMatch(await projectStatus(), guidanceLabel);
    assert.equal(f.calls.length, 4);
  } finally {
    f.lab.db.close();
  }
});

test("exact planning reserve leaves every review intact", async () => {
  const f = setup([delegateToLead, ask("Format?"), assignToRobin, "Guide",
    JSON.stringify({action:"approve",reason:"Verified"}),
    JSON.stringify({action:"finish",reason:"Ready"})]);
  try {
    hireRobin(f);
    f.start("",6);
    for(let i=0;i<6;i++) await f.b.advance(o,f.current());
    assert.equal(f.current().state,"Ready");
    assert.equal(f.current().used,6);
    assert.match(f.calls[2],/Use the current brief/);
  } finally { f.lab.db.close(); }
});

test("manager cannot approve for the lead or advise on a changed draft", async () => {
  const f = setup([delegateToLead,assignToRobin,"Draft",ask("Sources?")]);
  try {
    hireRobin(f);
    f.start();
    for(let i=0;i<4;i++) await f.b.advance(o,f.current());
    const p=f.current();
    assert.equal(p.leadConsultation?.stage,"Review");
    assert.throws(()=>f.b.decide(o,p,JSON.stringify({action:"approve",reason:"Skip"})));
    p.tickets[0].output="Different draft";
    f.b.decide(o,p,JSON.stringify({action:"guide",reason:"Proceed"}));
    assert.equal(p.state,"Needs input");
    assert.equal(p.leadDirection,undefined);
    assert.equal(p.leadConsultation,undefined);
    assert.ok(!p.tickets[0].accepted);
  } finally { f.lab.db.close(); }
});

test("changed direct reports invalidate pending planning advice before dispatch",async()=>{
  const f=setup([delegateToLead,ask("Who should write?")]);
  try {
    const robin=hireRobin(f);
    f.start();
    await f.b.advance(o,f.current());
    await f.b.advance(o,f.current());
    f.lab.db.prepare("INSERT OR REPLACE INTO reporting VALUES(?,?,?,?)").run(o,robin,"Research",manager);
    await f.b.advance(o,f.current());
    assert.equal(f.calls.length,2);
    assert.equal(f.current().state,"Needs input");
    assert.equal(f.current().leadConsultation,undefined);
  } finally {f.lab.db.close();}
});
