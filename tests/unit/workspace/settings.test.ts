import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { randomUUID } from "node:crypto";
import { catalog, validate, type Choices } from "../../../server/runtime/runSettings.ts";
import { inferenceArgs } from "../../../server/runtime/cli.ts";
const person = "studio-researcher";
test("agent defaults persist per office and chat rejects per-message overrides", async () => {
  const calls: Choices[] = [];
  const lab = new Lab(":memory:");
  const r = new Runner(lab, async (_e, _p, _s, settings) => {
    calls.push(settings!);
    return { status: "ok", tokens: 1, text: "yes" };
  });
  const b = new OfficeService(new Conversations(r));
  const settings = { model: "default", effort: "medium", priority: "high" };
  await b.act("studio", { kind: "defaults", person, settings });
  assert.deepEqual(new Runner(lab).settings.get("studio", person), settings);
  assert.equal(r.settings.get("cloud", person).effort, "low");
  await assert.rejects(b.act("cloud", { kind: "defaults", person, settings }));
  await assert.rejects(
    b.act("studio", {
      kind: "ask",
      text: "hi",
      person,
      id: randomUUID(),
      settings: { model: "--unsafe" },
    }),
  );
  await assert.rejects(
    b.act("studio", {
      kind: "ask",
      text: "hi",
      person,
      id: randomUUID(),
      settings: { model: "default", effort: "high" },
    }),
    /Change agent settings/,
  );
  await b.act("studio", {
    kind: "ask",
    text: "What is next?",
    person,
    id: randomUUID(),
  });
  assert.deepEqual(
    calls.map((x) => x.effort),
    ["medium"],
  );
  assert.deepEqual(r.list("studio").jobs[0].settings, settings);
  assert.throws(() => validate({ model: "default", effort: "ultra" }));
  assert.ok(
    inferenceArgs(settings as Choices).includes(
      'model_reasoning_effort="medium"',
    ),
  );
  assert.ok(!inferenceArgs().includes("--model"));
  const model = catalog()[1]?.model || "example";
  const args = inferenceArgs({ model, effort: "high" });
  assert.equal(args[args.indexOf("--model") + 1], model);
});
test("urgent projects run first within a queue pass, preserving equal-priority order and the shared cap", async () => {
  const calls: string[] = [];
  const r = new Runner(new Lab(":memory:"), async (_e, p, _s, settings) => {
    calls.push(
      JSON.parse(p.split("\n").at(-1)!).data.goal + " " + settings?.effort,
    );
    return { status: "ok", tokens: 5, text: "draft" };
  });
  const b = new OfficeService(new Conversations(r));
  r.settings.set("studio", person, { priority: "low", effort: "medium" });
  for (const [goal, settings] of [
    ["A", {}],
    ["B", { priority: "urgent", model: "default", effort: "high" }],
    ["C", {}],
  ])
    b.start("studio", {
      goal,
      id: randomUUID(),
      employee: person,
      limit: 5,
      due: "",
      recall: false,
      settings,
    });
  await b.resume();
  assert.deepEqual(calls, ["B high", "A medium", "C medium"]);
  const [p] = b.list("studio");
  b.change("studio", {
    id: p.id,
    revision: p.revision,
    op: "settings",
    settings: { priority: "urgent", model: "default", effort: "low" },
  });
  assert.equal(b.view("studio").projects[0].effective.priority, "urgent");
});
test("plan, draft and independent review resolve separately and record the actual run", async () => {
  const seen: Choices[] = [];
  const results = [
    JSON.stringify({
      action: "assign",
      employee: "Maya Chen",
      task: "Draft",
      criteria: "Use numbers",
      reason: "Need evidence",
    }),
    "Two items.",
    JSON.stringify({ action: "finish", reason: "Two checked" }),
  ];
  const r = new Runner(new Lab(":memory:"), async (_, __, ___, s) => {
    seen.push(s!);
    return { status: "ok", text: results.shift(), tokens: 20 };
  });
  const b = new OfficeService(new Conversations(r));
  const routing = {
    Planning: { effort: "high" },
    Assigned: { effort: "medium" },
    Review: { priority: "urgent", effort: "high" },
  };
  const input = {
    goal: "Write a draft",
    id: randomUUID(),
    limit: 3,
    employee: "",
    due: "",
    recall: false,
    routing,
  };
  assert.throws(() =>
    b.start("studio", {
      ...input,
      routing: { Planning: { model: "unknown:model" } },
    }),
  );
  b.start("studio", input);
  await b.resume();
  const p = b.list("studio")[0];
  assert.equal(p.state, "Ready");
  assert.deepEqual(
    seen.map((s) => s.effort),
    ["high", "medium", "high"],
  );
  assert.equal(seen[2].priority, "urgent");
  assert.deepEqual(
    p.receipts?.map((s) => s.actor),
    [p.manager, person, p.manager],
  );
  assert.equal(
    p.receipts?.reduce((n, v) => n + v.tokens!, 0),
    60,
  );
});

test("hiring saves settings atomically and restructuring leaves existing profiles alone", async () => {
  const lab = new Lab(":memory:");
  const r = new Runner(lab);
  const service = new OfficeService(new Conversations(r));
  const base = service.view("studio").seats;
  const settings = { model: "default", effort: "high", priority: "urgent" };
  const hire = {
    name: "Robin",
    specialty: "Design",
    department: "Creative",
    lead: "Office manager",
    settings,
  };
  await assert.rejects(
    service.act("studio", {
      kind: "structure",
      seats: [
        ...base,
        hire,
        { ...hire, name: "Kim", settings: { model: "invalid-model" } },
      ],
    }),
  );
  assert.equal(service.view("studio").seats.length, base.length);
  await service.act("studio", { kind: "structure", seats: [...base, hire] });
  const id = service.view("studio").people.find((p) => p.name === "Robin")!.id;
  await service.act("studio", {
    kind: "structure",
    seats: [...base, { ...hire, settings: { effort: "low" } }],
  });
  assert.deepEqual(new Runner(lab).settings.get("studio", id), settings);
  const reviewer = r.team
    .apply("studio", {
      kind: "ownerHire",
      name: "Robin B",
      role: "Reviewer",
      settings,
    })
    .employees.at(-1)!;
  assert.deepEqual(r.settings.get("studio", reviewer.id), settings);
});
