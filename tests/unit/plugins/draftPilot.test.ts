import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { DraftPilot } from "../../../plugins/outreach/draftPilot.ts";
const mail = {
  account: "primary",
  defaultAlias: "desk@demo.invalid",
  verified: ["desk@demo.invalid", "care@demo.invalid"],
};
const person = {
  client: "a",
  address: "client@demo.invalid",
  consent: true,
  suppressed: false,
  history: "clear",
  thread: "t",
};
const draft = {
  id: "first",
  client: "a",
  kind: "first",
  to: [person.address],
  cc: [],
  bcc: [],
  thread: "t",
  subject: "Question",
  body: "Check the date",
  attachments: ["b".repeat(64)],
};
const worker = "research";
function fixture() {
  const db = new DatabaseSync(":memory:");
  let active = true;
  const connect = () =>
    new DraftPilot(db, "studio", (e) => active && e === worker);
  const p = connect();
  p.grant(worker, true);
  p.configure(mail);
  p.contact(person);
  return { p, db, connect, retire: () => (active = false) };
}
test("verified aliases, strict synthetic recipients, sender and history fail closed", () => {
  const { p } = fixture();
  assert.equal(p.stage(worker, draft).alias, mail.defaultAlias);
  const override = { alias: mail.verified[1], approved: true };
  for (const bad of [
    { consent: false },
    { suppressed: true },
    { history: "unknown" },
    { history: "replied" },
    { history: "contacted" },
    { thread: "wrong" },
    { override: { ...override, approved: false } },
    { override: { ...override, alias: "unverified@demo.invalid" } },
  ]) {
    p.contact({ ...person, ...bad });
    assert.throws(() => p.stage(worker, { ...draft, id: "bad" }));
  }
  p.contact({ ...person, override });
  assert.equal(
    p.stage(worker, { ...draft, id: "override" }).alias,
    override.alias,
  );
  for (const bad of [
    { cc: [person.address] },
    { bcc: [person.address] },
    { to: ["outside@example.org"] },
    { to: [person.address, person.address] },
    { subject: "hello\ncc: injected" },
    { attachments: ["x"] },
    { sender: "other" },
  ]) {
    assert.throws(() => p.stage(worker, { ...draft, id: "bad", ...bad }));
  }
});
test("exact envelope and grant required before and after approval", () => {
  for (const edit of [
    { body: "new" },
    { subject: "new" },
    { thread: "other" },
    { to: ["other@demo.invalid"] },
    { attachments: ["a".repeat(64)] },
  ]) {
    const { p } = fixture();
    const v = p.stage(worker, draft);
    assert.deepEqual(p.stage(worker, draft), v);
    assert.throws(() => p.stage(worker, { ...draft, ...edit }));
    assert.throws(() => p.approve(draft.id, "0".repeat(64)));
  }
  for (const change of [
    "account",
    "alias",
    "withdraw",
    "suppress",
    "retire",
    "regrant",
    "reply",
    "history",
  ]) {
    const { p, db, retire } = fixture();
    const { hash } = p.stage(worker, draft);
    const receipt = p.approve(draft.id, hash);
    assert.throws(() => p.approve(draft.id, hash));
    assert.throws(() =>
      new DraftPilot(db, "cloud", () => true).reserve(draft.id, hash, receipt),
    );
    if (change === "account") p.configure({ ...mail, account: "other" });
    if (change === "alias")
      p.configure({ ...mail, defaultAlias: mail.verified[1] });
    if (change === "withdraw") p.contact({ ...person, consent: false });
    if (change === "suppress") p.contact({ ...person, suppressed: true });
    if (change === "reply") p.contact({ ...person, history: "replied" });
    if (change === "history") p.contact({ ...person, history: "contacted" });
    if (change === "retire") retire();
    if (change === "regrant") {
      p.grant(worker, false);
      p.grant(worker, true);
    }
    assert.throws(() => p.reserve(draft.id, hash, receipt));
  }
});
test("unknown outcome survives reconnect, competing first contact and replay blocked, followups need fresh approval", () => {
  const { p, connect } = fixture();
  const { hash } = p.stage(worker, draft);
  const receipt = p.approve(draft.id, hash);
  const second = p.stage(worker, { ...draft, id: "second" });
  const parallel = p.approve("second", second.hash);
  const pending = p.reserve(draft.id, hash, receipt);
  const q = connect();
  assert.throws(() => q.reserve(draft.id, hash, receipt));
  assert.throws(() => q.reserve("second", second.hash, parallel));
  assert.throws(() => q.reconcile(draft.id, randomUUID(), "confirmed"));
  q.reconcile(draft.id, pending, "confirmed");
  assert.throws(() => q.reconcile(draft.id, pending, "not_delivered"));
  assert.throws(() => q.reserve("second", second.hash, parallel));
  for (const kind of ["followup", "reply"]) {
    q.contact({
      ...person,
      history: kind === "reply" ? "replied" : "contacted",
    });
    const v = q.stage(worker, { ...draft, kind, id: kind });
    assert.throws(() => q.reserve(kind, v.hash, receipt));
    const fresh = q.approve(kind, v.hash);
    const lock = q.reserve(kind, v.hash, fresh);
    q.reconcile(kind, lock, "not_delivered");
    assert.throws(() => q.reserve(kind, v.hash, fresh));
  }
});
