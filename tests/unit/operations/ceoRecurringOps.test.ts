import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import type { Invoke } from "../../../server/runtime/cli.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { createCompany } from "../../../server/team/companies.ts";
import type { Office } from "../../../src/contracts.ts";

function disableLimits(runner: Runner, office: Office) {
  const cap = runner.capacity(office);
  if (cap.enforced) runner.setEnforcement(office, false, cap.version, true);
}

test("CEO registers a recurring operation on finish and running it stages grounded CRM leads and outreach drafts without sending", async (t) => {
  const lab = new Lab(":memory:", false);
  t.after(() => lab.db.close());

  const prompts: string[] = [];
  let leoDraftCount = 0;

  const invoke: Invoke = async (_engine, prompt) => {
    prompts.push(prompt);
    const newlineIdx = prompt.indexOf("\n");
    const instructions = newlineIdx > 0 ? prompt.slice(0, newlineIdx) : prompt;
    const payload =
      newlineIdx > 0
        ? (JSON.parse(prompt.slice(newlineIdx + 1)) as {
            data?: { goal?: string; activeRecurringOperations?: string };
          })
        : {};
    const goal = payload.data?.goal ?? "";

    // 1. Initial CEO Planning
    if (
      instructions.includes("Use assign to select one exact employee name") &&
      !instructions.includes("Check current.output") &&
      !instructions.includes("Do the current task")
    ) {
      assert.match(
        instructions,
        /register the real recurring operation by including "operations"/,
        "CEO Planning prompt should include recurring operations guidance",
      );
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "assign",
          employee: "Leo Martinez",
          task: "Design the 30-minute agency prospect research and intro outreach workflow",
          criteria:
            "Provide concrete qualification criteria and outreach draft standards with explicit gaps.",
          reason: "Leo Martinez owns Growth and lead research.",
        }),
      };
    }

    // 2. CEO Review (both initial setup project and recurring operation run)
    if (instructions.includes("Check current.output")) {
      if (goal.includes("Recurring Operation: 30-min Lead Research & Outreach")) {
        assert.match(
          payload.data?.activeRecurringOperations ?? "",
          /Active recurring operations:/,
          "CEO review context should include Active recurring operations",
        );
        return {
          status: "ok",
          tokens: 4,
          text: JSON.stringify({
            action: "finish",
            reason:
              "Verified 2 qualified agency prospects and 2 outreach drafts ready for owner approval.",
          }),
        };
      }

      assert.match(
        instructions,
        /register the real recurring operation by including "operations"/,
        "CEO Review prompt should include recurring operations guidance",
      );
      return {
        status: "ok",
        tokens: 4,
        text: JSON.stringify({
          action: "finish",
          reason:
            "Approved the growth cadence and registered the 30-minute recurring lead research and outreach operation for Leo Martinez.",
          operations: [
            {
              title: "30-min Lead Research & Outreach",
              assignee: "Leo Martinez",
              intervalMinutes: 30,
              kind: "lead_outreach",
              maxOutreach: 2,
              prompt:
                "Research 2 agency prospects, validate domains, and draft 2 intro emails.",
            },
          ],
        }),
      };
    }

    // 3. Specialist Drafts (Leo Martinez)
    leoDraftCount += 1;
    if (goal.includes("Recurring Operation: 30-min Lead Research & Outreach")) {
      return {
        status: "ok",
        tokens: 8,
        text: [
          "## Qualified Agency Prospects — Cycle 1",
          "",
          "1. **Harborline Creative** (`harborlinecreative.example`) — Boutique web design studio actively hiring contractors for Webflow and portal builds. Public partnerships inbox needs verification before sending.",
          "2. **Cinderpeak Digital** (`cinderpeakdigital.example`) — Regional B2B branding and SEO agency expanding into interactive client dashboards. Contact email inferred from public team pattern and marked unverified.",
          "",
          "Open gap: Neither contact email has been externally verified; both messages remain staged drafts only.",
          "",
          "```json",
          JSON.stringify(
            {
              leads: [
                {
                  company: "Harborline Creative",
                  domain: "harborlinecreative.example",
                  stage: "Qualified",
                  serviceFit: "Web & Portal Delivery",
                  next: "Owner review of staged intro draft",
                },
                {
                  company: "Cinderpeak Digital",
                  domain: "cinderpeakdigital.example",
                  stage: "Qualified",
                  serviceFit: "Client Dashboards & SEO",
                  next: "Owner review of staged intro draft",
                },
              ],
              outreachDrafts: [
                {
                  company: "Harborline Creative",
                  domain: "harborlinecreative.example",
                  to: "partnerships@harborlinecreative.example",
                  subject: "Overflow engineering support for Harborline Creative",
                  body: "Hi Harborline team, we noticed your agency is scaling client portal builds and would love to share how we support boutique studios. Reply opt-out if not relevant.",
                  rationale:
                    "Strong service fit for overflow portal builds; inbox is unverified.",
                },
                {
                  company: "Cinderpeak Digital",
                  domain: "cinderpeakdigital.example",
                  to: "hello@cinderpeakdigital.example",
                  subject: "Partnering on interactive client dashboards",
                  body: "Hi Cinderpeak team, we build custom client dashboards for B2B SEO agencies and would be happy to share a brief portfolio. Let us know if you prefer not to hear from us.",
                  rationale:
                    "Expanding into interactive dashboards; contact address is inferred.",
                },
              ],
            },
            null,
            2,
          ),
          "```",
        ].join("\n"),
      };
    }

    return {
      status: "ok",
      tokens: 6,
      text: [
        "## 30-Minute Lead Research & Outreach Playbook",
        "- Identify 2 net-new agency prospects per cycle, validate domain fit, and prepare 2 personalized intro drafts.",
        "- Never send external email automatically; stage every draft for owner approval.",
        "- Gap: live domain verification depends on approved public research access.",
      ].join("\n"),
    };
  };

  const runner = new Runner(lab, invoke, 20, 480000);
  const o: Office = createCompany(
    runner,
    {
      name: "Astrid Growth Lab",
      type: "Independent workspace",
      job: "Run ongoing agency lead research and outreach drafting",
      employee: "Astrid",
      role: "Manager",
      signal: "reviewed evidence",
      contact: "confirmed identity",
    },
    {
      manager: "Astrid",
      staff: [{ name: "Leo Martinez", specialty: "Growth" }],
      limit: 4,
      remember: false,
      hiring: false,
    },
  );
  disableLimits(runner, o);

  const desk = new OfficeService(new Conversations(runner));
  desk.retryBackoffMs = 0;

  // Step 2: Run a CEO project where Astrid registers the recurring operation on finish
  const setupProjectId = randomUUID();
  desk.start(o, {
    id: setupProjectId,
    goal: "Set up an ongoing 30-minute agency lead research and outreach drafting cadence for Leo Martinez (2 contacts per cycle)",
    success:
      "Deliver the workflow playbook and register the recurring 30-minute operation.",
    employee: "",
    due: "",
    limit: 10,
    recall: false,
  });
  await desk.resume(o);

  const setupProject = desk.list(o).find((p) => p.id === setupProjectId);
  assert.ok(setupProject, "Initial CEO setup project should exist");
  assert.equal(setupProject.state, "Ready", setupProject.reason);

  // Step 3: Assert the operation is persisted in desk.view(o).recurringOperations
  const viewAfterSetup = desk.view(o);
  assert.equal(
    viewAfterSetup.recurringOperations.length,
    1,
    "Expected 1 CEO-registered recurring operation",
  );
  const op = viewAfterSetup.recurringOperations[0];
  assert.equal(op.title, "30-min Lead Research & Outreach");
  assert.equal(op.intervalMinutes, 30);
  assert.equal(op.maxOutreach, 2);
  assert.equal(op.kind, "lead_outreach");
  assert.equal(op.assigneeName, "Leo Martinez");
  assert.equal(op.createdByName, "Astrid");
  assert.equal(op.status, "active");
  assert.equal(op.runCount, 0);

  // Step 4: Trigger runNow via OfficeService.act, wait for completion, and verify CRM + staged drafts
  await desk.act(o, {
    kind: "recurringOperation",
    op: "runNow",
    id: op.id,
  });
  await desk.resume(o);

  const viewAfterRun = desk.view(o);
  assert.equal(viewAfterRun.recurringOperations.length, 1);
  const completedOp = viewAfterRun.recurringOperations[0];
  assert.equal(completedOp.runCount, 1);
  assert.equal(completedOp.lastStatus, "ok");
  assert.equal(leoDraftCount, 2);

  // Local CRM contains the 2 staged leads
  const crm = runner.companyTools.view(o, false);
  assert.equal(crm.mode, "local");
  const crmDomains = crm.leads.map((lead) => lead.domain).sort();
  assert.deepEqual(crmDomains, [
    "cinderpeakdigital.example",
    "harborlinecreative.example",
  ]);

  // Recurring operation holds the 2 staged outreach email drafts (never sent silently)
  assert.equal(completedOp.drafts.length, 2);
  for (const draft of completedOp.drafts) {
    assert.equal(draft.status, "draft");
    assert.ok(draft.subject.length > 0);
    assert.ok(draft.body.length > 0);
  }
  const draftDomains = completedOp.drafts.map((d) => d.domain).sort();
  assert.deepEqual(draftDomains, [
    "cinderpeakdigital.example",
    "harborlinecreative.example",
  ]);
  assert.equal(crm.outbox?.length ?? 0, 0, "No external outbox email may be sent silently");
});
