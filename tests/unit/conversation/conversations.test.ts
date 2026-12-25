import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { hiringApprovalMessage } from "../../../src/conversation/chatIntent.ts";

test("an informal hiring approval does not claim to hire or start inference", async () => {
  const lab = new Lab(":memory:");
  let calls = 0;
  const runner = new Runner(lab, async () => {
    calls++;
    throw Error("Unexpected model call");
  });
  const chat = new Conversations(runner);
  const manager = chat.people("studio").find(person => person.role === "Manager")!;
  const before = chat.people("studio");
  try {
    const message = "i apporve your hiring";
    assert.equal(hiringApprovalMessage(message), true);
    assert.equal(hiringApprovalMessage("I approve the hiring plan."), true);
    assert.equal(hiringApprovalMessage("Which role should we hire?"), false);
    await chat.ask("studio", manager.id, message, randomUUID());
    assert.match(chat.history("studio", manager.id)[0].reply ?? "", /No hires were approved/);
    assert.deepEqual(chat.people("studio"), before);
    assert.equal(calls, 0);
  } finally {
    lab.db.close();
  }
});

test("manager and worker chat stay isolated and idempotent", async () => {
  const prompts: string[] = [];
  const c = new Conversations(
    new Runner(new Lab(":memory:"), async (_, p) => {
      prompts.push(p);
      return { status: "ok", text: "Sure", tokens: 3 };
    }),
  );
  const id = randomUUID();
  for (let i = 0; i < 2; i++)
    await c.ask("studio", "studio-manager", "blue socks", id);
  await c.ask("studio", "studio-manager", "what color?", randomUUID());
  await c.ask("studio", "studio-researcher", "Compare prices", randomUUID());
  assert.equal(prompts.length, 3);
  assert.match(prompts[1], /blue socks/);
  assert.doesNotMatch(prompts[2], /blue socks/);
  assert.equal(c.history("cloud", "studio-manager").length, 0);
  await assert.rejects(c.ask("cloud", "studio-manager", "hi", randomUUID()));
  assert.equal(c.r.team.authorized("studio", "studio-manager"), false);
});
import { chart, organize } from "../../../server/team/organization.ts";
test("description is a preview, reporting lines are flexible and atomic", async () => {
  const r = new Runner(new Lab(":memory:"), async () => ({
    status: "ok",
    tokens: 2,
    text: JSON.stringify(seats),
  }));
  const c = new Conversations(r);
  const seats = chart(c, "studio");
  seats.push({
    ...seats[0],
    name: "Rae",
    lead: seats[0].name,
    department: "Lab",
  });
  assert.deepEqual(await c.suggest("studio", "add Rae", randomUUID()), seats);
  assert.equal(c.people("studio").length, 2);
  organize(c, "studio", seats, true);
  assert.deepEqual(chart(c, "studio"), seats);
  seats[0].lead = "Rae";
  assert.throws(() => organize(c, "studio", seats, true), /loop/);
  assert.equal(chart(c, "cloud").length, 1);
  assert.equal(chart(c, "studio")[0].lead, "Office manager");
});

import { Notebook } from "../../../server/knowledge/notebook.ts";
test("chat receipts record opted-in notes and prevent duplicate concurrent turns", async () => {
  const lab = new Lab(":memory:");
  const runner = new Runner(lab, async () => ({
    status: "ok",
    tokens: 7,
    text: "ok",
  }));
  const c = new Conversations(runner);
  const notes = new Notebook(c);
  const manager = "studio-manager";
  notes.edit("studio", {
    scope: "person",
    target: manager,
    text: "Prefer an early call",
  });
  const first = c.ask("studio", manager, "call", randomUUID(), true);
  await assert.rejects(
    c.ask("studio", manager, "second", randomUUID()),
    /current reply/,
  );
  await first;
  const job = runner.list("studio").jobs[0];
  assert.equal(job.options?.recall, true);
  assert.deepEqual(job.sources, [notes.all("studio")[0].id]);
  await c.ask("studio", manager, "again", randomUUID());
  assert.deepEqual(runner.list("studio").jobs[0].sources, []);
});

import { OfficeService } from "../../../server/operations/officeService.ts";
test("the manager owns the employee name, never labels the owner with it and keeps speaker roles across restarts", async () => {
  const db = new Lab(":memory:");
  const prompts: string[] = [];
  const r = new Runner(db, async (_, prompt) => {
    prompts.push(prompt);
    return { status: "ok", text: "What would you like to plan?", tokens: 12 };
  });
  const roster = r.team.get("studio");
  roster.employees[0].name = "Ashil";
  db.db
    .prepare("UPDATE staff_rosters SET body=? WHERE office='studio'")
    .run(JSON.stringify(roster));
  const c = new Conversations(r),
    service = new OfficeService(c);
  const person = "studio-manager",
    id = randomUUID();
  await c.ask("studio", person, "hi", id);
  await c.ask("studio", person, "hi", id);
  assert.equal(c.history("studio", person).length, 1);
  assert.equal(
    c.history("studio", person)[0].reply,
    "Hi! I’m Ashil. What would you like the team to tackle?",
  );
  assert.equal(r.usage().used, 0);
  const profile = {
    person,
    version: 0,
    remit: "Coordinate design and QA.",
    voice: "Lead with the decision.",
  };
  await service.act("studio", { kind: "profile", profile });
  await assert.rejects(service.act("studio", { kind: "profile", profile }));
  await assert.rejects(service.act("cloud", { kind: "profile", profile }));
  await assert.rejects(
    service.act("studio", {
      kind: "profile",
      profile: { ...profile, version: 1, role: "Owner" },
    }),
  );
  await assert.rejects(
    service.act("studio", {
      kind: "profile",
      profile: { ...profile, version: 1, voice: "password=example" },
    }),
  );
  const fresh = new Conversations(
    new Runner(db, async (_, p) => {
      prompts.push(p);
      return { status: "ok", text: "Ready", tokens: 2 };
    }),
  );
  await fresh.ask(
    "studio",
    person,
    "Hi, can you explain who you are?",
    randomUUID(),
  );
  assert.equal(prompts.length, 1);
  const data = JSON.parse(prompts[0].split("\n").at(-1)!);
  assert.equal(data.self.name, "Ashil");
  assert.equal(data.self.role, "Manager");
  assert.equal(data.self.voice, profile.voice);
  assert.equal(data.self.remit, profile.remit);
  assert.equal(data.otherSpeaker, "company owner");
  assert.equal(data.data.history[0].owner, "hi");
  assert.match(data.data.history[0].employee, /I’m Ashil/);
  assert.equal(data.data.ownerMessage, "Hi, can you explain who you are?");
  assert.notEqual(
    service.view("studio").people[1].profile.voice,
    profile.voice,
  );
  assert.equal(service.list("studio").length, 0);
});

import { Host } from "../../../server/operations/workflows.ts";
test("portrait slots survive retirement, name reuse, and a second floor", () => {
  const r = new Runner(new Lab(":memory:"), async () => {
    throw Error("Unexpected AI");
  });
  const c = new Conversations(r);
  const host = new Host(r, () => true);
  const hire = (name: string) =>
    r.team.apply("studio", { kind: "ownerHire", role: "Researcher", name });
  for (let n = 0; n < 12; n++) hire("Staff " + n);
  const before = c.view("studio").people;
  r.team.apply("studio", { kind: "retire", employee: before[1].id });
  hire(before[1].name);
  const after = c.view("studio").people;
  assert.equal(after[1].portrait, 2);
  assert.equal(after[11].portrait, 0);
  assert.equal(after.at(-1)?.portrait, 2);
  assert.notEqual(after.at(-1)?.id, before[1].id);
  assert.deepEqual(
    after.map((p) => [p.id, p.portrait]),
    host.view("studio").roster.map((p) => [p.id, p.portrait]),
  );
  assert.equal(c.view("cloud").people[0].portrait, 0);
});
test("optional pronouns respect office, revision, legacy writes and explicit clearing", async () => {
  const r = new Runner(new Lab(":memory:"), async () => {
    throw Error("Unexpected AI");
  });
  const c = new Conversations(r),
    service = new OfficeService(c);
  const peek = () => c.view("studio").people[0].profile.pronouns;
  const save = (version: number, pronouns?: string) =>
    service.act("studio", {
      kind: "profile",
      profile: {
        person: "studio-manager",
        version,
        voice: "Friendly and direct",
        remit: "Coordinate the team",
        pronouns,
      },
    });
  assert.equal(peek(), "");
  await save(0, " they/them ");
  await assert.rejects(save(0, "she/her"));
  await assert.rejects(save(1, "she\nher"));
  await save(1);
  assert.equal(peek(), "they/them");
  assert.equal(c.view("cloud").people[0].profile.pronouns, "");
  await save(2, "");
  assert.equal(peek(), "");
});

test("profile migration preserves the existing revision and defaults to no pronouns", () => {
  const lab = new Lab(":memory:");
  lab.db
    .exec(`CREATE TABLE IF NOT EXISTS employee_profiles(office TEXT,employee TEXT,version INTEGER,remit TEXT,voice TEXT,PRIMARY KEY(office,employee));
    INSERT INTO employee_profiles(office,employee,version,remit,voice) VALUES('studio','studio-manager',4,'Lead research','Be concise')`);
  for (let i = 0; i < 2; i++) {
    const profile = new Conversations(new Runner(lab)).view("studio").people[0]
      .profile;
    assert.equal(profile.version, 4);
    assert.equal(profile.voice, "Be concise");
    assert.equal(profile.pronouns, "");
  }
  lab.db.close();
});

test("chat conversations create zero new projects", async () => {
  const lab = new Lab(":memory:");
  const prompts: string[] = [];
  const r = new Runner(lab, async (_, prompt) => {
    prompts.push(prompt);
    return {
      status: "ok",
      text: "I can help outline a brief when you are ready.",
      tokens: 4,
    };
  });
  const c = new Conversations(r);
  const service = new OfficeService(c);
  assert.equal(service.list("studio").length, 0);
  await service.act("studio", {
    kind: "ask",
    person: "studio-manager",
    text: "Assign Maya to draft a launch memo",
    id: randomUUID(),
    recall: false,
  });
  await service.act("studio", {
    kind: "ask",
    person: "studio-researcher",
    text: "Start a pricing project now",
    id: randomUUID(),
    recall: false,
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /Chat does not assign work\./);
  assert.equal(service.list("studio").length, 0);
  assert.equal(service.list("cloud").length, 0);
  assert.equal(lab.db.prepare("SELECT count(*) n FROM projects").get()?.n, 0);
  lab.db.close();
});

test("CEO chat includes live Local CRM, outreach draft, and recurring workflow counts without leaking secrets", async () => {
  const lab = new Lab(":memory:");
  const prompts: string[] = [];
  const r = new Runner(lab, async (_, prompt) => {
    prompts.push(prompt);
    return {
      status: "ok",
      text: "You have 1 outreach draft awaiting approval and 1 proposal ready.",
      tokens: 8,
    };
  });
  const c = new Conversations(r);
  const service = new OfficeService(c);
  const manager = c.people("studio").find((p) => p.role === "Manager")!;
  const researcher = c.people("studio").find((p) => p.role === "Researcher")!;

  r.companyTools.grantLocalCrm("studio", manager.id, true);
  r.companyTools.apply(
    "studio",
    manager.id,
    r.companyTools.view("studio", false).version,
    "northstar.example",
    {
      createCrm: true,
      leads: [
        {
          domain: "northstar.example",
          company: "Northstar Labs",
          stage: "Proposal ready",
          next: "Review proposal",
        },
      ],
    },
  );
  const op = service.recurringOperations.create(
    "studio",
    {
      title: "30-min Prospect Research",
      assignee: researcher.id,
      intervalMinutes: 30,
      kind: "lead_outreach",
      maxOutreach: 2,
      prompt: "Find qualified agency prospects and stage outreach drafts.",
    },
    manager.id,
  );
  lab.db
    .prepare(
      `INSERT INTO recurring_outreach_drafts (
        id, operation_id, office, project_id, company, domain,
        recipient, subject, body, rationale, status, created_at
      ) VALUES (?, ?, ?, NULL, 'Northstar Labs', 'northstar.example',
        'secret-contact@northstar.example', 'Hello', 'Body', 'Fit', 'draft', ?)`,
    )
    .run(randomUUID(), op.id, "studio", Date.now());

  await service.act("studio", {
    kind: "ask",
    person: manager.id,
    text: "Do I need to do anything for you now?",
    id: randomUUID(),
    recall: false,
  });
  await service.act("studio", {
    kind: "ask",
    person: researcher.id,
    text: "How are things going?",
    id: randomUUID(),
    recall: false,
  });

  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /"readyForOwnerApproval":1/);
  assert.match(prompts[0], /"Proposal ready":1/);
  assert.match(prompts[0], /30-min Prospect Research/);
  assert.doesNotMatch(prompts[0], /secret-contact@northstar\.example/);
  assert.doesNotMatch(prompts[1], /"readyForOwnerApproval"/);
  lab.db.close();
});

test("CEO chat auto-starts linked internal work from start-work block when autoStart is enabled, strips JSON, and stays inert when disabled or conversational", async () => {
  const lab = new Lab(":memory:");
  let replyMode: "action" | "question" | "disabled" = "action";
  const r = new Runner(lab, async (_, prompt) => {
    if (prompt.includes("Choose who starts") || prompt.includes("Assign the first task")) {
      return {
        status: "ok",
        text: JSON.stringify({
          action: "assign",
          employee: "Maya",
          task: "Audit the onboarding flow and produce recommendations.",
          criteria: "Actionable audit with top 3 fixes.",
        }),
        tokens: 10,
      };
    }
    if (replyMode === "question") {
      return {
        status: "ok",
        text: "We currently have 0 open projects.",
        tokens: 5,
      };
    }
    return {
      status: "ok",
      text:
        "I’m kicking off an onboarding audit with the team right now.\n\n" +
        "```start-work\n" +
        JSON.stringify({
          goal: "Audit our client onboarding flow and write a 3-step improvement plan",
          success: "A concise audit with prioritized onboarding fixes and acceptance checks",
        }) +
        "\n```",
      tokens: 12,
    };
  });
  const c = new Conversations(r);
  const service = new OfficeService(c);
  const manager = c.people("studio").find((p) => p.role === "Manager")!;

  // 1. Actionable request with autoStart: true creates a linked project and strips the JSON block
  const turn1 = randomUUID();
  await service.act("studio", {
    kind: "ask",
    person: manager.id,
    text: "Audit our client onboarding flow and write a 3-step improvement plan.",
    id: turn1,
    recall: false,
    autoStart: true,
  });
  const projects1 = service.list("studio");
  assert.equal(projects1.length, 1);
  assert.equal(projects1[0].origin?.person, manager.id);
  assert.equal(projects1[0].origin?.message, turn1);
  assert.match(projects1[0].goal, /Audit our client onboarding flow/);
  const history1 = c.history("studio", manager.id).find((m) => m.id === turn1);
  assert.equal(
    history1?.reply,
    "I’m kicking off an onboarding audit with the team right now.",
  );

  // 2. Pure question creates zero additional projects even with autoStart: true
  replyMode = "question";
  const turn2 = randomUUID();
  await service.act("studio", {
    kind: "ask",
    person: manager.id,
    text: "How many projects are running right now?",
    id: turn2,
    recall: false,
    autoStart: true,
  });
  assert.equal(service.list("studio").length, 1);

  // 3. With autoStart: false, even a start-work block creates zero projects and is stripped cleanly
  replyMode = "disabled";
  const turn3 = randomUUID();
  await service.act("studio", {
    kind: "ask",
    person: manager.id,
    text: "Build a second internal checklist.",
    id: turn3,
    recall: false,
    autoStart: false,
  });
  assert.equal(service.list("studio").length, 1);
  const history3 = c.history("studio", manager.id).find((m) => m.id === turn3);
  assert.doesNotMatch(history3?.reply ?? "", /start-work/);
  lab.db.close();
});
