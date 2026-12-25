import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { Projects, type Project } from "../../../server/projects/projects.ts";
import { Notebook } from "../../../server/knowledge/notebook.ts";
import { Vault } from "../../../server/workspace/vault.ts";
import { chart, organize } from "../../../server/team/organization.ts";
import {
  backfillOfficeLearning,
  recordProjectLearning,
} from "../../../server/knowledge/autoMemory.ts";

const o = "studio";

function setup() {
  const lab = new Lab(":memory:");
  const c = new Conversations(new Runner(lab));
  const projects = new Projects(c);
  const notebook = new Notebook(c);
  const vault = new Vault(lab);
  return { lab, c, projects, notebook, vault };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  const id = overrides.id ?? randomUUID();
  const ticketId = randomUUID();
  return {
    id,
    goal: "Establish checkout reliability standards",
    manager: "studio-manager",
    due: "",
    limit: 6,
    used: 2,
    revision: 2,
    state: "Ready",
    actor: "studio-manager",
    step: randomUUID(),
    recall: false,
    ongoing: {
      managerRuns: true,
      goalId: randomUUID(),
      slot: 1,
    },
    tickets: [
      {
        id: ticketId,
        employee: "studio-researcher",
        task: "Document payment idempotency and retry rules",
        criteria: "Clear engineering standards with concrete takeaways.",
        accepted: true,
        output: [
          "Status: Complete",
          "## Idempotency Rules",
          "- Require a UUID idempotency key on every charge endpoint.",
          "- Cache terminal payment responses for 24 hours.",
          "- Emit p95 latency metrics for checkout retries.",
        ].join("\n"),
      },
    ],
    log: [
      {
        at: Date.now(),
        person: "studio-manager",
        kind: "review",
        text: "Approved engineering standards for checkout reliability.",
        ticket: ticketId,
      },
    ],
    ...overrides,
  };
}

function insertProject(c: Conversations, p: Project) {
  c.r.db
    .prepare("INSERT INTO projects(office,id,revision,body) VALUES(?,?,?,?)")
    .run(o, p.id, p.revision, JSON.stringify(p));
}

test("managed non-private project saves department-scoped Notebook note and Vault entry when employee has a department", () => {
  const { lab, c, notebook, vault } = setup();
  const [seat] = chart(c, o);
  organize(c, o, [{ ...seat, department: "Engineering" }], true);

  const p = makeProject();
  insertProject(c, p);
  const ticket = p.tickets[0];

  const res = recordProjectLearning(c, o, p, ticket, {
    reason: "Approved engineering standards for checkout reliability.",
    authorName: "Maya",
    artifactPaths: ["docs/checkout-standards.md", "server/payments.ts"],
  });

  assert.ok(res.notebookId, "expected notebookId to be returned");
  assert.ok(res.vaultSource, "expected vaultSource to be returned");

  const notes = notebook.all(o);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].id, res.notebookId);
  assert.equal(notes[0].scope, "department");
  assert.equal(notes[0].target, "Engineering");
  assert.equal(notes[0].source, "Learned · Maya");
  assert.ok(notes[0].note.includes(`[ref:${p.id.slice(0, 8)}]`));
  assert.ok(notes[0].note.includes("UUID idempotency key"));
  assert.ok(notes[0].note.includes("docs/checkout-standards.md"));
  assert.ok(notes[0].note.length <= 760);

  const entries = vault.read(o);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].source, res.vaultSource);
  assert.match(entries[0].source, /^Engineering:/);
  assert.ok(entries[0].text.includes("Approved engineering standards"));
  assert.ok(entries[0].text.includes("Require a UUID idempotency key"));
  assert.ok(entries[0].text.includes("Files: docs/checkout-standards.md, server/payments.ts"));
  assert.ok(entries[0].text.includes(`Author: Maya · Ref: [ref:${p.id.slice(0, 8)}]`));
  assert.ok(entries[0].text.length <= 1200);

  lab.db.close();
});

test("falls back to project-scoped Notebook note when employee has no department, and resolves lead-suffixed input.department", () => {
  const { lab, c, notebook, vault } = setup();

  // No department configured in reporting -> project scope
  const projectScoped = makeProject();
  insertProject(c, projectScoped);
  const firstRes = recordProjectLearning(c, o, projectScoped, projectScoped.tickets[0], {
    reason: "Completed initial pricing audit.",
    authorName: "Alex",
    memory: {
      title: "Pricing Tier Findings",
      note: "Annual plans convert better when anchored next to monthly billing.",
    },
  });

  assert.ok(firstRes.notebookId);
  assert.equal(firstRes.vaultSource, "Pricing Tier Findings");
  const projectNote = notebook.all(o).find((n) => n.id === firstRes.notebookId);
  assert.ok(projectNote);
  assert.equal(projectNote.scope, "project");
  assert.equal(projectNote.target, projectScoped.id);
  assert.ok(projectNote.note.includes("[Pricing Tier Findings]"));
  assert.ok(projectNote.note.includes("Annual plans convert better"));

  // Configure a department on another seat, then pass "Growth · Maya" fallback for an employee without reporting row
  const [seat] = chart(c, o);
  organize(c, o, [{ ...seat, department: "Growth" }], true);
  const fallbackProject = makeProject({
    tickets: [
      {
        id: randomUUID(),
        employee: "studio-manager",
        task: "Summarize landing page conversion lift",
        criteria: "Clear summary",
        accepted: true,
        output: "- Hero CTA above the fold lifted signups by 18%.",
      },
    ],
  });
  insertProject(c, fallbackProject);
  const secondRes = recordProjectLearning(
    c,
    o,
    fallbackProject,
    fallbackProject.tickets[0],
    {
      reason: "Confirmed conversion findings.",
      department: "Growth · Maya",
      authorName: "Jordan",
    },
  );

  assert.ok(secondRes.notebookId);
  const deptNote = notebook.all(o).find((n) => n.id === secondRes.notebookId);
  assert.ok(deptNote);
  assert.equal(deptNote.scope, "department");
  assert.equal(deptNote.target, "Growth");
  assert.equal(vault.read(o).length, 2);

  lab.db.close();
});

test("calling recordProjectLearning twice for the same project deduplicates cleanly and disambiguates cross-project title collisions", () => {
  const { lab, c, notebook, vault } = setup();
  const [seat] = chart(c, o);
  organize(c, o, [{ ...seat, department: "Engineering" }], true);

  const p1 = makeProject();
  insertProject(c, p1);
  const args = {
    reason: "Approved engineering standards for checkout reliability.",
    authorName: "Maya",
    memory: {
      title: "Checkout Reliability Playbook",
      note: "All payment mutations must pass a client-generated idempotency key.",
    },
  };

  const first = recordProjectLearning(c, o, p1, p1.tickets[0], args);
  assert.ok(first.notebookId);
  assert.equal(first.vaultSource, "Checkout Reliability Playbook");

  // Second identical call produces zero duplicates
  const second = recordProjectLearning(c, o, p1, p1.tickets[0], args);
  assert.deepEqual(second, {});
  assert.equal(notebook.all(o).length, 1);
  assert.equal(vault.read(o).length, 1);

  // Updated call for the same project revises the existing Vault entry in place without duplicating Notebook
  const revised = recordProjectLearning(c, o, p1, p1.tickets[0], {
    ...args,
    memory: {
      title: "Checkout Reliability Playbook",
      note: "All payment mutations must pass a UUIDv4 idempotency key with 24h TTL.",
    },
  });
  assert.equal(revised.notebookId, undefined);
  assert.equal(revised.vaultSource, "Checkout Reliability Playbook");
  assert.equal(notebook.all(o).length, 1);
  assert.equal(vault.read(o).length, 1);
  assert.ok(vault.read(o)[0].text.includes("UUIDv4 idempotency key with 24h TTL"));

  // Different project using the same title (case-insensitive) gets disambiguated Vault source
  const p2 = makeProject();
  insertProject(c, p2);
  const collided = recordProjectLearning(c, o, p2, p2.tickets[0], {
    reason: "Follow-up reliability audit.",
    authorName: "Maya",
    memory: {
      title: "checkout reliability playbook",
      note: "Add circuit breakers around third-party settlement gateways.",
    },
  });
  assert.ok(collided.notebookId);
  assert.equal(
    collided.vaultSource,
    `checkout reliability playbook (${p2.id.slice(0, 6)})`,
  );
  assert.equal(notebook.all(o).length, 2);
  assert.equal(vault.read(o).length, 2);

  lab.db.close();
});

test("private projects (document, attachment, publicResearch) and non-managed projects save nothing", () => {
  const { lab, c, notebook, vault } = setup();
  const [seat] = chart(c, o);
  organize(c, o, [{ ...seat, department: "Engineering" }], true);

  const sha = "a".repeat(64);
  const ineligible: Project[] = [
    makeProject({
      document: {
        name: "private-report.md",
        employee: "studio-researcher",
        first: 1,
        last: 10,
        fileHash: sha,
        excerptHash: sha,
        nonce: randomUUID(),
        at: Date.now(),
        state: "Released",
      },
    }),
    makeProject({
      attachment: "Sensitive uploaded customer notes.",
    }),
    makeProject({
      publicResearch: true,
    }),
    makeProject({
      ongoing: undefined,
    }),
    makeProject({
      ongoing: {
        goalId: randomUUID(),
        slot: 1,
      },
    }),
  ];

  for (const p of ineligible) {
    insertProject(c, p);
    const res = recordProjectLearning(c, o, p, p.tickets[0], {
      reason: "Approved deliverable.",
      authorName: "Maya",
      memory: {
        title: "Should Not Save",
        note: "This memory entry must never be persisted for ineligible projects.",
      },
    });
    assert.deepEqual(res, {});
  }

  assert.equal(notebook.all(o).length, 0);
  assert.equal(vault.read(o).length, 0);

  lab.db.close();
});

test("credential-like strings (sk-..., password=..., private key) are blocked by screenNote without throwing or saving", () => {
  const { lab, c, notebook, vault } = setup();
  const [seat] = chart(c, o);
  organize(c, o, [{ ...seat, department: "Engineering" }], true);

  const secretCases = [
    "Use API key sk-live1234567890abcdef for billing calls.",
    "Configure staging database with password=supersecretvalue123.",
    "Store the PEM private key inside the deployment config.",
  ];

  for (const secretText of secretCases) {
    const p = makeProject({
      tickets: [
        {
          id: randomUUID(),
          employee: "studio-researcher",
          task: "Document deployment configuration",
          criteria: "Complete config checklist",
          accepted: true,
          output: `- ${secretText}`,
        },
      ],
    });
    insertProject(c, p);

    assert.doesNotThrow(() => {
      const res = recordProjectLearning(c, o, p, p.tickets[0], {
        reason: "Reviewed deployment notes.",
        authorName: "Maya",
      });
      assert.deepEqual(res, {});
    });

    // Also verify when passed explicitly via memory.note
    const p2 = makeProject();
    insertProject(c, p2);
    assert.doesNotThrow(() => {
      const res = recordProjectLearning(c, o, p2, p2.tickets[0], {
        reason: "Clean reason.",
        authorName: "Maya",
        memory: {
          title: "Deployment Notes",
          note: secretText,
        },
      });
      assert.deepEqual(res, {});
    });
  }

  assert.equal(notebook.all(o).length, 0);
  assert.equal(vault.read(o).length, 0);

  lab.db.close();
});

test("fenced code blocks are stripped and boilerplate/control characters are cleaned from saved takeaways", () => {
  const { lab, c, notebook, vault } = setup();
  const [seat] = chart(c, o);
  organize(c, o, [{ ...seat, department: "Engineering" }], true);

  const p = makeProject({
    tickets: [
      {
        id: randomUUID(),
        employee: "studio-researcher",
        task: "Audit\u0007 webhook\n verification",
        criteria: "Provide security takeaways.",
        accepted: true,
        output: [
          "Status: Ready",
          "## Summary",
          "## Webhook Verification",
          "- Verify HMAC-SHA256 signatures using constant-time comparison.",
          "```ts",
          "export function secretFenceHelper() {",
          '  return "FENCED_CODE_BLOCK_MUST_NOT_APPEAR";',
          "}",
          "```",
          "- Reject webhook payloads older than five minutes.",
          "~~~bash",
          "echo TILDE_FENCE_MUST_NOT_APPEAR",
          "~~~",
        ].join("\n"),
      },
    ],
  });
  insertProject(c, p);

  const res = recordProjectLearning(c, o, p, p.tickets[0], {
    reason: "Confirmed\u0000 webhook security checks.",
    authorName: "Maya\u0007",
  });

  assert.ok(res.notebookId);
  assert.ok(res.vaultSource);

  const note = notebook.all(o)[0];
  const entry = vault.read(o)[0];

  assert.doesNotMatch(note.note, /FENCED_CODE_BLOCK_MUST_NOT_APPEAR/);
  assert.doesNotMatch(note.note, /TILDE_FENCE_MUST_NOT_APPEAR/);
  assert.doesNotMatch(note.note, /```|~~~/);
  assert.doesNotMatch(note.note, /Status:\s*Ready/i);
  assert.doesNotMatch(note.note, /[\x00-\x1f]/);
  assert.ok(note.note.includes("HMAC-SHA256 signatures"));
  assert.ok(note.note.includes("Reject webhook payloads older than five minutes"));

  assert.doesNotMatch(entry.source, /[\x00-\x1f]/);
  assert.doesNotMatch(entry.text, /FENCED_CODE_BLOCK_MUST_NOT_APPEAR/);
  assert.doesNotMatch(entry.text, /TILDE_FENCE_MUST_NOT_APPEAR/);
  assert.doesNotMatch(entry.text, /```|~~~/);
  assert.doesNotMatch(entry.text, /Status:\s*Ready/i);
  assert.ok(entry.text.includes("HMAC-SHA256 signatures"));
  assert.ok(entry.text.includes("Reject webhook payloads older than five minutes"));

  lab.db.close();
});

test("backfillOfficeLearning populates Notebook and Vault from Ready managed projects and is idempotent", () => {
  const { lab, c, notebook, vault } = setup();
  const [seat] = chart(c, o);
  organize(c, o, [{ ...seat, department: "Product" }], true);

  const readyManaged1 = makeProject({
    goal: "Standardize onboarding checklists",
    tickets: [
      {
        id: randomUUID(),
        employee: "studio-researcher",
        task: "Draft first-week onboarding checklist",
        criteria: "Actionable checklist",
        accepted: true,
        output: "- Send environment setup guide 48 hours before day one.",
      },
      {
        id: randomUUID(),
        employee: "studio-researcher",
        task: "Refine onboarding checklist with milestone checks",
        criteria: "Include 7-day and 30-day checks",
        accepted: true,
        output: [
          "## Onboarding Milestones",
          "- Pair every new hire with a buddy during week one.",
          "- Run a 30-day feedback retro with the department lead.",
        ].join("\n"),
      },
    ],
    log: [
      {
        at: Date.now() - 5000,
        person: "studio-manager",
        kind: "review",
        returned: true,
        text: "Add 30-day check before approval.",
      },
      {
        at: Date.now(),
        person: "studio-manager",
        kind: "review",
        text: "Final onboarding milestones approved.",
      },
    ],
  });

  const readyManaged2 = makeProject({
    goal: "Publish quarterly SLA definitions",
    tickets: [
      {
        id: randomUUID(),
        employee: "studio-researcher",
        task: "Define support response SLA tiers",
        criteria: "Clear severity tiers",
        accepted: true,
        output: "- Respond to severity-1 incidents within 15 minutes.",
      },
    ],
    log: [
      {
        at: Date.now(),
        person: "studio-manager",
        kind: "review",
        text: "SLA tiers approved for internal operations.",
      },
    ],
  });

  // Ineligible projects that backfill must ignore:
  const readyNonManaged = makeProject({
    goal: "Ad-hoc non-managed memo",
    ongoing: undefined,
  });
  const readyPrivate = makeProject({
    goal: "Private attachment review",
    attachment: "Confidential customer contract excerpt.",
  });
  const inProgressManaged = makeProject({
    goal: "Still in progress managed project",
    state: "Assigned",
  });

  for (const p of [
    readyManaged1,
    readyManaged2,
    readyNonManaged,
    readyPrivate,
    inProgressManaged,
  ]) {
    insertProject(c, p);
  }

  const firstRun = backfillOfficeLearning(c, o);
  assert.deepEqual(firstRun, { savedNotebook: 2, savedVault: 2 });
  assert.equal(notebook.all(o).length, 2);
  assert.equal(vault.read(o).length, 2);

  // Verify the last accepted ticket & non-returned review reason were used for readyManaged1
  const vaultEntry1 = vault
    .read(o)
    .find((e) => e.text.includes(`[ref:${readyManaged1.id.slice(0, 8)}]`));
  assert.ok(vaultEntry1);
  assert.ok(vaultEntry1.text.includes("Final onboarding milestones approved."));
  assert.ok(vaultEntry1.text.includes("Pair every new hire with a buddy"));
  assert.doesNotMatch(vaultEntry1.text, /Add 30-day check before approval/);

  // Second run must be completely idempotent
  const secondRun = backfillOfficeLearning(c, o);
  assert.deepEqual(secondRun, { savedNotebook: 0, savedVault: 0 });
  assert.equal(notebook.all(o).length, 2);
  assert.equal(vault.read(o).length, 2);

  lab.db.close();
});
