import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { prospects } from "../../../plugins/prospects/prospects";
import { SalesLists, type Criteria } from "../../../plugins/sales/salesLists";
const base: Criteria = {
  name: "Growth",
  role: "Owner",
  match: "any",
  rules: [
    { enabled: true, phrase: "new location", days: 7 },
    { enabled: true, phrase: "hiring", days: 2 },
  ],
};
function fixture(t: import("node:test").TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const lists = new SalesLists(db);
  for (const o of ["studio", "cloud"] as const)
    prospects(db, o, { kind: "enable" });
  const run = (cmd: object) => lists.run("studio", cmd)!;
  const add = (domain: string, extra = {}, days = 0) =>
    prospects(db, "studio", {
      kind: "assess",
      candidate: {
        domain,
        signal: "New location open",
        source: "https://news." + domain + "/",
        observed: new Date(Date.now() - days * 86400000)
          .toISOString()
          .slice(0, 10),
        role: "Clinic owner",
        profile: "Dental",
        history: "clear",
        verified: true,
        matches: true,
        ...extra,
      },
    });
  const create = (criteria = base) =>
    run({ kind: "save", criteria, confirm: true, prior: null });
  return { db, lists, run, add, create };
}
test("matching checks boundaries, role, dates, first party, fit, history, enabled rules and pass", (t) => {
  const { add, create, db } = fixture(t);
  add("a.invalid", {}, 7);
  add("b.invalid", { signal: "Rehiring only" });
  add("c.invalid", { role: "Coworker" });
  add("d.invalid", { source: "https://badd.invalid/" });
  add("e.invalid", { signal: "Hiring" }, 3);
  add("f.invalid", { history: "replied" });
  add("g.invalid", { verified: false });
  add("h.invalid", { matches: false });
  add("i.invalid", {}, -1);
  add("j.invalid", { signal: "HIRING at our new-location" });
  add("k.invalid");
  prospects(db, "studio", {
    kind: "sales",
    revision: "",
    domain: "k.invalid",
    event: { kind: "decision", choice: "Pass" },
  });
  const live = create().live;
  assert.deepEqual(
    live.matches.map((x) => x.domain),
    ["j.invalid", "a.invalid"],
  );
  assert.equal(live.held.length, 9);
  assert.equal(
    live.held.find((x) => x.domain === "d.invalid")?.reason,
    "Source outside business domain",
  );
  assert.equal(
    create({ ...base, name: "Both", match: "all" }).live.matches.length,
    1,
  );
  assert.equal(
    create({
      ...base,
      name: "Off",
      rules: base.rules.map((r) => ({ ...r, enabled: false })),
    }).live.matches.length,
    0,
  );
  assert.throws(() => create({ ...base, name: "Growth!" }));
  assert.throws(() =>
    create({
      ...base,
      name: "Duplicate",
      rules: [base.rules[0], { ...base.rules[0], phrase: "New-location" }],
    }),
  );
});
test("fixed review membership survives new leads, suppression, changing rules, archive and restart", (t) => {
  const { lists, run, create, add, db } = fixture(t);
  add("first.invalid");
  const initial = create(),
    { id, revision } = initial.list!;
  const record = { kind: "record", id, digest: initial.digest, confirm: true };
  assert.throws(() => run({ ...record, confirm: false }));
  const first = run(record).review!;
  assert.throws(() => run(record));
  assert.throws(() => lists.run("cloud", record));
  assert.throws(() =>
    lists.run("cloud", { kind: "history", id, snapshot: first.id }),
  );
  add("second.invalid");
  assert.throws(() => run(record));
  const expanded = run({ kind: "view", id });
  assert.equal(expanded.live.matches.length, 2);
  assert.equal(expanded.review?.members.length, 1);
  const second = run({ ...record, digest: expanded.digest }).review!;
  prospects(db, "studio", { kind: "suppress", domain: "first.invalid" });
  assert.throws(() => run({ ...record, digest: expanded.digest }));
  const historic = run({ kind: "history", id, snapshot: first.id });
  assert.equal(historic.review?.members[0].domain, "first.invalid");
  assert.equal(historic.live.matches[0].domain, "second.invalid");
  const update = {
    kind: "save",
    prior: { id, revision },
    criteria: {
      ...base,
      rules: base.rules.map((r) => ({ ...r, enabled: false })),
    },
    confirm: true,
  };
  const off = run(update);
  assert.throws(() => run(update));
  assert.equal(off.live.matches.length, 0);
  assert.equal(off.review?.members.length, 2);
  const archive = run({
    kind: "archive",
    confirm: true,
    id,
    revision: off.list!.revision,
  });
  assert(archive.list?.archived);
  assert.throws(() => run(record));
  const fresh = new SalesLists(db);
  assert.deepEqual(
    fresh.run("studio", { kind: "history", id, snapshot: second.id })?.review,
    second,
  );
  prospects(db, "studio", { kind: "disable" });
  assert.equal(fresh.run("studio", { kind: "view" }), null);
  assert.throws(() =>
    fresh.run("studio", { kind: "history", id, snapshot: first.id }),
  );
});
test("review rejects stale matching evidence even with unchanged count or domain", (t) => {
  const { db, create, add, run } = fixture(t);
  add("lead.invalid");
  const { list, digest } = create();
  const record = { kind: "record", id: list!.id, confirm: true, digest };
  for (const source of [
    "https://lead.invalid/news",
    "https://other.invalid/",
  ]) {
    db.prepare("UPDATE prospects SET body=json_set(body,'$.source',?)").run(
      source,
    );
    assert.throws(() => run(record));
  }
  assert.equal(run({ kind: "view" }).history.length, 0);
});
