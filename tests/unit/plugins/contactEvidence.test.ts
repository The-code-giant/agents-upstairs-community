import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { ContactDirectory } from "../../../plugins/prospects/contactEvidence";
import { prospects } from "../../../plugins/prospects/prospects";
const day = (offset = 0) =>
  new Date(Date.now() + 86400000 * offset).toISOString().slice(0, 10);
const domain = "pine.invalid";
const check = {
  provider: "Lab",
  reference: "result01",
  date: day(),
  result: "valid",
};
const person = {
  domain,
  name: "Jamie Lane",
  role: "Office manager",
  observed: day(),
  basis: "confirmed",
  email: "jamie@pine.invalid",
  source: "https://pine.invalid/team",
  check,
};
const candidate = {
  domain,
  role: person.role,
  observed: day(),
  source: "https://pine.invalid/news",
  signal: "New branch",
  profile: "Dental office",
  verified: true,
  matches: true,
  history: "clear",
};
function setup(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let records: object[] = [person];
  const run = (cmd: object) =>
    prospects(
      db,
      "studio",
      cmd,
      new ContactDirectory(
        false,
        JSON.stringify({ studio: records }),
        "studio",
      ),
    ).rows[0];
  const read = () => run({ kind: "read" });
  run({ kind: "enable" });
  assert.throws(() =>
    run({ kind: "assess", candidate: { ...candidate, contacts: [person] } }),
  );
  assert.equal(run({ kind: "assess", candidate }).contacts.choices.length, 0);
  const act = (event: object) =>
    run({ kind: "sales", event, domain, revision: read().sale.revision });
  act({ kind: "decision", choice: "Shortlist" });
  const select = () => {
    const { contacts } = read();
    return {
      kind: "reviewContact",
      domain,
      revision: contacts.revision,
      token: contacts.choices[0]?.token,
      confirm: true,
    };
  };
  return {
    run,
    read,
    select,
    act,
    db,
    set: (rows: object[]) => (records = rows),
  };
}
test("only current provider receipts and confirmed same-business roles qualify", (t) => {
  const { run, read, select, set } = setup(t);
  const cmd = select();
  assert(cmd.token);
  for (const patch of [
    { role: "Developer" },
    { basis: "possible" },
    { source: null },
    { source: "https://other.invalid/" },
    { source: "https://user:pass@pine.invalid/" },
    { observed: day(-31) },
    { observed: day(1) },
    { email: "jamie@else.invalid" },
    { email: null },
    { check: null },
    ...["invalid", "unknown", "risky", "suppressed"].map((result) => ({
      check: { ...check, result },
    })),
    { check: { ...check, date: day(1) } },
    { check: { ...check, date: day(-31) } },
  ]) {
    set([{ ...person, ...patch }]);
    assert(!read().contacts.choices.some((x) => x.token));
    assert.throws(() => run(cmd));
  }
  for (const extra of [
    { email: "other@pine.invalid" },
    { check: { ...check, reference: "another" } },
  ]) {
    set([person, { ...person, ...extra }]);
    assert(read().contacts.choices.every((x) => !x.token));
  }
  set([{ ...person, observed: day(-30), check: { ...check, date: day(-30) } }]);
  assert(select().token);
});
test("evidence corrections, stale tabs and grant changes invalidate approval without rewriting history", (t) => {
  const { run, read, select, set, db } = setup(t);
  const cmd = select();
  for (const patch of [
    { confirm: false },
    { token: "0".repeat(64) },
    { provider: "Injected" },
  ])
    assert.throws(() => run({ ...cmd, ...patch }));
  const before = read().sale;
  assert.equal(run(cmd).contacts.approved, cmd.token);
  assert.throws(() => run(cmd));
  const remove = { ...select(), token: null };
  set([{ ...person, name: "Jamie New" }]);
  assert(read().contacts.needsReview);
  assert.throws(() => run(remove));
  set([person]);
  assert(!read().contacts.approved);
  assert(run(select()).contacts.approved);
  run({ kind: "disable" });
  assert.throws(() => run(cmd));
  assert(!run({ kind: "enable" }).contacts.approved);
  assert.throws(() => run(cmd));
  assert.deepEqual(read().sale, before);
  assert.doesNotMatch(
    JSON.stringify(db.prepare("SELECT * FROM contact_reviews").all()),
    /Jamie|jamie@/,
  );
});
test("historical contact, reply and suppression remove approvals and prevent reapproval", (t) => {
  const { run, read, select, act, db } = setup(t);
  const cmd = select();
  assert(run(cmd).contacts.approved);
  // Sales events use the local calendar. Evidence freshness uses UTC.
  const localDay = new Date().toLocaleDateString("sv-SE");
  act({ kind: "contact", reference: "crm-01", date: localDay, campaign: "Test" });
  assert.equal(read().contacts.choices.length, 0);
  assert(read().contacts.needsReview);
  assert.equal(dbCount(), 1);
  function dbCount() {
    return db
      .prepare("SELECT token FROM contact_reviews WHERE token IS NOT NULL")
      .all().length;
  }
  act({ kind: "reply", reference: "reply-01", date: localDay });
  assert(!read().contacts.approved);
  act({ kind: "classify", category: "Opt-out" });
  assert.equal(read().history, "suppressed");
  assert.throws(() => run({ ...cmd, revision: read().contacts.revision }));
});
test("office evidence is isolated, sample data cannot enter a real directory", (t) => {
  const { db } = setup(t);
  const cmd = { kind: "read" };
  assert.throws(() =>
    prospects(db, "studio", cmd, new ContactDirectory(true, "", "cloud")),
  );
  for (const malformed of ["[]", "null", "1", '"bad"']) {
    assert.match(
      prospects(
        db,
        "studio",
        cmd,
        new ContactDirectory(false, malformed, "studio"),
      ).rows[0].contacts.hold,
      /needs correction/,
    );
  }
  for (const config of [
    "{}",
    JSON.stringify({ cloud: [person] }),
    "malformed",
  ]) {
    assert.equal(
      prospects(
        db,
        "studio",
        cmd,
        new ContactDirectory(false, config, "studio"),
      ).rows[0].contacts.choices.length,
      0,
    );
  }
  assert.equal(
    prospects(db, "studio", cmd, new ContactDirectory(true, "{}", "studio"))
      .rows[0].contacts.choices.length,
    2,
  );
});
test("case-folded receipt collision revokes only the affected office", (t) => {
  const { db, select, run } = setup(t);
  const cmd = select();
  assert(run(cmd).contacts.approved);
  const config = { studio: [person], cloud: [person] };
  const other = (c: object) =>
    prospects(
      db,
      "cloud",
      c,
      new ContactDirectory(false, JSON.stringify(config), "cloud"),
    ).rows[0];
  other({ kind: "enable" });
  other({ kind: "assess", candidate });
  const cloud = other({
    kind: "sales",
    domain,
    revision: "",
    event: { kind: "decision", choice: "Shortlist" },
  });
  const token = cloud.contacts.choices[0].token;
  assert(token);
  assert.notEqual(token, cmd.token);
  assert(other({ ...cmd, token }).contacts.approved);
  config.studio.push({
    ...person,
    domain: "other.invalid",
    email: "another@other.invalid",
    check: { ...check, provider: "LAB", reference: "RESULT01" },
  });
  const local = (c: object) =>
    prospects(
      db,
      "studio",
      c,
      new ContactDirectory(false, JSON.stringify(config), "studio"),
    ).rows[0];
  assert(local({ kind: "read" }).contacts.needsReview);
  assert.throws(() => local(cmd));
  assert.equal(other({ kind: "read" }).contacts.approved, token);
});
