import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab";
import { Staff } from "../../../server/team/staff";
import { Registry, catalog } from "../../../server/extensions/extensions";
import { GroupAccess, GroupChanged } from "../../../server/projects/groupAccess";
function setup() {
  const db = new Lab(":memory:").db,
    staff = new Staff(db),
    reg = new Registry(db, staff),
    g = new GroupAccess(db, staff, reg);
  const o = "studio" as const;
  const hire = (name: string) =>
    staff
      .apply(o, {
        kind: "ownerHire",
        name,
        role: "Researcher",
        specialty: "Designer",
      })
      .employees.at(-1)!.id;
  const direct = hire("Hana"),
    a = hire("Mae"),
    b = hire("James"),
    owner = "studio-researcher";
  const app = reg.apply(o, {
    kind: "install",
    employee: owner,
    spec: catalog[0],
  }).installed[0];
  const key = { id: app.spec.id, hash: app.hash };
  reg.apply(o, { ...key, kind: "share", employee: direct, confirm: true });
  for (const emp of [a, b, direct, owner])
    db.prepare("INSERT INTO reporting VALUES(?,?,?,?)").run(
      o,
      emp,
      "Design",
      "studio-manager",
    );
  const input = { ...key, kind: "department", target: "Design" };
  const move = (emp: string, dep: string) =>
    db
      .prepare("UPDATE reporting SET department=? WHERE office=? AND id=?")
      .run(dep, o, emp);
  const review = (d = input) => ({
    ...d,
    digest: g.preview(o, d).digest,
    confirm: true,
  });
  return {
    db,
    staff,
    reg,
    g,
    o,
    hire,
    a,
    b,
    direct,
    owner,
    input,
    move,
    review,
    check: (emp: string) => reg.check(o, key.id, emp).nonce,
  };
}
test("membership changes reject stale batches and leaving permanently revokes only the scoped grant", () => {
  const {
    db,
    staff,
    reg,
    g,
    o,
    hire,
    a,
    b,
    direct,
    owner,
    input,
    move,
    review,
    check,
  } = setup();
  try {
    const before = [check(direct), check(owner)],
      stale = review();
    move(b, "Ops");
    assert.throws(() => g.apply(o, stale), GroupChanged);
    assert.throws(() => check(a));
    move(b, "Design");
    const approved = review();
    assert.throws(() => g.apply(o, { ...approved, confirm: false }));
    assert.throws(() => g.apply("cloud", approved));
    g.apply(o, approved);
    assert.throws(() => g.apply(o, approved));
    const pin = check(a),
      other = check(b);
    assert.equal(new Registry(db, staff).check(o, input.id, b).nonce, other);
    move(direct, "Ops");
    move(owner, "Ops");
    move(a, "Ops");
    move(a, "Design");
    assert.throws(() => check(a));
    assert.equal(check(b), other);
    assert.deepEqual([check(direct), check(owner)], before);
    const late = hire("Late arrival");
    assert.throws(() => check(late));
    g.apply(o, review());
    assert.notEqual(check(a), pin);
    db.prepare("DELETE FROM reporting WHERE id=?").run(b);
    assert.throws(() => check(b));
    reg.apply(o, {
      ...input,
      kind: "suspend",
      shareDigest: reg.list(o).installed[0].shareDigest,
    });
    assert.equal(
      db.prepare("SELECT count(*) n FROM checklist_origins").get()?.n,
      0,
    );
  } finally {
    db.close();
  }
});
test("role and company snapshots respect independent grants, retirement and individual revoke", () => {
  const { db, staff, reg, g, o, a, b, input, move, review, check } = setup();
  try {
    g.apply(o, review({ ...input, kind: "role", target: "Designer" }));
    const pin = check(a);
    move(a, "Ops");
    assert.equal(check(a), pin);
    const team = staff.get(o);
    team.employees.find((p) => p.id === a)!.specialty = "Writer";
    db.prepare("UPDATE staff_rosters SET body=? WHERE office=?").run(
      JSON.stringify(team),
      o,
    );
    assert.throws(() => check(a));
    const company = { ...input, kind: "company", target: "" };
    assert(g.preview(o, company).review.some((p) => p.status === "Ineligible"));
    g.apply(o, review(company));
    const companyPin = check(a);
    reg.apply(o, {
      ...input,
      kind: "unshare",
      nonce: check(b),
      employee: b,
      confirm: true,
    });
    assert.throws(() => check(b));
    assert.equal(check(a), companyPin);
    staff.apply(o, { kind: "retire", employee: a });
    assert.equal(
      db.prepare("SELECT count(*) n FROM checklist_origins").get()?.n,
      0,
    );
  } finally {
    db.close();
  }
});
test("failure mid-batch cannot leave unscoped access", () => {
  const { db, g, o, a, b, review, check } = setup();
  try {
    db.exec(
      "CREATE TRIGGER fail_batch BEFORE INSERT ON checklist_origins WHEN (SELECT count(*) FROM checklist_origins)=1 BEGIN SELECT RAISE(ABORT,'fixture refusal'); END",
    );
    assert.throws(() => g.apply(o, review()), /fixture refusal/);
    assert.throws(() => check(a));
    assert.throws(() => check(b));
  } finally {
    db.close();
  }
});
test("a suspended installation invalidates the exact company preview even after resuming", () => {
  const { db, reg, g, o, input, review, check, a } = setup();
  try {
    const stale = review({ ...input, kind: "company", target: "" });
    const paused = reg.apply(o, {
      ...input,
      kind: "suspend",
      shareDigest: reg.list(o).installed[0].shareDigest,
    }).installed[0];
    assert.throws(() => g.apply(o, stale), GroupChanged);
    const restored = reg.apply(o, {
      ...input,
      hash: paused.hash,
      kind: "resume",
    }).installed[0];
    assert.throws(
      () => g.apply(o, { ...stale, hash: restored.hash }),
      GroupChanged,
    );
    assert.throws(() => check(a));
  } finally {
    db.close();
  }
});
