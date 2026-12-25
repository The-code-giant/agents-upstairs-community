import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
const office = "studio";
async function fixture(limit = 3) {
  const lab = new Lab(":memory:");
  let calls = 0;
  const r = new Runner(lab, async () => ({
    status: "ok",
    tokens: 1,
    text:
      ++calls % 2
        ? "Result " + calls
        : JSON.stringify({ action: "finish", reason: "Checked the result." }),
  }));
  r.setEnforcement(office, false, r.capacity(office).version, true);
  const desk = new OfficeService(new Conversations(r));
  desk.start(office, {
    id: randomUUID(),
    goal: "Check navigation",
    employee: "studio-researcher",
    limit,
    recall: false,
    due: "",
  });
  await desk.resume(office);
  const current = () => desk.view(office).projects[0];
  const action = () => {
    const p = current();
    assert.equal(p.state, "Ready");
    const choice = p.taskOptions!.choices[0];
    assert(choice);
    return {
      kind: "change",
      op: "appendTask",
      id: p.id,
      revision: p.revision,
      digest: p.reviewDigest,
      scope: choice.scope,
      employee: choice.employee,
      task: "Deliverable " + (p.tickets.length + 1),
      criteria: "Include the evidence",
      confirm: true,
      extra: choice.extra,
    };
  };
  return { lab, desk, current, action, calls: () => calls };
}
test("seven dependent tasks preserve evidence and require fresh authorization", async () => {
  const { lab, desk, current, action, calls } = await fixture();
  try {
    const original = current();
    for (let i = 2; i <= 7; i++) {
      const a = action();
      assert.equal(a.extra, i === 2 ? 1 : 2);
      await desk.act(office, a);
      await desk.resume(office);
      const p = current();
      assert.equal(p.tickets.length, i);
      assert.equal(p.tickets.at(-1)?.dependsOn, p.tickets.at(-2)?.id);
      assert.equal(p.tickets.at(-1)?.assignedBy, "Owner");
      assert.equal(p.used, 2 * i);
      assert.equal(p.limit, p.used);
      assert(p.reviewDigest && p.comparisons.every((c) => c.valid));
      assert.throws(() =>
        desk.change(office, {
          op: "accept",
          id: p.id,
          revision: p.revision,
          digest: original.reviewDigest,
        }),
      );
      await assert.rejects(desk.act(office, a));
    }
    const p = current();
    desk.change(office, {
      op: "accept",
      id: p.id,
      revision: p.revision,
      digest: p.reviewDigest,
    });
    assert(current().acceptedInternally);
    assert.equal(calls(), 14);
  } finally {
    lab.db.close();
  }
});
test("append rejects repeated scope, changed quotes, revoked consent and competing acceptance", async () => {
  const { lab, desk, current, action, calls } = await fixture();
  try {
    const a = action();
    for (const patch of [
      { task: "Check navigation!" },
      { criteria: "!" },
      { digest: "a".repeat(64) },
      { scope: "b".repeat(64) },
      { extra: 0 },
      { confirm: false },
      { employee: "other" },
      { attachment: "unexpected" },
    ])
      await assert.rejects(desk.act(office, { ...a, ...patch }));
    await assert.rejects(desk.act(office, a, async () => false));
    assert.equal(current().revision, a.revision);
    await assert.rejects(
      desk.act(office, a, async () => {
        desk.change(office, {
          op: "accept",
          id: a.id,
          revision: a.revision,
          digest: a.digest,
        });
        return true;
      }),
    );
    assert(current().acceptedInternally);
    assert.equal(calls(), 2);
  } finally {
    lab.db.close();
  }
});
test("changed roster and restricted context do not extend an existing review", async () => {
  const { lab, desk, current, action, calls } = await fixture(8);
  try {
    const a = action();
    assert.equal(a.extra, 0);
    desk.c.r.team.apply(office, {
      kind: "ownerHire",
      role: "Researcher",
      name: "Jess",
      specialty: "Design",
    });
    await assert.rejects(desk.act(office, a), /team/);
    const p = desk.list(office)[0];
    assert.equal(
      desk.taskOptions(office, { ...p, recall: true })?.choices.length,
      0,
    );
    assert.equal(
      desk.taskOptions(office, { ...p, grants: ["private"] })?.choices.length,
      0,
    );
    assert.equal(current().revision, a.revision);
    assert.equal(calls(), 2);
  } finally {
    lab.db.close();
  }
});

test("upstream corrections bind proof, allowance and dependent reviews", async () => {
  const { lab, desk, current, action, calls } = await fixture();
  try {
    for (let i = 0; i < 2; i++) {
      await desk.act(office, action());
      await desk.resume(office);
    }
    const p = current(),
      [first, middle, last] = p.tickets;
    const correction = { proof: p.reviewDigest, runs: 4, extra: 4 };
    const request = {
      kind: "change",
      op: "revise",
      id: p.id,
      revision: p.revision,
      impactKey: p.impactKey,
      ticket: middle.id,
      employee: middle.employee,
      text: "Include the missing total",
      correction,
    };
    for (const patch of [
      { ticket: first.id },
      { impactKey: "old" },
      { impactKey: undefined },
      { correction: { ...correction, extra: 3 } },
      { correction: { ...correction, proof: "c".repeat(64) } },
      { correction: { ...correction, runs: 3 } },
    ])
      await assert.rejects(desk.act(office, { ...request, ...patch }));
    assert.equal(calls(), 6);
    const resume = desk.resume.bind(desk);
    desk.resume = async () => {};
    await desk.act(office, request);
    const waiting = current();
    assert.equal(waiting.tickets.length, 2);
    assert.equal(waiting.tickets[1].feedback, request.text);
    assert.equal(waiting.tickets[1].output, undefined);
    assert.equal(waiting.queuedRevisions?.[0].id, last.id);
    assert.equal(waiting.reviewDigest, undefined);
    assert.equal(waiting.limit, 10);
    await assert.rejects(desk.act(office, request));
    await resume(office);
    const result = current();
    assert(result.reviewDigest && result.reviewDigest !== p.reviewDigest);
    assert.deepEqual(
      result.tickets.map((t) => t.id),
      [first.id, middle.id, last.id],
    );
    assert.deepEqual(
      result.comparisons.map((c) => c.versions.length),
      [1, 2, 2],
    );
    assert(result.comparisons.every((c) => c.valid));
    assert.equal(result.tickets[0].output, first.output);
    assert.notEqual(result.tickets[2].output, last.output);
    assert.equal(calls(), 10);
  } finally {
    lab.db.close();
  }
});
test("returning work never bypasses the cap or an earlier broken proof", async () => {
  const { lab, desk, current, action, calls } = await fixture(20);
  try {
    for (let i = 0; i < 5; i++) {
      await desk.act(office, action());
      await desk.resume(office);
    }
    const p = current();
    const request = {
      kind: "change",
      op: "revise",
      id: p.id,
      revision: p.revision,
      impactKey: p.impactKey,
      ticket: p.tickets[0].id,
      employee: p.tickets[0].employee,
      text: "Replace the finding",
      correction: { proof: p.reviewDigest, runs: 12, extra: 4 },
    };
    await assert.rejects(desk.act(office, request), /allowance/);
    assert.equal(current().limit, 20);
    const later = {
      ...request,
      ticket: p.tickets[3].id,
      correction: { proof: p.reviewDigest, runs: 6, extra: 0 },
    };
    await assert.rejects(
      desk.act(office, later, async () => {
        const changed = desk.list(office)[0];
        changed.tickets[0].output = "Altered upstream result";
        desk.save(office, changed);
        return true;
      }),
      /changed/,
    );
    const stale = current();
    assert.equal(stale.revisionStart, 0);
    assert.equal(stale.reviewDigest, undefined);
    await assert.rejects(
      desk.act(office, {
        ...later,
        impactKey: stale.impactKey,
        revision: stale.revision,
      }),
      /latest task/,
    );
    assert.equal(calls(), 12);
  } finally {
    lab.db.close();
  }
});
