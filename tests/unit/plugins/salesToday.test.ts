import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { prospects } from "../../../plugins/prospects/prospects";
const contact = {
  kind: "contact",
  date: "2026-01-01",
  campaign: "Spring",
  reference: "crm-102",
};
const reply = { kind: "reply", date: "2026-01-02", reference: "reply-102" };
const classify = { kind: "classify", category: "Interested" };
const meeting = { kind: "meeting", date: "2026-01-03", reference: "cal-450" };
const qualify = {
  kind: "qualify",
  date: "2026-01-04",
  reference: "quote-91",
  value: null,
};
function setup(t: import("node:test").TestContext, extra = {}) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const domain = "clinic.invalid";
  const run = (cmd: unknown) => prospects(db, "studio", cmd);
  run({ kind: "enable" });
  const assess = {
    kind: "assess",
    candidate: {
      domain,
      profile: "Growing clinics",
      signal: "New office",
      verified: true,
      matches: true,
      role: "Owner",
      observed: new Date().toISOString().slice(0, 10),
      source: "https://clinic.invalid/site",
      history: "clear",
      ...extra,
    },
  };
  run(assess);
  const row = () => run({ kind: "read" }).rows[0];
  const act = (event: object, revision = row()?.sale.revision) =>
    run({ kind: "sales", domain, revision, event }).rows[0];
  return { run, act, row, db, assess };
}
test("owner outcomes require distinct ordered evidence and contact, persist without cross-office leakage", (t) => {
  const { db, act, run, row, assess } = setup(t);
  assert(row().decision);
  const first = act({ kind: "decision", choice: "Shortlist" });
  assert(!first.decision);
  assert.throws(() => act(contact, ""), /changed/);
  assert.throws(() => act({ ...contact, date: "2999-01-01" }));
  assert.throws(() =>
    act({ ...contact, reference: "someone@example.invalid" }),
  );
  assert.equal(act(contact).history, "contacted");
  assert.throws(() => act(contact));
  assert.throws(() => act(meeting));
  assert.throws(() => act({ ...reply, date: "2025-01-01" }));
  assert.equal(act(reply).next, "Classify reply");
  assert.throws(() => act(qualify));
  assert.throws(() => act(reply));
  act(classify);
  assert.throws(() => act({ ...meeting, date: "2025-01-01" }));
  assert(act(meeting).sale.meeting);
  assert.throws(() => act(meeting));
  assert.equal(act(qualify).sale.qualification?.value, null);
  assert.equal(act({ ...qualify, value: 0 }).sale.qualification?.value, 0);
  assert.equal(
    act({ ...qualify, value: 4500 }).sale.qualification?.value,
    4500,
  );
  assert(!act({ kind: "close" }).pending);
  assert.equal(row().history, "replied");
  assert.equal(
    act({ ...qualify, value: 5000 }).sale.qualification?.value,
    5000,
  );
  assert.equal(
    act({ ...reply, reference: "reply-103", date: "2026-01-06" }).next,
    "Classify reply",
  );
  assert.equal(row().sale.category, undefined);
  prospects(db, "cloud", { kind: "enable" });
  assert.equal(prospects(db, "cloud", assess).rows[0].sale.contact, undefined);
  run({ kind: "disable" });
  assert.throws(() => act(classify, ""));
  assert.equal(run({ kind: "enable" }).rows[0].sale.qualification, undefined);
});
test("opt-out blocks further decisions, reply classification, stale drafts and edits", (t) => {
  const { row, act } = setup(t);
  act(reply);
  for (const category of ["Objection", "Away", "Unclear"]) {
    assert(act({ ...classify, category }).pending);
    assert.throws(() => act(meeting));
  }
  const prior = row().sale.revision;
  const suppressed = act({ ...classify, category: "Opt-out" });
  assert(!suppressed.pending);
  assert(!suppressed.decision);
  assert.equal(suppressed.state, "Hold · suppressed");
  assert.throws(() => act(classify, prior));
  for (const command of [
    classify,
    contact,
    reply,
    qualify,
    { kind: "decision", choice: "Reopen" },
  ])
    assert.throws(() => act(command));
});
test("unverified roles cannot become qualified from a reply", (t) => {
  const { act, row } = setup(t, { verified: false });
  assert(!row().decision);
  act(reply);
  act(classify);
  assert.throws(() => act({ ...contact, date: "2026-01-03" }));
  act(contact);
  assert.throws(() => act(qualify));
  assert.throws(() => act(meeting));
});
test("review closure permits outcomes and corrections, holds remove active value", (t) => {
  const { run, act, row } = setup(t);
  act(contact);
  act(reply);
  act(classify);
  act({ kind: "close" });
  act(meeting);
  act(qualify);
  assert(!act({ kind: "disqualify" }).sale.qualification);
  act(qualify);
  act({ kind: "reopen" });
  assert(!act({ ...classify, category: "Objection" }).sale.qualification);
  act(classify);
  act(qualify);
  run({ kind: "suppress", domain: row().domain });
  assert(!row().sale.qualification);
  assert.throws(() => act({ kind: "reopen" }));
});
test("same contact reference cannot inflate the denominator across businesses", (t) => {
  const { run, act, assess } = setup(t);
  act(contact);
  run({
    ...assess,
    candidate: { ...assess.candidate, domain: "second.invalid" },
  });
  assert.throws(() =>
    run({
      kind: "sales",
      domain: "second.invalid",
      revision: "",
      event: contact,
    }),
  );
});
