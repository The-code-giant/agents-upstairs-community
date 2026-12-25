import assert from "node:assert/strict";
import test from "node:test";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { Setup } from "../../../server/workspace/setup.ts";
import { parse, PUBLIC_RESEARCH_MAX_CHARS, type Invoke } from "../../../server/runtime/cli.ts";
import type { Office } from "../../../src/contracts.ts";

test("lead_outreach recurring operations enable live webSearch only on specialist Assigned step", async (t) => {
  const lab = new Lab(":memory:", false);
  t.after(() => lab.db.close());

  const calls: { stage: string; publicResearch: boolean; prompt: string }[] = [];
  const invoke: Invoke = async (_engine, prompt, _signal, _settings, _auth, publicResearch = false) => {
    const isDraft = prompt.includes("Do the current task.");
    calls.push({
      stage: isDraft ? "draft" : "review",
      publicResearch: Boolean(publicResearch),
      prompt,
    });
    if (isDraft) {
      return {
        status: "ok",
        tokens: 120,
        webSearchCount: 2,
        text:
          "## Verified Prospects\n\nChecked https://northstarclinic.example and https://summitbuild.example.\n\n```json\n" +
          JSON.stringify({
            leads: [
              {
                company: "Northstar Clinic",
                domain: "northstarclinic.example",
                stage: "Qualified",
                serviceFit: "Website & AEO refresh",
                next: "Send intro after owner review",
              },
            ],
            outreachDrafts: [
              {
                company: "Northstar Clinic",
                domain: "northstarclinic.example",
                to: "hello@northstarclinic.example",
                subject: "Improving Northstar Clinic AI search visibility",
                body: "Hi Northstar Clinic team, we checked your website and prepared two concrete speed and AEO recommendations.",
                rationale: "Verified public site needs modern AEO",
              },
            ],
          }) +
          "\n```",
      };
    }
    return {
      status: "ok",
      tokens: 60,
      text: JSON.stringify({
        action: "finish",
        reason: "Verified prospect and outreach draft grounded in cited URLs.",
      }),
    };
  };

  const runner = new Runner(lab, invoke);
  const setup = new Setup(runner);
  await setup.act("owner", { name: "Owner", password: "testing-only-password" });
  const team = await setup.act("team", {
    company: "The Code Giant",
    manager: "Astrid",
    goal: "Acquire agency clients through recurring verified research",
    staff: [{ name: "Leo Martinez", specialty: "Lead research" }],
    limit: 3,
    disableLimits: true,
    remember: false,
    hiring: false,
  });
  assert("id" in team && team.id);
  const office = team.id as Office;
  const desk = new OfficeService(new Conversations(runner));

  const op = desk.recurringOperations.create(
    office,
    {
      title: "30-min Lead Research & Outreach",
      assignee: "Leo Martinez",
      intervalMinutes: 30,
      kind: "lead_outreach",
      maxOutreach: 2,
      prompt: "Research real prospective clients, verify public sites, stage leads in Local CRM, and draft 2 intro emails.",
    },
    "owner",
  );

  const launch = desk.recurringOperations.runNow(office, op.id);
  assert.equal(launch.launched, true);
  assert(launch.projectId);

  for (let i = 0; i < 10; i++) {
    await desk.resume(office);
    const current = desk.recurringOperations.view(office)[0];
    if (current.lastStatus === "ok") break;
  }

  const draftCall = calls.find((c) => c.stage === "draft");
  const reviewCall = calls.find((c) => c.stage === "review");
  assert(draftCall, "Expected specialist draft call");
  assert(reviewCall, "Expected review call");
  assert.equal(draftCall.publicResearch, true, "Specialist lead_outreach draft must enable live web search");
  assert.match(draftCall.prompt, /Live public web search is enabled/);
  assert.match(draftCall.prompt, /AUTOMATICALLY stage every lead/);
  assert.equal(reviewCall.publicResearch, false, "Review JSON decision must NOT enable web search");
  assert.match(reviewCall.prompt, /NEVER return a draft demanding prior CRM staging receipts/);
  assert.match(reviewCall.prompt, /NEVER return a draft because buying intent/);

  const finalOp = desk.recurringOperations.view(office)[0];
  assert.equal(finalOp.lastStatus, "ok");
  assert.equal(finalOp.drafts.length, 1);
  assert.equal(finalOp.recentRuns[0]?.leadsStaged, 1);
  assert.equal(finalOp.recentRuns[0]?.draftsStaged, 1);
  assert.equal(runner.companyTools.view(office, false).leads.length, 1);

  // General recurring operations do NOT enable web search
  const genOp = desk.recurringOperations.create(
    office,
    {
      title: "Internal Digest",
      assignee: "Leo Martinez",
      intervalMinutes: 60,
      kind: "general",
      maxOutreach: 0,
      prompt: "Summarize internal notes without web search.",
    },
    "owner",
  );
  calls.length = 0;
  desk.recurringOperations.runNow(office, genOp.id);
  for (let i = 0; i < 6; i++) {
    await desk.resume(office);
    if (calls.some((c) => c.stage === "draft")) break;
  }
  const generalDraft = calls.find((c) => c.stage === "draft");
  assert(generalDraft);
  assert.equal(generalDraft.publicResearch, false, "General recurring op must keep webSearch disabled");
});

test("PUBLIC_RESEARCH_MAX_CHARS preserves 6,000-char web-search cap and counts webSearchCount", () => {
  assert.equal(PUBLIC_RESEARCH_MAX_CHARS, 6000);
  const body = "a".repeat(5200);
  const raw = {
    code: 0,
    err: "",
    out: [
      JSON.stringify({ type: "item.completed", item: { type: "web_search" } }),
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: body } }),
      JSON.stringify({ type: "turn.completed", usage: { input_tokens: 100, output_tokens: 200 } }),
    ].join("\n"),
  };
  const parsed = parse("codex", raw, true, false);
  assert.equal(parsed.status, "ok");
  assert.equal(parsed.webSearchCount, 1);
  assert.equal(parsed.text?.length, 5200);
});
