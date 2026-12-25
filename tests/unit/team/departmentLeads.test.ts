import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";

async function setup(t: import("node:test").TestContext) {
  const lab = new Lab(":memory:");
  t.after(() => lab.db.close());
  const r = new Runner(lab);
  const service = new OfficeService(new Conversations(r));
  const o = "studio" as const;
  await service.act(o, {
    kind: "structure",
    base: service.view(o).seats,
    seats: [
      ...service.view(o).seats,
      {
        name: "Jay",
        specialty: "Writing",
        department: "Creative",
        lead: "Office manager",
      },
    ],
  });
  const jay = service.view(o).people.find((p) => p.name === "Jay");
  assert.ok(jay);
  return { lab, r, service, o, jay };
}

test("setting and clearing department lead leaves seats unchanged", async (t) => {
  const { service, o, jay } = await setup(t);
  const seatsBefore = structuredClone(service.view(o).seats);
  const baseLeads = service.view(o).departmentLeads;

  await service.act(o, {
    kind: "departmentLead",
    department: "  creative ",
    person: jay.id,
    revision: 0,
  });

  assert.deepEqual(service.view(o).departmentLeads.Creative, {
    person: jay.id,
    revision: 1,
  });
  assert.deepEqual(service.view(o).seats, seatsBefore);
  await assert.rejects(
    service.act(o, {
      kind: "structure",
      base: seatsBefore,
      baseLeads,
      seats: seatsBefore,
    }),
    /lead/i,
  );

  await service.act(o, {
    kind: "departmentLead",
    department: "Creative",
    person: "",
    revision: 1,
  });

  assert.deepEqual(service.view(o).departmentLeads.Creative, {
    person: "",
    revision: 2,
  });
  assert.deepEqual(service.view(o).seats, seatsBefore);
});

test("rejects stale revision without mutating current department lead", async (t) => {
  const { service, o, jay } = await setup(t);

  await service.act(o, {
    kind: "departmentLead",
    department: "Creative",
    person: jay.id,
    revision: 0,
  });

  await assert.rejects(() =>
    service.act(o, {
      kind: "departmentLead",
      department: "Creative",
      person: "",
      revision: 0,
    }),
  );

  assert.deepEqual(service.view(o).departmentLeads.Creative, {
    person: jay.id,
    revision: 1,
  });
});

test("rejects nonmember and cross-office department lead assignments", async (t) => {
  const { service, o } = await setup(t);
  const other = "apps" as const;

  await service.act(o, {
    kind: "structure",
    base: service.view(o).seats,
    seats: [
      ...service.view(o).seats,
      {
        name: "Sam",
        specialty: "Finance",
        department: "Operations",
        lead: "Office manager",
      },
    ],
  });
  const sam = service.view(o).people.find((p) => p.name === "Sam");
  assert.ok(sam);

  await service.act(other, {
    kind: "structure",
    base: service.view(other).seats,
    seats: [
      ...service.view(other).seats,
      {
        name: "Kai",
        specialty: "Writing",
        department: "Creative",
        lead: "Office manager",
      },
    ],
  });
  const kai = service.view(other).people.find((p) => p.name === "Kai");
  assert.ok(kai);

  await assert.rejects(() =>
    service.act(o, {
      kind: "departmentLead",
      department: "Creative",
      person: sam.id,
      revision: 0,
    }),
  );
  await assert.rejects(() =>
    service.act(o, {
      kind: "departmentLead",
      department: "Creative",
      person: kai.id,
      revision: 0,
    }),
  );

  const lead = service.view(o).departmentLeads.Creative;
  assert.equal(lead?.person ?? "", "");
  assert.equal(lead?.revision ?? 0, 0);
});

test("moving department lead to another department clears lead and increments revision", async (t) => {
  const { service, o, jay } = await setup(t);

  await service.act(o, {
    kind: "departmentLead",
    department: "Creative",
    person: jay.id,
    revision: 0,
  });

  const base = service.view(o).seats;
  await service.act(o, {
    kind: "structure",
    base,
    seats: base.map((seat) =>
      seat.name === "Jay" ? { ...seat, department: "Operations" } : seat,
    ),
  });

  assert.deepEqual(service.view(o).departmentLeads.Creative, {
    person: "",
    revision: 2,
  });
});

test("retiring department lead clears lead and increments revision", async (t) => {
  const { r, service, o, jay } = await setup(t);

  await service.act(o, {
    kind: "departmentLead",
    department: "Creative",
    person: jay.id,
    revision: 0,
  });

  await r.team.apply(o, { kind: "retire", employee: jay.id });

  assert.deepEqual(service.view(o).departmentLeads.Creative, {
    person: "",
    revision: 2,
  });
});

test("retirement binds lead duties, heartbeat, schedule and pending report identities", async (t) => {
  const { service, o, jay } = await setup(t);
  const preview = () => service.departure(o, jay.id);
  const retire = (p: ReturnType<typeof preview>) =>
    service.retire(o, jay.id, p.digest);
  const old = preview();
  service.leads.set(o, { department: "Creative", person: jay.id, revision: 0 });
  assert.throws(() => retire(old), /changed/);
  const lead = preview();
  assert.deepEqual(lead.duties.departments, ["Creative"]);
  service.checks.save(o, { person: jay.id, revision: 0, minutes: 60 });
  assert.throws(() => retire(lead), /changed/);
  const check = preview();
  assert.equal(check.duties.minutes, 60);
  const routine = (op: string, revision: number, options = {}) =>
    service.routines.act(o, {
      kind: "routine",
      person: jay.id,
      op,
      revision,
      ...options,
    });
  routine("draft", 0, { rule: { days: [1, 3], time: "09:00", zone: "UTC" } });
  assert.throws(() => retire(check), /changed/);
  const draft = preview();
  routine("once", 1);
  assert.throws(() => retire(draft), /changed/);
  const pending = preview();
  assert.equal(pending.duties.pending, 1);
  assert.equal(pending.duties.report?.status, "Draft");
  const report = service.routines.list(o)[jay.id].history[0];
  assert(!JSON.stringify(pending).includes(report.report));
  routine("review", 2, { receipt: report.id });
  assert.throws(() => retire(pending), /changed/);
  routine("once", 2);
  const final = preview();
  assert.equal(final.duties.pending, 1);
  assert.equal(service.checks.list(o)[jay.id].minutes, 60);
  retire(final);
  assert.equal(service.leads.list(o).Creative.person, "");
  assert.equal(service.checks.list(o)[jay.id].minutes, 0);
  const stopped = service.routines.list(o)[jay.id];
  assert.equal(stopped.status, "Employee inactive");
  assert.equal(service.routines.pendingCount(o), 1);
  routine("review", stopped.revision, { receipt: stopped.history[0].id });
  assert.equal(service.routines.pendingCount(o), 0);
  assert.throws(() => retire(final));
});
test("retiring a proposed check never installs or leaves a ghost duty", async (t) => {
  const { lab, service, o, jay } = await setup(t);
  lab.db
    .prepare("INSERT INTO proposed_heartbeats VALUES(?,?,?)")
    .run(o, jay.id, 240);
  const plan = service.departure(o, jay.id);
  assert.equal(plan.duties.proposed, 240);
  assert.equal(plan.duties.minutes, 0);
  service.retire(o, jay.id, plan.digest);
  assert.equal(service.checks.list(o)[jay.id], undefined);
});

test("comparison is scoped to the paused ticket and never starts work", async (t) => {
  const {service, o, jay, r} = await setup(t);
  service.start(o,{goal:"Write the weekly update",id:crypto.randomUUID(),employee:"studio-researcher",limit:5,due:"",recall:false});
  const plan=service.departure(o,"studio-researcher");
  service.retire(o,"studio-researcher",plan.digest);
  const [p]=service.list(o);
  const input={kind:"replacementOptions",project:p.id,revision:p.revision,ticket:p.tickets[0].id};
  const read=()=>service.replacementOptions(o,input);
  assert.deepEqual(read().map(w=>w.id),[jay.id]);
  assert.throws(()=>service.replacementOptions("cloud",input));
  assert.throws(()=>service.replacementOptions(o,{...input,ticket:crypto.randomUUID()}));
  assert.throws(()=>service.replacementOptions(o,{...input,revision:p.revision-1}));
  r.holds.change("employee:"+JSON.stringify([o,jay.id]),true,0);
  assert.deepEqual(read(),[]);
  assert.deepEqual(service.list(o),[p]);
  assert.equal(r.usage().used,0);
});

test("named empty department survives reload without creating a private knowledge key", async (t) => {
  const { lab, service, o } = await setup(t);
  const seatsBefore = structuredClone(service.view(o).seats);

  await service.act(o, { kind: "department", name: "Support" });
  assert.ok(service.view(o).departments.includes("Support"));
  assert.equal(
    service.view(o).seats.filter((s) => s.department === "Support").length,
    0,
  );
  assert.equal(
    lab.db
      .prepare("SELECT id FROM department_keys WHERE office=? AND name=?")
      .get(o, "Support"),
    undefined,
  );

  const reloaded = new OfficeService(new Conversations(new Runner(lab)));
  assert.ok(reloaded.view(o).departments.includes("Support"));
  assert.deepEqual(reloaded.view(o).seats, seatsBefore);
  assert.throws(
    () =>
      reloaded.notes.edit(o, {
        scope: "department",
        target: "Support",
        text: "Empty department note should stay blocked",
      }),
    /destination/i,
  );
});

test("named department survives last member departure while rotating its private knowledge key", async (t) => {
  const { lab, service, o } = await setup(t);

  await service.act(o, { kind: "department", name: "Support" });
  await service.act(o, {
    kind: "structure",
    base: service.view(o).seats,
    seats: [
      ...service.view(o).seats,
      {
        name: "Mira",
        specialty: "Operations",
        department: "Support",
        lead: "Office manager",
      },
    ],
  });
  const mira = service.view(o).people.find((p) => p.name === "Mira");
  assert.ok(mira);
  const oldKey = lab.db
    .prepare("SELECT id FROM department_keys WHERE office=? AND name=?")
    .get(o, "Support")?.id;
  assert.equal(typeof oldKey, "string");

  service.notes.edit(o, {
    scope: "department",
    target: "Support",
    text: "Escalation rule for Mira era",
  });
  assert.ok(
    service.notes
      .visible(o, mira.id)
      .some((n) => n.note === "Escalation rule for Mira era"),
  );

  const plan = service.departure(o, mira.id);
  service.retire(o, mira.id, plan.digest);

  const reloaded = new OfficeService(new Conversations(new Runner(lab)));
  assert.ok(reloaded.view(o).departments.includes("Support"));
  assert.equal(
    reloaded.view(o).seats.filter((s) => s.department === "Support").length,
    0,
  );
  assert.equal(
    lab.db
      .prepare("SELECT id FROM department_keys WHERE office=? AND name=?")
      .get(o, "Support"),
    undefined,
  );

  await reloaded.act(o, {
    kind: "structure",
    base: reloaded.view(o).seats,
    seats: [
      ...reloaded.view(o).seats,
      {
        name: "Owen",
        specialty: "Operations",
        department: "Support",
        lead: "Office manager",
      },
    ],
  });
  const owen = reloaded.view(o).people.find((p) => p.name === "Owen");
  assert.ok(owen);
  const newKey = lab.db
    .prepare("SELECT id FROM department_keys WHERE office=? AND name=?")
    .get(o, "Support")?.id;
  assert.equal(typeof newKey, "string");
  assert.notEqual(newKey, oldKey);
  assert.equal(
    reloaded.notes
      .visible(o, owen.id)
      .some((n) => n.note === "Escalation rule for Mira era"),
    false,
  );
});
