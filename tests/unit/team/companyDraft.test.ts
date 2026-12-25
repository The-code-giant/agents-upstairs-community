import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  COMPANY_DRAFT_FORMAT,
  COMPANY_DRAFT_LIMITS,
  canonicalCompanyDraft,
  companyDraftDigest,
  compareSamplePeriod,
  exportCompanyDraft,
  parseCompanyDraft,
  previewCompanyDraft,
  sampleDraft,
  type CompanyDraft,
} from "../../../server/team/companyDraft.ts";

function cloneDraft(): CompanyDraft {
  return structuredClone(sampleDraft);
}

test("parseCompanyDraft validates inline Juniper sample and preserves original shape", () => {
  const parsed = parseCompanyDraft(sampleDraft);
  assert.deepEqual(parsed, sampleDraft);
  assert.notEqual(parsed, sampleDraft);
  assert.notEqual(parsed.roles, sampleDraft.roles);
  assert.notEqual(parsed.steps, sampleDraft.steps);
  assert.equal(parsed.format, COMPANY_DRAFT_FORMAT);
  assert.equal(parsed.roles.length, 4);
  assert.equal(parsed.steps.length, 4);
  assert.deepEqual(parsed.grants, []);
  assert.deepEqual(parsed.connections, []);
  assert.equal(parsed.mode, "draft");

  // Mutating parsed output must not mutate sampleDraft.
  parsed.roles[0].skills.push("extra");
  assert.deepEqual(sampleDraft.roles[0].skills, ["coordination"]);

  // Optional sample and duties can be omitted while preserving original shape.
  const minimal = cloneDraft();
  delete minimal.sample;
  delete minimal.duties;
  const parsedMinimal = parseCompanyDraft(minimal);
  assert.equal("sample" in parsedMinimal, false);
  assert.equal("duties" in parsedMinimal, false);
  assert.deepEqual(parsedMinimal, minimal);
});

test("companyDraftDigest matches SHA-256 over canonical JSON regardless of key order", () => {
  const expected = createHash("sha256")
    .update(canonicalCompanyDraft(sampleDraft))
    .digest("hex");
  assert.equal(companyDraftDigest(sampleDraft), expected);

  const reordered = {
    mode: sampleDraft.mode,
    connections: [...sampleDraft.connections],
    grants: [...sampleDraft.grants],
    duties: sampleDraft.duties?.map((d) => ({
      enabled: d.enabled,
      trigger: d.trigger,
      owner: d.owner,
    })),
    steps: sampleDraft.steps.map((s) => ({
      after: [...s.after],
      owner: s.owner,
      id: s.id,
    })),
    sample: sampleDraft.sample
      ? {
          march: sampleDraft.sample.march,
          february: sampleDraft.sample.february,
          unit: sampleDraft.sample.unit,
          synthetic: sampleDraft.sample.synthetic,
          id: sampleDraft.sample.id,
        }
      : undefined,
    objective: sampleDraft.objective,
    roles: sampleDraft.roles.map((r) => ({
      skills: [...r.skills],
      reportsTo: r.reportsTo,
      department: r.department,
      name: r.name,
      id: r.id,
    })),
    departments: [...sampleDraft.departments],
    name: sampleDraft.name,
    version: sampleDraft.version,
    id: sampleDraft.id,
    format: sampleDraft.format,
  };
  assert.equal(companyDraftDigest(parseCompanyDraft(reordered)), expected);
});

test("parseCompanyDraft rejects closed-schema violations, unknown features, and bounds", () => {
  for (const invalid of [null, undefined, "draft", 42, [], new Date()]) {
    assert.throws(() => parseCompanyDraft(invalid));
  }

  assert.throws(
    () =>
      parseCompanyDraft({
        ...cloneDraft(),
        requiredFeatures: ["auto-activate"],
      }),
    /required features/i,
  );

  assert.throws(
    () => parseCompanyDraft({ ...cloneDraft(), extraField: true }),
    /unknown field/i,
  );

  const badRoleField = cloneDraft();
  (badRoleField.roles[0] as Record<string, unknown>).command = "echo ok";
  assert.throws(() => parseCompanyDraft(badRoleField), /unknown field/i);

  const badStepField = cloneDraft();
  (badStepField.steps[0] as Record<string, unknown>).script = "run";
  assert.throws(() => parseCompanyDraft(badStepField), /unknown field/i);

  const badSampleField = cloneDraft();
  (badSampleField.sample as Record<string, unknown>).source = "live";
  assert.throws(() => parseCompanyDraft(badSampleField), /unknown field/i);

  const badDutyField = cloneDraft();
  (badDutyField.duties![0] as Record<string, unknown>).cron = "0 9 * * *";
  assert.throws(() => parseCompanyDraft(badDutyField), /unknown field/i);

  // Wrong format, version, or mode.
  assert.throws(
    () =>
      parseCompanyDraft({
        ...cloneDraft(),
        format: "companyos.company-draft/2",
      }),
    /format/i,
  );
  assert.throws(
    () => parseCompanyDraft({ ...cloneDraft(), version: "01.0.0" }),
    /version/i,
  );
  assert.throws(
    () => parseCompanyDraft({ ...cloneDraft(), mode: "active" }),
    /mode/i,
  );

  // Getter properties, symbol keys, and JS reference cycles are rejected.
  const withGetter = cloneDraft();
  Object.defineProperty(withGetter, "name", {
    enumerable: true,
    get() {
      return "Juniper Studio";
    },
  });
  assert.throws(() => parseCompanyDraft(withGetter), /data property/i);

  const withSymbol: Record<PropertyKey, unknown> = { ...cloneDraft() };
  withSymbol[Symbol("hidden")] = "x";
  assert.throws(() => parseCompanyDraft(withSymbol), /symbol/i);

  const cyclicObj: Record<string, unknown> = { ...cloneDraft() };
  cyclicObj.self = cyclicObj;
  assert.throws(() => parseCompanyDraft(cyclicObj), /cyclic/i);

  // Bounded role count check.
  const tooManyRoles = cloneDraft();
  tooManyRoles.roles = Array.from(
    { length: COMPANY_DRAFT_LIMITS.maxRoles + 1 },
    (_, i) => ({
      id: `role-${i}`,
      name: `Member ${i}`,
      department: "Leadership",
      reportsTo: i === 0 ? null : "role-0",
      skills: [],
    }),
  );
  assert.throws(() => parseCompanyDraft(tooManyRoles), /between/i);
});

test("parseCompanyDraft enforces zero grants, zero connections, inactive duties, and synthetic samples", () => {
  assert.throws(
    () => parseCompanyDraft({ ...cloneDraft(), grants: ["sample.read"] }),
    /grants/i,
  );
  assert.throws(
    () => parseCompanyDraft({ ...cloneDraft(), connections: ["crm"] }),
    /connections/i,
  );

  const enabledDuty = cloneDraft();
  (enabledDuty.duties![0] as Record<string, unknown>).enabled = true;
  assert.throws(() => parseCompanyDraft(enabledDuty), /inactive/i);

  const liveSample = cloneDraft();
  (liveSample.sample as Record<string, unknown>).synthetic = false;
  assert.throws(() => parseCompanyDraft(liveSample), /synthetic/i);

  for (const badMetric of [-1, Number.NaN, Number.POSITIVE_INFINITY, -0]) {
    const badSample = cloneDraft();
    badSample.sample!.february = badMetric;
    assert.throws(() => parseCompanyDraft(badSample), /finite non-negative/i);
  }
});

test("parseCompanyDraft rejects duplicate IDs, invalid references, and reporting or step cycles", () => {
  const dupDept = cloneDraft();
  dupDept.departments.push("insights");
  assert.throws(() => parseCompanyDraft(dupDept), /Duplicate department/i);

  const badDeptRef = cloneDraft();
  badDeptRef.roles[1].department = "Finance";
  assert.throws(() => parseCompanyDraft(badDeptRef), /unknown department/i);

  const dupRole = cloneDraft();
  dupRole.roles[3].id = "analyst";
  assert.throws(() => parseCompanyDraft(dupRole), /Duplicate role id/i);

  const dupSkill = cloneDraft();
  dupSkill.roles[0].skills.push("coordination");
  assert.throws(() => parseCompanyDraft(dupSkill), /duplicate skill/i);

  const unknownManager = cloneDraft();
  unknownManager.roles[1].reportsTo = "ghost";
  assert.throws(() => parseCompanyDraft(unknownManager), /unknown role/i);

  const selfReport = cloneDraft();
  selfReport.roles[1].reportsTo = "analyst";
  assert.throws(() => parseCompanyDraft(selfReport), /report to itself/i);

  const twoRoleCycle = cloneDraft();
  twoRoleCycle.roles[0].reportsTo = "analyst";
  twoRoleCycle.roles[1].reportsTo = "ceo";
  assert.throws(() => parseCompanyDraft(twoRoleCycle), /Reporting cycle/i);

  const threeRoleCycle = cloneDraft();
  threeRoleCycle.roles[0].reportsTo = "researcher";
  assert.throws(() => parseCompanyDraft(threeRoleCycle), /Reporting cycle/i);

  const dupStep = cloneDraft();
  dupStep.steps[1].id = "design";
  assert.throws(() => parseCompanyDraft(dupStep), /Duplicate step id/i);

  const unknownStepOwner = cloneDraft();
  unknownStepOwner.steps[0].owner = "ghost";
  assert.throws(() => parseCompanyDraft(unknownStepOwner), /unknown owner/i);

  const selfStepDep = cloneDraft();
  selfStepDep.steps[0].after = ["design"];
  assert.throws(() => parseCompanyDraft(selfStepDep), /depend on itself/i);

  const unknownStepDep = cloneDraft();
  unknownStepDep.steps[0].after = ["missing"];
  assert.throws(() => parseCompanyDraft(unknownStepDep), /unknown step/i);

  const dupStepDep = cloneDraft();
  dupStepDep.steps[3].after = ["compare", "compare"];
  assert.throws(() => parseCompanyDraft(dupStepDep), /duplicate dependency/i);

  const stepCycle = cloneDraft();
  stepCycle.steps[1].after = ["review"];
  assert.throws(() => parseCompanyDraft(stepCycle), /Step dependency cycle/i);

  const unknownDutyOwner = cloneDraft();
  unknownDutyOwner.duties![0].owner = "ghost";
  assert.throws(() => parseCompanyDraft(unknownDutyOwner), /unknown owner/i);

  const dupDuty = cloneDraft();
  dupDuty.duties!.push({ ...dupDuty.duties![0] });
  assert.throws(() => parseCompanyDraft(dupDuty), /Duplicate duty/i);
});

test("parseCompanyDraft rejects ambiguous normalization, executables, paths, URLs, and secrets", () => {
  const ambiguousCases = [
    " Juniper Studio",
    "Juniper  Studio",
    "Juniper\nStudio",
    "Juniper\u202eStudio",
    "Cafe\u0301 Studio",
    "\uff2auniper Studio",
    "Juniper\u200bStudio",
    "Juniper\ud800Studio",
  ];
  for (const name of ambiguousCases) {
    assert.throws(
      () => parseCompanyDraft({ ...cloneDraft(), name }),
      /whitespace|normalization|control|invisible|surrogate/i,
    );
  }

  const executableCases = [
    "<script>alert(1)</script>",
    "Run ${process.env.KEY}",
    "Audit $(whoami)",
    "Check `id` now",
    "#!/bin/sh",
    "javascript:alert(1)",
    "Use eval(data)",
    "Run cat report | sh",
    "Template {{payload}}",
  ];
  for (const objective of executableCases) {
    assert.throws(
      () => parseCompanyDraft({ ...cloneDraft(), objective }),
      /executable/i,
    );
  }

  const pathCases = [
    "Read ../secrets.txt",
    "Read ~/private.json",
    "Run ./helper.sh",
    "Inspect /etc/passwd",
    "Check /" + "Users" + "/owner/notes.md",
    "Open C:\\Windows\\win.ini",
  ];
  for (const objective of pathCases) {
    assert.throws(
      () => parseCompanyDraft({ ...cloneDraft(), objective }),
      /path/i,
    );
  }

  const urlAndContactCases = [
    "Fetch https://example.invalid/report",
    "See www.example.org for data",
    "Contact owner@example.invalid",
    "Pull from metrics.io/export",
  ];
  for (const objective of urlAndContactCases) {
    assert.throws(
      () => parseCompanyDraft({ ...cloneDraft(), objective }),
      /URLs or contact/i,
    );
  }

  const secretCases = [
    "Use " + "sk-" + "a".repeat(30),
    "Use " + "ghp_" + "b".repeat(36),
    "Key " + "-----BEGIN " + "RSA PRIVATE KEY-----",
    "Auth Bearer " + "c".repeat(24),
    "api_key=supersecret12345",
  ];
  for (const objective of secretCases) {
    assert.throws(
      () => parseCompanyDraft({ ...cloneDraft(), objective }),
      /secret|credential/i,
    );
  }
});

test("previewCompanyDraft inspects seats, order, skills, zero baseline, and zero side effects", () => {
  const builtin = previewCompanyDraft(sampleDraft);
  assert.equal(builtin.source, "builtin");
  assert.equal(builtin.trust, "builtin-sample");
  assert.equal(builtin.mode, "draft");
  assert.equal(builtin.estimatedSeats, 4);
  assert.deepEqual(builtin.leaders, ["ceo"]);
  assert.deepEqual(builtin.stepOrder, ["design", "verify", "compare", "review"]);
  assert.deepEqual(builtin.departments, [
    { name: "Leadership", seats: 1, roleIds: ["ceo"] },
    { name: "Insights", seats: 2, roleIds: ["analyst", "researcher"] },
    { name: "Creative", seats: 1, roleIds: ["designer"] },
  ]);
  assert.equal(builtin.inactiveDuties, 1);
  assert.equal(builtin.grantsCount, 0);
  assert.equal(builtin.connectionsCount, 0);
  assert.equal(builtin.activeWorkers, 0);
  assert.deepEqual(builtin.missingSkills, [
    "coordination",
    "traffic-analysis",
    "design-review",
    "source-checks",
  ]);
  assert.equal(builtin.skills[0].status, "needs-setup");
  assert.equal(builtin.skills[0].label, "Needs setup");
  assert.ok(builtin.skills[0].manualAlternative);
  assert.deepEqual(builtin.sampleComparison, {
    comparable: true,
    unit: "visits",
    baseline: 1000,
    current: 1120,
    delta: 120,
    percentChange: 12,
    summary: "+12% (1120 vs 1000 visits)",
  });

  const partial = previewCompanyDraft(sampleDraft, {
    source: "import",
    availableSkills: ["coordination", "traffic-analysis"],
  });
  assert.equal(partial.source, "import");
  assert.equal(partial.trust, "unverified-draft");
  assert.deepEqual(partial.missingSkills, ["design-review", "source-checks"]);
  assert.equal(
    partial.skills.find((s) => s.id === "coordination")?.label,
    "Available",
  );
  assert.equal(
    partial.skills.find((s) => s.id === "design-review")?.label,
    "Needs setup",
  );

  // Zero baseline returns "No comparable baseline" (Phase 11.3).
  const zeroBase = cloneDraft();
  zeroBase.sample!.february = 0;
  const zeroComparison = compareSamplePeriod(zeroBase.sample!);
  assert.deepEqual(zeroComparison, {
    comparable: false,
    unit: "visits",
    baseline: 0,
    current: 1120,
    summary: "No comparable baseline",
  });
  const zeroPreview = previewCompanyDraft(zeroBase);
  assert.equal(zeroPreview.trust, "unverified-draft");
  assert.deepEqual(zeroPreview.sampleComparison, zeroComparison);
});

test("exportCompanyDraft rebuilds strictly from allowlist and strips private fields", () => {
  const dirty = {
    ...cloneDraft(),
    ownerId: "owner-123",
    notes: "Private founder notes",
    contact: "founder@example.invalid",
    localModelPath: "/opt/models/private.gguf",
    approvalRecords: [{ id: "apr-1" }],
    historicalOutcomes: [{ summary: "March audit" }],
    credentials: { apiKey: "redacted" },
    grants: ["crm.summary"],
    connections: ["crm"],
    mode: "active",
    roles: sampleDraft.roles.map((r) => ({
      ...r,
      personalNotes: "Keep private",
    })),
  };

  const exported = exportCompanyDraft(dirty);
  assert.deepEqual(exported, sampleDraft);
  assert.equal("ownerId" in exported, false);
  assert.equal("notes" in exported, false);
  assert.equal("credentials" in exported, false);
  assert.equal("personalNotes" in exported.roles[0], false);

  // Still rejects unsafe content inside allowlisted fields or enabled duties.
  const dirtyEnabledDuty = cloneDraft();
  (dirtyEnabledDuty.duties![0] as Record<string, unknown>).enabled = true;
  assert.throws(() => exportCompanyDraft(dirtyEnabledDuty), /inactive/i);
});
