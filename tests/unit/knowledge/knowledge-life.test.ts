import { Vault } from "../../../server/workspace/vault.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { buildPlan } from "../../../server/operations/objectives.ts";
import { serve } from "../../../server/http.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("supersession excludes stale references and replacement staff inherit current evidence until expiry", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const lab = new Lab(":memory:"),
    s = serve(lab),
    v = new Vault(lab),
    r = new Runner(lab);
  const draft = { source: "handoff", text: "Plan first revision" };
  const [old] = v.handle("studio", { kind: "save", draft });
  draft.text = "Plan second revision";
  assert.throws(() => v.handle("studio", { kind: "save", draft }));
  v.handle("studio", { kind: "save", draft, previous: old.id, days: 1 });
  assert.throws(() =>
    v.handle("studio", { kind: "save", draft, previous: old.id }),
  );
  r.team.apply("studio", { kind: "policy", allowHiring: true });
  r.team.apply("studio", { kind: "retire", employee: "studio-researcher" });
  const employee = r.team
    .apply("studio", { kind: "hire", name: "New hire", role: "Researcher" })
    .employees.at(-1)!.id;
  const prompt = () =>
    buildPlan(r, "studio", {
      employee,
      goal: "Verify plan evidence",
      skills: false,
      recall: true,
      approved: false,
    }).prompt;
  assert.match(prompt(), /second revision/);
  assert.doesNotMatch(prompt(), /first revision/);
  t.mock.timers.tick(86400001);
  assert.doesNotMatch(prompt(), /second revision/);
  assert.equal(v.read("studio").length, 0);
  s.close();
});
import { Conversations } from "../../../server/conversation/conversations.ts";
import { Notebook } from "../../../server/knowledge/notebook.ts";
import { organize, chart } from "../../../server/team/organization.ts";
import { Projects } from "../../../server/projects/projects.ts";
import { randomUUID } from "node:crypto";

test("restore creates a new revision without extending retention or leaking history", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const lab = new Lab(":memory:");
  new Runner(lab);
  const v = new Vault(lab);
  const first = v.handle("studio", {
    kind: "save",
    draft: { source: "Policy", text: "Earlier terms" },
    days: 7,
  })[0];
  t.mock.timers.tick(86400000);
  const next = v.handle("studio", {
    kind: "save",
    draft: { source: "Policy", text: "Updated terms" },
    previous: first.id,
  })[0];
  assert.equal(next.expires, first.expires);
  assert.equal(v.history("studio", next.id)[0].purge, first.expires);
  assert.deepEqual(v.history("cloud", next.id), []);
  assert.doesNotMatch(v.exportNotes("studio"), /Earlier terms/);
  const restore = { kind: "restore", current: next.id, revision: first.id };
  assert.throws(() => v.handle("cloud", restore));
  const current = v.handle("studio", restore)[0];
  assert.equal(current.text, first.text);
  assert.notEqual(current.id, first.id);
  assert.equal(current.previous, next.id);
  assert.equal(current.expires, first.expires);
  assert.throws(() => v.handle("studio", restore));
  assert.throws(() =>
    v.handle("studio", {
      kind: "save",
      previous: first.id,
      draft: { source: "Policy", text: "Stale response" },
    }),
  );
  t.mock.timers.tick(6 * 86400000);
  assert.deepEqual(v.read("studio"), []);
  assert.equal(
    lab.db.prepare("SELECT count(*) n FROM note_archive").get()?.n,
    0,
  );
});
test("history is bound to one source chain and purged on forget or day 30", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const lab = new Lab(":memory:");
  const v = new Vault(lab);
  function pair(source: string) {
    const old = v.handle("studio", {
      kind: "save",
      draft: { source, text: "v1" },
    })[0];
    const next = v.handle("studio", {
      kind: "save",
      draft: { source, text: "v2" },
      previous: old.id,
    })[0];
    return { old, next };
  }
  const a = pair("A"),
    b = pair("B");
  assert.throws(() =>
    v.handle("studio", {
      kind: "restore",
      current: a.next.id,
      revision: b.old.id,
    }),
  );
  v.handle("studio", { kind: "forget", id: a.next.id });
  assert.equal(
    lab.db.prepare("SELECT count(*) n FROM note_archive").get()?.n,
    1,
  );
  const replacement = pair("A");
  assert.throws(() =>
    v.handle("studio", {
      kind: "restore",
      current: replacement.next.id,
      revision: a.old.id,
    }),
  );
  t.mock.timers.tick(30 * 86400000);
  assert.deepEqual(v.history("studio", b.next.id), []);
  assert.equal(v.read("studio").length, 2);
});
test("scoped notes require a live identity, project membership, and the original department", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const r = new Runner(new Lab(":memory:")),
    c = new Conversations(r),
    p = new Projects(c),
    n = new Notebook(c);
  const [employee] = chart(c, "studio");
  const move = (department: string) =>
    organize(c, "studio", [{ ...employee, department }], true);
  move("Design");
  n.edit("studio", {
    scope: "department",
    target: "Design",
    text: "Layout advice",
  });
  assert.equal(n.recall("studio", "studio-researcher", "layout").length, 1);
  move("Research");
  move("Design");
  assert.equal(n.recall("studio", "studio-researcher", "layout").length, 0);
  const project = randomUUID();
  p.start("studio", {
    goal: "Draft a plan",
    id: project,
    employee: "studio-researcher",
    limit: 5,
    due: "",
    recall: true,
  });
  const other = r.team
    .apply("studio", { kind: "ownerHire", name: "Another", role: "Researcher" })
    .employees.at(-1)!;
  n.edit("studio", {
    scope: "project",
    target: project,
    text: "Private rubric",
    days: 1,
  });
  assert.deepEqual(n.recall("studio", other.id, "rubric", project), []);
  assert.equal(
    n.recall("studio", "studio-manager", "rubric", project).length,
    1,
  );
  for (const scope of ["owner", "customer"])
    assert.throws(() =>
      n.edit("studio", { scope, target: project, text: "Unexpected" }),
    );
  assert.throws(() =>
    n.edit("studio", {
      scope: "project",
      target: project,
      text: "password=fixture",
    }),
  );
  r.team.apply("studio", { kind: "retire", employee: "studio-researcher" });
  assert.deepEqual(
    n.recall("studio", "studio-researcher", "rubric", project),
    [],
  );
  t.mock.timers.tick(86400000);
  assert.deepEqual(n.recall("studio", "studio-manager", "rubric", project), []);
});

import { customerReference } from "../../../server/knowledge/referenceIndex.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
test("private owner notes require explicit shared copy with unchanged expiry", async () => {
  const r = new Runner(new Lab(":memory:")),
    office = new OfficeService(new Conversations(r));
  office.notes.edit("studio", {
    scope: "owner",
    target: "owner",
    text: "Seasonal objectives",
    days: 7,
  });
  const [n] = office.notes.all("studio");
  assert.deepEqual(
    office.notes.recall("studio", "studio-manager", "seasonal"),
    [],
  );
  const share = { kind: "shareNote", id: n.id };
  await assert.rejects(office.act("studio", share));
  await assert.rejects(office.act("cloud", { ...share, confirm: true }));
  await office.act("studio", { ...share, confirm: true });
  assert.equal(new Vault(r.lab).read("studio")[0].expires, n.expires);
  assert.equal(
    office.notes.recall("studio", "studio-manager", "seasonal").length,
    1,
  );
});
test("customer fixture requires scoped permission before and after read", async () => {
  const r = new Runner(new Lab(":memory:")),
    n = new Notebook(new Conversations(r));
  const key = {
    office: "studio" as const,
    employee: "studio-manager",
    customer: "A",
  };
  let enabled = true,
    calls = 0;
  const check = (
    k:
      | Readonly<typeof key>
      | { office: string; employee: string; customer: string },
  ) =>
    enabled &&
    k.office === key.office &&
    k.employee === key.employee &&
    k.customer === key.customer;
  const read = async () => {
    calls++;
    return "fixture";
  };
  assert.equal(
    await customerReference(n, { ...key, customer: "B" }, check, read),
    undefined,
  );
  assert.equal(calls, 0);
  assert.equal(await customerReference(n, key, check, read), "fixture");
  assert.equal(
    await customerReference(n, key, check, async () => {
      enabled = false;
      return "hidden";
    }),
    undefined,
  );
  assert.deepEqual(n.all("studio"), []);
});
