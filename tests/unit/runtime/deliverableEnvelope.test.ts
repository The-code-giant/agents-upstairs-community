import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import {
  child,
  DELIVERABLE_MAX_CHARS,
  PUBLIC_RESEARCH_MAX_CHARS,
  PUBLIC_RESEARCH_STRUCTURED_MAX_CHARS,
  parse,
} from "../../../server/runtime/cli.ts";
import {
  runnerFailure,
  runnerFailureDetails,
} from "../../../server/runtime/runnerFailures.ts";
import { assigned } from "../../../server/extensions/employeeSkills.ts";
import { screenNote } from "../../../server/workspace/vault.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { DepartmentLeads } from "../../../server/team/departmentLeads.ts";
import { ceoSkills, departmentLeadSkills } from "../../../src/team/specialties.ts";

const jsonlResponse = (text: string) => ({
  out: [
    JSON.stringify({
      type: "item.completed",
      item: { type: "agent_message", text },
    }),
    JSON.stringify({
      type: "turn.completed",
      usage: { input_tokens: 100, output_tokens: 200 },
    }),
  ].join("\n"),
  err: "",
  code: 0,
});

test("cli parse accepts 11,500-char Markdown playbooks and flags 25,000-char outputs as output-too-long without leaking text", () => {
  assert.equal(DELIVERABLE_MAX_CHARS, 24000);
  const playbook = ("# Playbook\n\nDetailed launch guidance.\n").repeat(320);
  assert.ok(playbook.length >= 11500 && playbook.length <= DELIVERABLE_MAX_CHARS);
  const accepted = parse("codex", jsonlResponse(playbook));
  assert.equal(accepted.status, "ok");
  assert.equal(accepted.text, playbook.trim());

  const sentinel = "CONFIDENTIAL_BODY_FRAGMENT_DO_NOT_ECHO";
  const oversized = sentinel + "\n" + "x".repeat(25000);
  const rejected = parse("codex", jsonlResponse(oversized));
  assert.equal(rejected.status, "error");
  assert.equal(rejected.failure, "output-too-long");
  assert.ok(rejected.failureDetail);
  assert.match(rejected.failureDetail, /24000/);
  assert.equal(rejected.failureDetail.includes(sentinel), false);
});

test("cli child handles >128 KB JSONL stdout streams without failing", async () => {
  const code = `
    const chunk = "a".repeat(20000);
    for (let i = 0; i < 8; i++) {
      process.stdout.write(JSON.stringify({ type: "item.completed", item: { type: "reasoning", text: chunk } }) + "\\n");
    }
    process.stdout.write(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Completed large stream." } }) + "\\n");
    process.stdout.write(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } }) + "\\n");
  `;
  const raw = await child(
    process.execPath,
    ["-e", code],
    "",
    new AbortController().signal,
    10000,
    true,
  );
  assert.equal(raw.stop, undefined);
  assert.equal(raw.code, 0);
  assert.ok(raw.out.length > 160000);
  const parsed = parse("codex", raw);
  assert.equal(parsed.status, "ok");
  assert.equal(parsed.text, "Completed large stream.");
});

test("runnerFailures marks output-too-long and invalid-json as retryable and preserves them", async () => {
  assert.equal(runnerFailure("error", "output-too-long"), "output-too-long");
  assert.equal(runnerFailure("error", "invalid-json"), "invalid-json");
  assert.equal(runnerFailureDetails("output-too-long")?.retryable, true);
  assert.equal(runnerFailureDetails("invalid-json")?.retryable, true);

  const lab = new Lab(":memory:");
  try {
    const runner = new Runner(lab, async () => ({
      status: "error",
      tokens: 300,
      failure: "output-too-long",
      failureDetail: "Response was 25000 chars (limit 24000)",
    }));
    const job = await runner.run("studio", {
      employee: "studio-researcher",
      event: "long-deliverable",
      chain: ["codex"],
    });
    assert.equal(job.attempts[0]?.failure, "output-too-long");
    assert.equal(job.attempts[0]?.retryable, true);
    assert.equal(
      job.attempts[0]?.failureDetail,
      "Response was 25000 chars (limit 24000)",
    );
  } finally {
    lab.db.close();
  }
});

test("employeeSkills supplies full CEO bundle to Managers and automatic Department leadership skills only to leads/supervisors", () => {
  const lab = new Lab(":memory:");
  const runner = new Runner(lab);
  const conversations = new Conversations(runner);
  new DepartmentLeads(conversations);
  try {
    runner.team.apply("studio", {
      kind: "ownerHire",
      role: "Researcher",
      name: "Dana",
    });
    runner.team.apply("studio", {
      kind: "ownerHire",
      role: "Researcher",
      name: "Kai",
    });
    const employees = runner.team.get("studio").employees;
    const manager = employees.find((e) => e.role === "Manager")!;
    const lead = employees.find((e) => e.id === "studio-researcher")!;
    const report = employees.find((e) => e.name === "Dana")!;
    const deptLeadOnly = employees.find((e) => e.name === "Kai")!;

    const managerItems = assigned(runner, "studio", manager).items;
    assert.ok(managerItems.some((s) => s.startsWith("CEO operations:")));
    for (const skill of ceoSkills) {
      assert.ok(managerItems.includes(skill), `missing CEO skill: ${skill}`);
    }
    for (const skill of departmentLeadSkills) {
      assert.equal(managerItems.includes(skill), false);
    }

    // Individual contributors without direct reports or department lead assignment do not get lead skills.
    for (const ic of [lead, report, deptLeadOnly]) {
      const items = assigned(runner, "studio", ic).items;
      for (const skill of departmentLeadSkills) {
        assert.equal(items.includes(skill), false);
      }
    }

    // Supervising an active direct report grants Department leadership skills.
    runner.db
      .prepare("INSERT INTO reporting(office,id,department,lead) VALUES(?,?,?,?)")
      .run("studio", report.id, "Engineering", lead.id);
    const supervisorItems = assigned(runner, "studio", lead).items;
    for (const skill of departmentLeadSkills) {
      assert.ok(
        supervisorItems.includes(skill),
        `missing supervisor skill: ${skill}`,
      );
    }
    // The direct report still has no reports of their own.
    const reportItems = assigned(runner, "studio", report).items;
    for (const skill of departmentLeadSkills) {
      assert.equal(reportItems.includes(skill), false);
    }

    // Named department lead also receives Department leadership skills.
    runner.db
      .prepare(
        "INSERT INTO department_leads(office,department,person,revision) VALUES(?,?,?,1)",
      )
      .run("studio", "Growth", deptLeadOnly.id);
    const deptLeadItems = assigned(runner, "studio", deptLeadOnly).items;
    for (const skill of departmentLeadSkills) {
      assert.ok(
        deptLeadItems.includes(skill),
        `missing department lead skill: ${skill}`,
      );
    }
  } finally {
    lab.db.close();
  }
});

test("vault screenNote rejects real secrets while allowing ordinary English prose", () => {
  const allowed = [
    "token: estimate for monthly runs",
    "token: budget estimate",
    "secret: none",
    "password: local owner password",
    "### Token:\nMonthly allocation is reviewed weekly.",
  ];
  for (const prose of allowed) {
    assert.doesNotThrow(
      () => screenNote(prose),
      `should allow ordinary prose: ${prose}`,
    );
  }

  const rejected = [
    "password=bad",
    "The password: example",
    "password: bad",
    "api_key=supersecret12345",
    "token: ghp_1234567890abcdef",
    "Use sk-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "crm_" + "a".repeat(43),
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9",
    "-----BEGIN PRIVATE KEY-----",
    "https://alice:hunter2@db.internal/app",
  ];
  for (const secret of rejected) {
    assert.throws(
      () => screenNote(secret),
      /Remove credentials before importing/,
      `should reject credential: ${secret}`,
    );
  }
});

test("vault screenNote rejects multiline secrets and passphrase/prefix bypasses", () => {
  const allowedMultiline = [
    "token:\n\nNext paragraph describing usage.",
    "token:\n## Next Heading",
    "token:",
  ];
  for (const safe of allowedMultiline) {
    assert.doesNotThrow(
      () => screenNote(safe),
      `should allow safe heading/blank separation: ${safe}`,
    );
  }

  const bypassAttempts = [
    "api_key:\nSECRET_VALUE",
    "api_key:\nmy_super_secret_token",
    "api_key=\nSECRET_VALUE",
    "### api_key:\nSECRET_VALUE",
    "password: correct horse battery staple",
    "secret: open sesame",
    "password: none real_secret_99",
    "token: budget estimate xK9mP2qR7z",
    "password: reset flow Hunter2",
  ];
  for (const attempt of bypassAttempts) {
    assert.throws(
      () => screenNote(attempt),
      /Remove credentials before importing/,
      `should reject bypass attempt: ${attempt}`,
    );
  }
});

test("publicResearch allows up to 12,000 chars for structured outreach JSON while keeping 6,000-char cap for plain research", () => {
  assert.equal(PUBLIC_RESEARCH_MAX_CHARS, 6000);
  assert.equal(PUBLIC_RESEARCH_STRUCTURED_MAX_CHARS, 12000);

  const plainOversized = "Research summary. ".repeat(360);
  assert.ok(plainOversized.length > PUBLIC_RESEARCH_MAX_CHARS);
  const rejectedPlain = parse("codex", jsonlResponse(plainOversized), true);
  assert.equal(rejectedPlain.status, "error");
  assert.equal(rejectedPlain.failure, "output-too-long");
  assert.match(String(rejectedPlain.failureDetail), /6000/);

  const structuredReport =
    "# Prospect Report\n\n" +
    "Verified business finding. ".repeat(180) +
    '\n```json\n{"leads":[{"company":"Acme","domain":"acme.example"}],"outreachDrafts":[{"company":"Acme","domain":"acme.example","to":"info@acme.example","subject":"Hello","body":"' +
    "Tailored outreach message. ".repeat(80) +
    '"}]}\n```';
  assert.ok(
    structuredReport.length > PUBLIC_RESEARCH_MAX_CHARS &&
      structuredReport.length < PUBLIC_RESEARCH_STRUCTURED_MAX_CHARS,
  );
  const acceptedStructured = parse(
    "codex",
    jsonlResponse(structuredReport),
    true,
  );
  assert.equal(acceptedStructured.status, "ok");
});
