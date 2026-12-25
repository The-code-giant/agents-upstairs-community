import { identity } from "../../../server/workspace/identity.ts";
import { randomUUID } from "node:crypto";

import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import {
  maxTeam,
  presets,
  skills,
  validField,
} from "../../../src/team/specialties.ts";
import { starter } from "../../../src/team/roleGuide.ts";
import { staffing } from "../../../server/team/staffing.ts";

const STUDIO = "studio";

const WRITING_SKILLS = ["Outline copy", "Match tone", "Edit for clarity"];
const DESIGN_SKILLS = [
  "Map user flows",
  "Review accessibility",
  "Check visual hierarchy",
];
const ENGINEERING_SKILLS = [
  "Trace defects",
  "Assess architecture",
  "Design tests",
];
const REVIEW_SKILLS = ["Check claims", "Find contradictions", "Identify risks"];
const MANAGEMENT_SKILLS = [
  "Break down goals",
  "Delegate work",
  "Review handoffs",
];

function createService() {
  return new OfficeService(new Conversations(new Runner(new Lab(":memory:"))));
}

function draftHire(
  over: Record<string, unknown> = {},
  hireOver: Record<string, unknown> = {},
) {
  return {
    name: "Kai",
    specialty: "Writing",
    department: "Studio",
    lead: "Office manager",
    role: "Researcher",
    settings: { effort: "high" },
    ...over,
    hire: {
      remit: "Draft articles",
      voice: "Direct and warm",
      deliverable: "Article with sources",
      packs: ["Design"],
      ...hireOver,
    },
  };
}

test("hire researcher sets identity().deliverable and merges specialty + pack skills", async () => {
  const service = createService();
  const before = service.view(STUDIO);

  await service.act(STUDIO, {
    kind: "structure",
    base: before.seats,
    seats: [...before.seats, draftHire()],
  });

  const after = service.view(STUDIO);
  const kai = after.people.find((s) => s.name === "Kai");
  assert.ok(kai, "expected Kai to be added to studio seats");
  assert.equal(kai.role, "Researcher");
  assert.equal(kai.specialty, "Writing");

  const profile = identity(service.c.r, STUDIO, kai);
  assert.equal(profile.deliverable, "Article with sources");

  const got = profile.skills;
  for (const s of [...WRITING_SKILLS, ...DESIGN_SKILLS]) {
    assert.ok(got.includes(s), `expected skill "${s}"`);
  }
  assert.equal(new Set(got).size, got.length, "skills should be deduplicated");
});

test("two writers in the same studio keep distinct identities and pack skills", async () => {
  const service = createService();
  const before = service.view(STUDIO);

  const kaiHire = draftHire();
  const maraHire = draftHire(
    { name: "Mara" },
    {
      remit: "Write release notes",
      voice: "Crisp and analytical",
      deliverable: "Changelog with migration steps",
      packs: ["Engineering"],
    },
  );

  await service.act(STUDIO, {
    kind: "structure",
    base: before.seats,
    seats: [...before.seats, kaiHire, maraHire],
  });

  const after = service.view(STUDIO);
  const kai = after.people.find((s) => s.name === "Kai");
  const mara = after.people.find((s) => s.name === "Mara");
  assert.ok(kai && mara);
  assert.notEqual(kai.id, mara.id);
  assert.equal(kai.specialty, "Writing");
  assert.equal(mara.specialty, "Writing");

  const kaiId = identity(service.c.r, STUDIO, kai);
  const maraId = identity(service.c.r, STUDIO, mara);
  assert.equal(kaiId.deliverable, "Article with sources");
  assert.equal(maraId.deliverable, "Changelog with migration steps");
  assert.notEqual(kaiId.deliverable, maraId.deliverable);

  const kaiSkills = kaiId.skills;
  const maraSkills = maraId.skills;
  for (const s of DESIGN_SKILLS) {
    assert.ok(kaiSkills.includes(s));
    assert.ok(!maraSkills.includes(s));
  }
  for (const s of ENGINEERING_SKILLS) {
    assert.ok(maraSkills.includes(s));
    assert.ok(!kaiSkills.includes(s));
  }
});

test("hire reviewer applies Review skills and custom deliverable", async () => {
  const service = createService();
  const before = service.view(STUDIO);

  const reviewerHire = draftHire(
    { name: "Nora", role: "Reviewer", specialty: "Writing" },
    {
      remit: "Audit drafts for claims and gaps",
      voice: "Rigorous and concise",
      deliverable: "Fact-check memo with risk flags",
      packs: [],
    },
  );

  await service.act(STUDIO, {
    kind: "structure",
    base: before.seats,
    seats: [...before.seats, reviewerHire],
  });

  const after = service.view(STUDIO);
  const nora = after.people.find((s) => s.name === "Nora");
  assert.ok(nora);
  assert.equal(nora.role, "Reviewer");

  const profile = identity(service.c.r, STUDIO, nora);
  assert.equal(profile.deliverable, "Fact-check memo with risk flags");

  const got = profile.skills;
  for (const s of REVIEW_SKILLS) {
    assert.ok(got.includes(s), `expected Review skill "${s}"`);
  }
  for (const s of MANAGEMENT_SKILLS) {
    assert.ok(!got.includes(s), `reviewer must not receive "${s}"`);
  }
});

test("invalid second hire rolls back the entire structure change", async () => {
  const service = createService();
  const before = service.view(STUDIO);
  const beforeIds = before.people.map((s) => s.id);

  const validFirst = draftHire({ name: "Kai" });
  const invalidSecond = draftHire(
    {
      name: "Invalid",
    },
    { packs: ["Writing"] },
  );

  await assert.rejects(async () => {
    await service.act(STUDIO, {
      kind: "structure",
      base: before.seats,
      seats: [...before.seats, validFirst, invalidSecond],
    });
  });

  const after = service.view(STUDIO);
  for (const table of ["employee_skills", "employee_profiles", "run_defaults"])
    assert.equal(
      service.c.r.db.prepare("SELECT count(*) n FROM " + table).get()?.n,
      0,
    );
  assert.deepEqual(
    after.people.map((s) => s.id),
    beforeIds,
  );
  assert.equal(
    after.seats.some((s) => s.name === "Kai"),
    false,
    "valid first hire must be rolled back when second hire fails",
  );
});

test("hiring prevents role elevation via packs or unauthorized roles", async () => {
  const service = createService();
  const before = service.view(STUDIO);

  // 1. Unknown/privileged role must be rejected without mutating seats.
  await assert.rejects(async () => {
    await service.act(STUDIO, {
      kind: "structure",
      base: before.seats,
      seats: [...before.seats, draftHire({ name: "Sora", role: "Owner" })],
    });
  });
  assert.equal(service.view(STUDIO).seats.length, before.seats.length);

  // Skill instructions do not change the employee's authority.
  await service.act(STUDIO, {
    kind: "structure",
    base: before.seats,
    seats: [
      ...before.seats,
      draftHire({ name: "Devon" }, { packs: ["Management"] }),
    ],
  });
  const devon = service.view(STUDIO).people.find((p) => p.name === "Devon")!;
  assert.equal(devon.role, "Researcher");
  assert.throws(
    () =>
      service.c.r.team.managerHire(STUDIO, {
        kind: "hire",
        role: "Researcher",
        name: "Alice",
      }),
    /disabled/,
  );
});
test("manager proposals order existing employees first and discard settings and role overrides", async () => {
  let result: unknown;
  const r = new Runner(new Lab(":memory:"), async () => ({
    status: "ok",
    text: JSON.stringify(result),
    tokens: 55,
  }));
  const s = new OfficeService(new Conversations(r));
  const base = s.view(STUDIO).seats;
  result = [draftHire({ role: "Reviewer" }), ...base];
  const rows = await s.c.suggest(STUDIO, "Add Kai", randomUUID());
  assert.deepEqual(rows[0], base[0]);
  assert.equal(rows[1].name, "Kai");
  assert.equal("settings" in rows[1], false);
  assert.equal("role" in rows[1], false);
  assert.deepEqual(s.view(STUDIO).seats, base);
  await s.act(STUDIO, { kind: "structure", base, seats: rows });
  const kai = s.view(STUDIO).people.find((p) => p.name === "Kai")!;
  assert.equal(identity(r, STUDIO, kai).deliverable, "Article with sources");
  assert.equal(kai.profile.voice, "Direct and warm");
  assert.equal(kai.role, "Researcher");
});

test("a recreated employee with identical details invalidates a previously reviewed proposal", async () => {
  const s = createService(),
    initial = s.view(STUDIO);
  const seat = initial.seats[0];
  const target = initial.people.find((p) => p.name === seat.name)!;
  s.retire(STUDIO, target.id, s.departure(STUDIO, target.id).digest);
  await s.act(STUDIO, { kind: "structure", seats: [seat] });
  assert.deepEqual(s.view(STUDIO).seats, initial.seats);
  await assert.rejects(
    s.act(STUDIO, {
      kind: "structure",
      base: initial.seats,
      teamRevision: initial.teamRevision,
      seats: [seat, draftHire()],
    }),
    /Staffing changed/,
  );
  assert.equal(s.view(STUDIO).people.length, 2);
});

test("custom Accountant gets neutral specialty-specific skills without Research fallback while roles, presets and grants stay intact", async () => {
  const accountantSkills = skills({
    role: "Researcher",
    specialty: "Accountant",
  });
  assert.deepEqual(accountantSkills, [
    "Scope Accountant tasks",
    "Check Accountant details",
    "Draft Accountant summaries",
  ]);
  for (const researchSkill of presets.Research) {
    assert.equal(
      accountantSkills.includes(researchSkill),
      false,
      `custom specialty must not fall back to "${researchSkill}"`,
    );
  }
  assert.equal(skills({ role: "Researcher", specialty: "Research" }), presets.Research);
  assert.equal(skills({ role: "Researcher", specialty: "Writing" }), presets.Writing);
  assert.equal(skills({ role: "Researcher" }), presets.Research);
  assert.equal(skills({ role: "Researcher", specialty: "   " }), presets.Research);
  assert.equal(skills({ role: "Manager", specialty: "Accountant" }), presets.Management);
  assert.equal(skills({ role: "Reviewer", specialty: "Accountant" }), presets.Review);

  const service = createService();
  const before = service.view(STUDIO);
  const accountantHire = draftHire(
    { name: "Priya", specialty: "Accountant", department: "Finance" },
    starter("Researcher", "Accountant"),
  );
  const researcherHire = draftHire(
    { name: "Eli", specialty: "Research", department: "Insights" },
    starter("Researcher", "Research"),
  );
  const reviewerHire = draftHire(
    {
      name: "Owen",
      role: "Reviewer",
      specialty: "Accountant",
      department: "Finance",
    },
    starter("Reviewer", "Accountant"),
  );

  await service.act(STUDIO, {
    kind: "structure",
    base: before.seats,
    seats: [...before.seats, accountantHire, researcherHire, reviewerHire],
  });

  const after = service.view(STUDIO);
  const priya = after.people.find((p) => p.name === "Priya");
  const eli = after.people.find((p) => p.name === "Eli");
  const owen = after.people.find((p) => p.name === "Owen");
  assert.ok(priya && eli && owen);

  assert.equal(priya.specialty, "Accountant");
  assert.equal(priya.role, "Researcher");
  assert.equal(service.c.r.team.authorized(STUDIO, priya.id), true);

  const priyaProfile = identity(service.c.r, STUDIO, priya);
  assert.equal(
    priyaProfile.deliverable,
    "An internal Accountant draft with evidence, gaps and next steps.",
  );
  assert.deepEqual(priyaProfile.skills, accountantSkills);
  assert.ok(priyaProfile.remit.includes("Accountant"));
  for (const researchSkill of presets.Research) {
    assert.equal(priyaProfile.remit.includes(researchSkill), false);
    assert.equal(priyaProfile.skills.includes(researchSkill), false);
  }

  const eliProfile = identity(service.c.r, STUDIO, eli);
  assert.deepEqual(eliProfile.skills, presets.Research);

  assert.equal(owen.role, "Reviewer");
  assert.equal(service.c.r.team.authorized(STUDIO, owen.id), false);
  assert.deepEqual(identity(service.c.r, STUDIO, owen).skills, presets.Review);

  // Accountant beside a Researcher must not be classified as a Research candidate.
  const researchPick = staffing(
    service.c.r,
    STUDIO,
    "Who can research market trends?",
    service.c.people(STUDIO),
  );
  assert.ok(researchPick);
  assert.ok(researchPick.workers.some((w) => w.id === eli.id));
  assert.equal(
    researchPick.workers.some((w) => w.id === priya.id),
    false,
  );

  // Grant and manager-hiring boundaries remain untouched.
  assert.equal(
    after.access.choices.some((c) => c.users.includes(priya.id)),
    false,
  );
  assert.throws(
    () =>
      service.c.r.team.managerHire(STUDIO, {
        kind: "hire",
        role: "Researcher",
        name: "Unauthorized Hire",
      }),
    /disabled/,
  );

  // Accountant can explicitly opt into Research as an additional pack without changing role or grants.
  await service.act(STUDIO, {
    kind: "skills",
    person: priya.id,
    revision: 0,
    packs: ["Research"],
  });
  const updatedPriya = identity(service.c.r, STUDIO, priya);
  for (const s of [...accountantSkills, ...presets.Research]) {
    assert.ok(updatedPriya.skills.includes(s));
  }
  assert.equal(
    service.view(STUDIO).access.choices.some((c) => c.users.includes(priya.id)),
    false,
  );
});

test("hiring rejects blank specialties and checks exact specialty length boundaries atomically", async () => {
  const minSpecialty = "HR";
  const maxSpecialty = "Tax ".padEnd(42, "x");
  const overSpecialty = "Tax ".padEnd(43, "x");

  assert.equal(validField(""), false);
  assert.equal(validField("   "), false);
  assert.equal(validField("A"), false);
  assert.equal(validField(minSpecialty), true);
  assert.equal(validField(maxSpecialty), true);
  assert.equal(validField(overSpecialty), false);

  const service = createService();
  const before = service.view(STUDIO);

  for (const badSpecialty of ["", "   ", "A", overSpecialty]) {
    await assert.rejects(
      service.act(STUDIO, {
        kind: "structure",
        base: before.seats,
        seats: [
          ...before.seats,
          draftHire(
            { name: "BadSpec", specialty: badSpecialty },
            starter("Researcher", "Accountant"),
          ),
        ],
      }),
    );
  }
  assert.equal(service.view(STUDIO).people.length, before.people.length);
  assert.equal(
    service.c.r.db
      .prepare("SELECT count(*) n FROM employee_profiles")
      .get()?.n,
    0,
  );

  // Exact lower (2) and upper (42) specialty boundaries succeed with starter() remit/skills.
  await service.act(STUDIO, {
    kind: "structure",
    base: before.seats,
    seats: [
      ...before.seats,
      draftHire(
        { name: "MinRole", specialty: minSpecialty },
        starter("Researcher", minSpecialty),
      ),
      draftHire(
        { name: "MaxRole", specialty: maxSpecialty },
        starter("Researcher", maxSpecialty),
      ),
    ],
  });
  const after = service.view(STUDIO);
  const minPerson = after.people.find((p) => p.name === "MinRole");
  const maxPerson = after.people.find((p) => p.name === "MaxRole");
  assert.ok(minPerson && maxPerson);
  assert.equal(minPerson.specialty, minSpecialty);
  assert.equal(maxPerson.specialty, maxSpecialty);
  assert.deepEqual(identity(service.c.r, STUDIO, minPerson).skills, [
    "Scope HR tasks",
    "Check HR details",
    "Draft HR summaries",
  ]);
  assert.deepEqual(identity(service.c.r, STUDIO, maxPerson).skills, [
    "Scope " + maxSpecialty + " tasks",
    "Check " + maxSpecialty + " details",
    "Draft " + maxSpecialty + " summaries",
  ]);
});

test("hiring enforces the exact maxTeam seat limit atomically", async () => {
  const service = createService();
  const initial = service.view(STUDIO);
  assert.equal(initial.people.length, 2);

  // Fill to maxTeam - 1 (49 people: 1 manager + 48 seats) including a custom Accountant.
  const bulkHires = Array.from({ length: maxTeam - 3 }, (_, i) =>
    draftHire(
      {
        name: "Member " + (i + 1),
        specialty: i === 0 ? "Accountant" : "Writing",
      },
      starter("Researcher", i === 0 ? "Accountant" : "Writing"),
    ),
  );
  await service.act(STUDIO, {
    kind: "structure",
    base: initial.seats,
    seats: [...initial.seats, ...bulkHires],
  });
  const at49 = service.view(STUDIO);
  assert.equal(at49.people.length, maxTeam - 1);
  const profilesAt49 = Number(
    service.c.r.db
      .prepare("SELECT count(*) n FROM employee_profiles")
      .get()?.n,
  );

  // Adding 2 hires from 49 -> 51 must fail atomically with zero partial seats or profiles.
  await assert.rejects(
    service.act(STUDIO, {
      kind: "structure",
      base: at49.seats,
      seats: [
        ...at49.seats,
        draftHire(
          { name: "SeatFifty", specialty: "Accountant" },
          starter("Researcher", "Accountant"),
        ),
        draftHire(
          { name: "SeatFiftyOne", specialty: "Accountant" },
          starter("Researcher", "Accountant"),
        ),
      ],
    }),
  );
  assert.equal(service.view(STUDIO).people.length, maxTeam - 1);
  assert.equal(
    Number(
      service.c.r.db
        .prepare("SELECT count(*) n FROM employee_profiles")
        .get()?.n,
    ),
    profilesAt49,
  );

  // Adding 1 hire from 49 -> 50 (exact ceiling) succeeds.
  await service.act(STUDIO, {
    kind: "structure",
    base: at49.seats,
    seats: [
      ...at49.seats,
      draftHire(
        { name: "SeatFifty", specialty: "Accountant" },
        starter("Researcher", "Accountant"),
      ),
    ],
  });
  const at50 = service.view(STUDIO);
  assert.equal(at50.people.length, maxTeam);
  const profilesAt50 = Number(
    service.c.r.db
      .prepare("SELECT count(*) n FROM employee_profiles")
      .get()?.n,
  );

  // Adding 1 more hire from 50 -> 51 fails atomically.
  await assert.rejects(
    service.act(STUDIO, {
      kind: "structure",
      base: at50.seats,
      seats: [
        ...at50.seats,
        draftHire(
          { name: "SeatFiftyOne", specialty: "Accountant" },
          starter("Researcher", "Accountant"),
        ),
      ],
    }),
  );
  assert.equal(service.view(STUDIO).people.length, maxTeam);
  assert.equal(
    Number(
      service.c.r.db
        .prepare("SELECT count(*) n FROM employee_profiles")
        .get()?.n,
    ),
    profilesAt50,
  );
});
