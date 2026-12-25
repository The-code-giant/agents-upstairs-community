import { formerChat } from "../../../server/conversation/formerChat";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Runner } from "../../../server/runtime/runner";
import { Lab } from "../../../server/lab";
import { Conversations } from "../../../server/conversation/conversations";
import { OfficeService } from "../../../server/operations/officeService";
import { reviewDigest } from "../../../server/projects/projects";
import type { Invoke } from "../../../server/runtime/cli";
function mock() {
  const prompts: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const answer = (p: string) =>
    p.includes("Independently inspect")
      ? p.includes("Identify price")
        ? "PRICE_ONLY"
        : "DATE_ONLY"
      : p.includes("Do the current task")
        ? "Combined summary"
        : JSON.stringify({ action: "finish", reason: "Manager checked both" });
  return { prompts, gate, release, answer };
}
function fixture(invoke: Invoke, limit = 5, cap = 20) {
  const lab = new Lab(":memory:");
  const r = new Runner(lab, invoke, cap, 600000);
  const board = new OfficeService(new Conversations(r));
  const hire = (name: string) =>
    r.team
      .apply("studio", { kind: "ownerHire", role: "Researcher", name })
      .employees.at(-1)!.id;
  const writer = "studio-researcher",
    one = hire("Price specialist"),
    two = hire("Date specialist");
  const start = {
    id: randomUUID(),
    goal: "Write a launch memo",
    attachment: "Launch is Friday at $25.",
    employee: writer,
    reads: [
      { employee: one, question: "Identify price" },
      { employee: two, question: "Identify date" },
    ],
    recall: false,
    limit,
    due: "",
  };
  const current = () => board.view("studio").projects[0];
  return { lab, r, board, hire, start, current };
}
test("two isolated reads finish out of order, writer receives both once and reviewer approval binds evidence", async () => {
  const m = mock();
  const f = fixture(async (_, p) => {
    m.prompts.push(p);
    if (p.includes("Identify price") && p.includes("Independently inspect"))
      await m.gate;
    return { status: "ok", tokens: 8, text: m.answer(p) };
  });
  try {
    f.board.start("studio", f.start);
    const work = f.board.resume();
    await new Promise((r) => setImmediate(r));
    assert.equal(m.prompts.length, 2);
    assert.equal(f.current().readStatus?.[1].output, "DATE_ONLY");
    assert.equal(f.current().readStatus?.[0].state, "Running");
    await f.board.act("studio", {
      kind: "change",
      id: f.start.id,
      revision: 0,
      op: "queue",
      text: "Include currency caveat",
    });
    assert.doesNotMatch(m.prompts[0], /Identify date|DATE_ONLY/);
    assert.doesNotMatch(m.prompts[1], /Identify price|PRICE_ONLY/);
    m.release();
    await work;
    const p = f.current();
    assert.equal(p.state, "Ready");
    assert.equal(p.used, 4);
    assert.equal(p.receipts?.length, 4);
    assert.equal(new Set(p.receipts?.map((r) => r.event)).size, 4);
    assert.equal(m.prompts.length, 4);
    for (const prompt of m.prompts.slice(2)) {
      assert.match(prompt, /PRICE_ONLY/);
      assert.match(prompt, /DATE_ONLY/);
      assert.match(prompt, /currency caveat/);
    }
    assert.ok(p.reviewDigest);
    assert.equal(p.tickets.length, 1);
    assert.equal(p.tickets[0].employee, f.start.employee);
    p.reads![0].result = "tampered";
    assert.equal(reviewDigest("studio", p), undefined);
    await f.board.resume();
    assert.equal(m.prompts.length, 4);
  } finally {
    m.release();
    f.lab.db.close();
  }
});
for (const op of ["pause", "cancel", "departure"]) {
  test(
    op +
      " during a slow reader charges both attempts and fences the late observation",
    async () => {
      const m = mock();
      const f = fixture(async (_, p) => {
        m.prompts.push(p);
        if (m.prompts.length === 2) await m.gate;
        return {
          status: "ok",
          tokens: 11,
          text:
            m.prompts.length === 2 && p.includes("Identify date")
              ? "LATE"
              : m.answer(p),
        };
      });
      try {
        f.board.start("studio", f.start);
        const work = f.board.resume();
        await new Promise((r) => setImmediate(r));
        assert.equal(f.current().readStatus![0].output, "PRICE_ONLY");
        const id = f.start.reads[1].employee;
        if (op === "departure")
          f.board.retire("studio", id, f.board.departure("studio", id).digest);
        else
          await f.board.act("studio", {
            kind: "change",
            id: f.start.id,
            revision: 0,
            op,
          });
        m.release();
        await work;
        const p = f.current();
        assert.equal(p.used, 2);
        assert.equal(p.reads![0].result, "PRICE_ONLY");
        assert(!p.reads![1].result);
        assert.doesNotMatch(JSON.stringify(p), /LATE/);
        assert.equal(m.prompts.length, 2);
        const reopened = new OfficeService(new Conversations(f.r));
        await reopened.resume();
        assert.equal(m.prompts.length, 2);
        if (op === "cancel") {
          assert.equal(p.state, "Canceled");
          return;
        }
        const archived = () =>
          formerChat(reopened, "studio", { kind: "formerChat", person: id });
        if (op === "departure")
          assert.equal(archived().projects[0].choice, "Replace reader");
        const readers = [
          f.start.reads[0].employee,
          op === "departure" ? f.hire("New reader") : id,
        ];
        reopened.change("studio", {
          id: p.id,
          revision: p.revision,
          op: "continue",
          text: "Finish",
          readers,
        });
        if (op === "departure") assert.deepEqual(archived().projects, []);
        await reopened.resume();
        assert.equal(f.current().state, "Ready");
        assert.equal(f.current().used, 5);
        assert.equal(
          m.prompts.filter(
            (x) =>
              x.includes("Independently inspect") &&
              x.includes("Identify price"),
          ).length,
          1,
        );
      } finally {
        m.release();
        f.lab.db.close();
      }
    },
  );
}
test("failure preserves the good lane and cannot expand the project cap without approval", async () => {
  const m = mock();
  const f = fixture(async (_, p) => {
    m.prompts.push(p);
    return m.prompts.length === 1
      ? { status: "error", tokens: 4 }
      : { status: "ok", text: m.answer(p), tokens: 7 };
  }, 4);
  try {
    f.board.start("studio", f.start);
    await f.board.resume();
    const p = f.current();
    assert.equal(p.state, "Needs input");
    assert.equal(p.used, 2);
    const action = {
      id: p.id,
      revision: p.revision,
      op: "continue",
      text: "Retry missing only",
    };
    assert.throws(() => f.board.change("studio", action));
    assert.throws(() =>
      f.board.change("studio", { ...action, readIncrease: 2 }),
    );
    f.board.change("studio", { ...action, readIncrease: 1 });
    await f.board.resume();
    assert.equal(f.current().state, "Ready");
    assert.equal(f.current().limit, 5);
    assert.equal(f.current().used, 5);
  } finally {
    f.lab.db.close();
  }
});
test("one daily slot checks only one reference and a waiting tick costs zero", async () => {
  const m = mock();
  const f = fixture(
    async (_, p) => {
      m.prompts.push(p);
      return { status: "ok", text: m.answer(p), tokens: 7 };
    },
    5,
    1,
  );
  try {
    f.board.start("studio", f.start);
    await f.board.resume();
    await f.board.resume();
    assert.equal(m.prompts.length, 1);
    assert.equal(f.current().used, 1);
    assert(!f.current().tickets[0].output);
    f.r.setEnforcement("studio", false, f.r.capacity("studio").version, true);
    await f.board.resume();
    assert.equal(m.prompts.length, 4);
    assert.equal(f.current().state, "Ready");
  } finally {
    f.lab.db.close();
  }
});
test("cross-company, duplicate, credential, missing reference and small allowance are rejected before dispatch", () => {
  const f = fixture(async () => {
    throw Error("unexpected inference");
  });
  const [a, b] = f.start.reads;
  try {
    for (const invalid of [
      { employee: a.employee },
      { reads: [a, a] },
      { reads: [a, { ...b, employee: "cloud-researcher" }] },
      { reads: [a, { ...b, question: a.question }] },
      { reads: [a] },
      { attachment: "" },
      { attachment: "secret=123" },
      { recall: true },
      { limit: 3 },
      { skills: true },
    ])
      assert.throws(() => f.board.start("studio", { ...f.start, ...invalid }));
    assert.equal(f.board.list("studio").length, 0);
  } finally {
    f.lab.db.close();
  }
});
import { fork } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rmSync } from "node:fs";
test("process death preserves the completed branch and queued direction, waits for approval and counts unknown usage", async () => {
  const file = "reads-" + randomUUID() + ".sqlite",
    path = join(tmpdir(), file);
  const child = fork(
    new URL("../../fixtures/reads-crash-worker.ts", import.meta.url),
    [file],
    { execArgv: ["--import", "tsx"] },
  );
  const done = once(child, "exit");
  const timer = setTimeout(() => child.kill("SIGKILL"), 12000);
  try {
    const [signal] = await Promise.race([once(child, "message"), done]);
    assert.equal(signal, "checkpoint");
    child.kill("SIGKILL");
    await done;
    const lab = new Lab(path);
    const m = mock();
    try {
      const r = new Runner(
        lab,
        async (_, prompt) => {
          m.prompts.push(prompt);
          return { status: "ok", text: m.answer(prompt), tokens: 13 };
        },
        6,
        200000,
      );
      const board = new OfficeService(new Conversations(r));
      await board.resume();
      const [p] = board.view("studio").projects;
      assert.equal(p.state, "Needs input");
      assert.equal(p.used, 2);
      assert.equal(p.reads![0].result, "Surviving observation");
      assert.equal(
        p.receipts?.find((x) => x.actor === p.reads![1].employee)?.tokens,
        undefined,
      );
      await board.resume();
      assert.equal(m.prompts.length, 0);
      board.change("studio", {
        op: "continue",
        text: "Finish the remaining read",
        id: p.id,
        revision: p.revision,
      });
      await board.resume();
      assert.equal(m.prompts.length, 3);
      assert.match(m.prompts[0], /second question/);
      assert.doesNotMatch(m.prompts[0], /first question|Surviving observation/);
      assert.match(m.prompts[1], /Preserve this queued direction/);
      assert.match(m.prompts[1], /Surviving observation/);
      assert.equal(board.list("studio")[0].used, 5);
      assert.equal(board.list("studio")[0].state, "Ready");
    } finally {
      lab.db.close();
    }
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await done;
    for (const suffix of ["", "-wal", "-shm", "-journal"])
      rmSync(path + suffix, { force: true });
  }
});
for (const timing of ["during", "reopen"])
  test(
    "changed reference " + timing + " counts discarded attempts and stops",
    async () => {
      const m = mock();
      const f = fixture(async (_, prompt) => {
        m.prompts.push(prompt);
        await m.gate;
        return { status: "ok", tokens: 7, text: m.answer(prompt) };
      });
      try {
        f.board.start("studio", f.start);
        const work = f.board.resume();
        await new Promise((r) => setImmediate(r));
        assert.equal(m.prompts.length, 2);
        const change = () =>
          f.r.db
            .prepare(
              "UPDATE projects SET body=json_set(body,'$.attachment','Changed') WHERE id=?",
            )
            .run(f.start.id);
        change();
        if (timing === "reopen")
          f.r.db
            .prepare(
              "UPDATE projects SET revision=1,body=json_set(body,'$.revision',1) WHERE id=?",
            )
            .run(f.start.id);
        m.release();
        if (timing === "reopen") {
          await work;

          await f.board.resume();
        } else await work;
        const p = f.current();
        assert.equal(p.state, "Needs input");
        assert.match(p.reason!, /reference changed/i);
        assert.equal(p.used, 2);
        assert.deepEqual(
          p.receipts?.map((x) => [x.result, x.tokens]),
          [
            ["Discarded", 7],
            ["Discarded", 7],
          ],
        );
        assert.ok(p.reads!.every((t) => !t.result));
        await f.board.resume();
        assert.equal(m.prompts.length, 2);
      } finally {
        m.release();
        f.lab.db.close();
      }
    },
  );

test("pending independent reads require a confirmed review order before dispatch", async () => {
  let calls = 0;
  const f = fixture(async () => {
    calls++;
    return { status: "ok", tokens: 1, text: "Unexpected" };
  });
  f.board.start("studio", f.start);
  const [p] = f.board.list("studio");
  delete p.tickets[0].reviewRoute;
  f.board.save("studio", p);
  await f.board.resume();
  assert.equal(f.current().handoffRequired, true);
  assert.equal(calls, 0);
  f.lab.db.close();
});

import { chart, organize } from "../../../server/team/organization";
import { mkdtempSync, writeFileSync } from "node:fs";
import type { Choices } from "../../../server/runtime/runSettings";
test("new hires retain their individual choices through parallel reads, one writer and two leads after restart", async () => {
  const home = mkdtempSync(join(tmpdir(), "cos-profiles-"));
  const previous = process.env.CODEX_HOME;
  const file = join(home, "profiles.sqlite");
  let lab = new Lab(file);
  const m = mock();
  const settings = ["medium", "high", "low", "high", "medium"].map(
    (effort, i) => ({
      model: "fixture-" + i,
      effort,
      priority: i % 2 ? "urgent" : "normal",
    }),
  );
  try {
    process.env.CODEX_HOME = home;
    writeFileSync(
      join(home, "models_cache.json"),
      JSON.stringify({
        models: settings.map((s) => ({
          slug: s.model,
          visibility: "list",
          supported_reasoning_levels: [{ effort: s.effort }],
        })),
      }),
    );
    const initial = new Conversations(new Runner(lab));
    const seats = chart(initial, "studio");
    const names = ["Reader One", "Reader Two", "Sam", "Jo", "Rae"];
    organize(
      initial,
      "studio",
      [
        ...seats,
        ...names.map((name, i) => ({
          ...seats[0],
          name,
          lead: i === 2 ? "Jo" : i === 3 ? "Rae" : seats[0].lead,
          settings: settings[i],
        })),
      ],
      true,
    );
    lab.db.close();
    lab = new Lab(file);
    const calls: Choices[] = [];
    const b = new OfficeService(
      new Conversations(
        new Runner(
          lab,
          async (_, p, _signal, s) => {
            calls.push(s!);
            if (
              p.includes("Independently inspect") &&
              p.includes("Identify price")
            )
              await m.gate;
            return {
              status: "ok",
              tokens: 5,
              text:
                calls.length === 4 || calls.length === 5
                  ? JSON.stringify({ action: "approve", reason: "Checked" })
                  : m.answer(p),
            };
          },
          10,
          500000,
        ),
      ),
    );
    const ids = names.map(
      (name) => b.c.people("studio").find((e) => e.name === name)!.id,
    );
    const start = {
      id: randomUUID(),
      goal: "Draft a memo",
      employee: ids[2],
      limit: 6,
      attachment: "Friday at $25",
      reads: [
        { employee: ids[0], question: "Identify price" },
        { employee: ids[1], question: "Identify date" },
      ],
      due: "",
      recall: false,
    };
    assert.throws(
      () => b.start("studio", { ...start, limit: 5 }),
      /at least 6 runs/,
    );
    assert.equal(calls.length, 0);
    b.start("studio", start);
    const first = b.resume();
    await new Promise((r) => setImmediate(r));
    assert.equal(calls.length, 2);
    const again = b.resume();
    m.release();
    await Promise.all([first, again]);
    const [p] = b.list("studio");
    assert.equal(p.state, "Ready", p.reason);
    assert.equal(p.used, 6);
    assert.deepEqual(calls.slice(0, 5), settings);
    for (const [i, id] of ids.entries())
      assert.deepEqual(
        p.receipts?.find((r) => r.actor === id)?.settings,
        settings[i],
      );
    assert.deepEqual(p.tickets[0].reviewers, [ids[3], ids[4], p.manager]);
    assert.equal(p.log.filter((x) => x.kind === "draft").length, 1);
    assert.ok(b.currentReview("studio", p));
    writeFileSync(join(home, "models_cache.json"), '{"models":[]}');
    b.start("studio", { ...start, id: randomUUID() });
    await b.resume();
    const waiting = b.list("studio").find((x) => x.id !== start.id)!;
    assert.equal(waiting.state, "Needs input");
    assert.match(waiting.reason!, /model settings/);
    assert.equal(calls.length, 6);
  } finally {
    m.release();
    lab.db.close();
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test("a canceled writer cannot commit after both readers finish", async () => {
  const m = mock();
  const f = fixture(async (_, p) => {
    m.prompts.push(p);
    if (p.includes("Do the current task")) await m.gate;
    return { status: "ok", tokens: 4, text: m.answer(p) };
  });
  try {
    f.board.start("studio", f.start);
    const work = f.board.resume();
    await new Promise((r) => setImmediate(r));
    assert.equal(m.prompts.length, 3);
    const p = f.current();
    f.board.change("studio", { id: p.id, revision: p.revision, op: "cancel" });
    const canceled = f.current();
    m.release();
    await work;
    const final = f.current();
    assert.equal(final.state, "Canceled");
    assert.equal(final.revision, canceled.revision);
    assert.equal(final.tickets[0].output, undefined);
    assert.equal(m.prompts.length, 3);
  } finally {
    m.release();
    f.lab.db.close();
  }
});
function assertIsolation(prompts: string[], markers: string[]): void {
  assert.ok(markers.every(Boolean), "markers must be non-empty");
  assert.equal(new Set(markers).size, markers.length, "markers must be unique");
  assert.equal(prompts.length, markers.length, "prompt/marker count mismatch");

  const seen = new Set<string>();
  for (const prompt of prompts) {
    const hits = markers.filter((m) => prompt.includes(m));
    assert.equal(hits.length, 1, `expected 1 marker, got ${hits.length}`);
    const [m] = hits;
    assert.equal(
      prompt.indexOf(m),
      prompt.lastIndexOf(m),
      `repeated marker: ${m}`,
    );
    assert.ok(!seen.has(m), `duplicate prompt for ${m}`);
    seen.add(m);
  }
  assert.equal(seen.size, markers.length, "missing marker");
}

test("three reports stay independent and reach the writer and manager once", async () => {
  const m = mock();
  const f = fixture(async (_, prompt) => {
    m.prompts.push(prompt);
    return {
      status: "ok",
      text:
        prompt.includes("Independently inspect") &&
        prompt.includes("Identify terms")
          ? "TERMS_ONLY"
          : m.answer(prompt),
      tokens: 7,
    };
  });
  try {
    f.start.reads.push({
      employee: f.hire("Terms specialist"),
      question: "Identify terms",
    });
    assert.throws(
      () => f.board.start("studio", { ...f.start, limit: 4 }),
      /5 runs/,
    );
    assert.throws(() =>
      f.board.start("studio", {
        ...f.start,
        reads: [...f.start.reads, f.start.reads[0]],
      }),
    );
    assert.throws(
      () =>
        f.board.start("studio", {
          ...f.start,
          reads: f.start.reads.map((x, i) =>
            i === 2 ? { ...x, question: " identify  DATE " } : x,
          ),
        }),
      /different question/,
    );
    f.board.start("studio", f.start);
    await f.board.resume();
    const p = f.current();
    assert.equal(p.state, "Ready");
    assert.equal(p.used, 5);
    assert.equal(m.prompts.length, 5);
    const readers = m.prompts.filter((x) =>
      x.includes("Independently inspect"),
    );
    assertIsolation(
      readers,
      f.start.reads.map((x) => x.question),
    );
    for (const prompt of readers)
      assert.doesNotMatch(prompt, /PRICE_ONLY|DATE_ONLY|TERMS_ONLY/);
    for (const prompt of m.prompts.slice(3))
      for (const marker of ["PRICE_ONLY", "DATE_ONLY", "TERMS_ONLY"])
        assert.ok(prompt.includes(marker));
    assert.ok(p.reviewDigest);
    const third = p.reads!.pop()!;
    assert.equal(reviewDigest("studio",p), undefined);
    p.reads!.push(p.reads![1]);
    assert.equal(reviewDigest("studio",p), undefined);
    p.reads![2] = third;
    assert.ok(reviewDigest("studio",p));
    p.reads![2].result = "changed";
    assert.equal(reviewDigest("studio", p), undefined);
  } finally {
    f.lab.db.close();
  }
});

test("third reader retry requires complete routing and preserves the other two", async () => {
  const m = mock();
  const f = fixture(async (_, p) => {
    m.prompts.push(p);
    return m.prompts.length === 3
      ? { status: "error", tokens: 4 }
      : { status: "ok", tokens: 8, text: m.answer(p) };
  });
  try {
    f.start.reads.push({
      employee: f.hire("Terms specialist"),
      question: "Identify terms",
    });
    f.board.start("studio", f.start);
    await f.board.resume();
    const p = f.current();
    assert.equal(p.state, "Needs input");
    const a = {
      id: p.id,
      revision: p.revision,
      op: "continue",
      text: "Retry missing only",
      readIncrease: 1,
    };
    const ids = f.start.reads.map((x) => x.employee);
    for (const readers of [ids.slice(0, 2), [ids[0], ids[1], ids[0]]])
      assert.throws(
        () => f.board.change("studio", { ...a, readers }),
        /different specialist/,
      );
    f.board.change("studio", { ...a, readers: ids });
    await f.board.resume();
    assert.equal(f.current().state, "Ready");
    assert.equal(m.prompts.length, 6);
    assert.match(m.prompts[3], /Identify terms/);
    assert.doesNotMatch(m.prompts[3], /PRICE_ONLY|DATE_ONLY/);
  } finally {
    f.lab.db.close();
  }
});

test("manager sees a partial count without dialogue copies or AI calls and damaged evidence stays hidden", async () => {
  const m=mock();
  const f=fixture(async (_,p)=>{
    m.prompts.push(p);
    return {status:"ok",text:m.answer(p),tokens:7};
  },5,1);
  try {
    f.board.start("studio",f.start);
    await f.board.resume();
    assert.equal(m.prompts.length,1);
    const ask=async(text:string,previousTurn?:string)=>{
      const person="studio-manager";
      await f.board.act("studio",{kind:"ask",person,id:randomUUID(),text,previousTurn});
      return f.board.c.history("studio",person).at(-1)!;
    };
    const named=await ask("Who owns Write a launch memo?");
    const partial=await ask("Who has reported back?",named.id);
    assert.match(partial.reply!,/1 of 2 reader reports/);
    assert.doesNotMatch(JSON.stringify(partial),/PRICE_ONLY|Identify price/);
    const p=f.board.list("studio")[0];
    p.reads![0].result="DO_NOT_DISPLAY";
    f.board.save("studio",p);
    const damaged=await ask("Show me the reader reports",partial.id);
    assert.match(damaged.reply!,/evidence changed/);
    assert.doesNotMatch(JSON.stringify(damaged),/DO_NOT_DISPLAY/);
    assert.ok(f.current().readStatus?.every(x=>!x.output && x.state==="Evidence changed"));
    assert.equal(m.prompts.length,1);
  }finally{f.lab.db.close();}
});
