import { test } from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { serve } from "../../../server/http.ts";
import {
  identity,
  personaBrief,
  profile,
  saveProfile,
} from "../../../server/workspace/identity.ts";
import { buildPlan } from "../../../server/operations/objectives.ts";
import {
  personaPresets,
  recommendedPersonaFor,
} from "../../../src/team/personas.ts";
import {
  importPersonaFromGitHub,
  parseGitHubPersonaUrl,
  parsePersonaMarkdown,
} from "../../../server/extensions/personaImport.ts";

test("recommendedPersonaFor maps leadership, growth, client, engineering, and QA roles cleanly", () => {
  assert.equal(recommendedPersonaFor({ role: "Manager" })?.id, "ceo-operator");
  assert.equal(recommendedPersonaFor({ role: "Reviewer" })?.id, "qa-reviewer");
  assert.equal(
    recommendedPersonaFor({ role: "Researcher", specialty: "SEO, AEO and GEO" })?.id,
    "aeo-seo-lead",
  );
  assert.equal(
    recommendedPersonaFor({ role: "Researcher", specialty: "Lead research" })?.id,
    "outbound-prospector",
  );
  assert.equal(
    recommendedPersonaFor({ role: "Researcher", specialty: "Client services" })?.id,
    "client-strategist",
  );
  assert.equal(
    recommendedPersonaFor({ role: "Researcher", specialty: "Web application engineering" })?.id,
    "software-architect",
  );
  assert.equal(
    recommendedPersonaFor({ role: "Researcher", specialty: "Independent quality assurance" })?.id,
    "qa-reviewer",
  );
  assert.ok(personaPresets.length >= 9);
});

test("saveProfile persists rich persona fields and injects them into both identity() and buildPlan() work prompts", () => {
  const lab = new Lab(":memory:");
  const server = serve(lab, "synthetic");
  try {
  const runner = new Runner(lab);
  const o = "studio";
  const emp = runner.team.get(o).employees.find((e) => e.role === "Researcher")!;

  saveProfile(runner, o, {
    person: emp.id,
    version: 0,
    personaId: "aeo-seo-lead",
    remit: "Lead technical SEO, AEO, and GEO audits.",
    mission: "Earn durable rankings and cross-LLM citations with verifiable evidence.",
    rules: "Audit before optimizing. Never fabricate citations or credentials.",
    metrics: "Verified schema coverage and observed citation velocity.",
    voice: "Pragmatic, analytical, and direct.",
    pronouns: "she/her",
  });

  const saved = profile(runner, o, emp);
  assert.equal(saved.version, 1);
  assert.equal(saved.personaId, "aeo-seo-lead");
  assert.equal(saved.personaName, "AEO & SEO Growth Lead");
  assert.equal(saved.mission, "Earn durable rankings and cross-LLM citations with verifiable evidence.");
  assert.equal(saved.rules, "Audit before optimizing. Never fabricate citations or credentials.");
  assert.equal(saved.metrics, "Verified schema coverage and observed citation velocity.");
  assert.equal(saved.pronouns, "she/her");

  // Chat identity includes persona fields
  const chatSelf = identity(runner, o, emp);
  assert.equal(chatSelf.persona, "AEO & SEO Growth Lead");
  assert.equal(chatSelf.rules, "Audit before optimizing. Never fabricate citations or credentials.");

  // Work brief & buildPlan prompt include persona fields
  const brief = personaBrief(runner, o, emp);
  assert.equal(brief?.persona, "AEO & SEO Growth Lead");
  const plan = buildPlan(runner, o, {
    employee: emp.id,
    goal: "Audit our homepage for AEO readiness",
    skills: false,
    approved: false,
    recall: false,
  });
  assert.ok(plan.prompt.includes("AEO & SEO Growth Lead"));
  assert.ok(plan.prompt.includes("Audit before optimizing."));
  assert.ok(plan.prompt.includes("Verified schema coverage"));
  } finally {
    server.close();
  }
});

test("parseGitHubPersonaUrl and parsePersonaMarkdown parse agent persona markdown and reject credentials", async () => {
  assert.deepEqual(
    parseGitHubPersonaUrl(
      "https://github.com/alirezarezvani/claude-skills/blob/main/agents/marketing/cs-aeo.md",
    ),
    {
      repository: "alirezarezvani/claude-skills",
      ref: "main",
      path: "agents/marketing/cs-aeo.md",
    },
  );
  assert.deepEqual(
    parseGitHubPersonaUrl(
      "https://raw.githubusercontent.com/alirezarezvani/claude-skills/main/agents/personas/growth-marketer.md",
    ),
    {
      repository: "alirezarezvani/claude-skills",
      ref: "main",
      path: "agents/personas/growth-marketer.md",
    },
  );
  assert.throws(() => parseGitHubPersonaUrl("https://example.com/agent.md"));

  const sampleMd = `---
name: Growth Marketer
description: Full-funnel growth specialist focused on conversion math and repeatable acquisition loops.
vibe: Sharp, energetic, and concrete.
---

# Growth Marketer

## Core Mission
- Turn positioning into qualified pipeline.
- Measure every experiment with explicit pass/fail criteria.

## Critical Rules
- Never launch a channel without a conversion path.
- Separate observed metrics from assumptions.

## Success Metrics
- Qualified leads per week and landing page conversion rate.
`;

  const parsed = parsePersonaMarkdown(
    sampleMd,
    "alirezarezvani/claude-skills/agents/personas/growth-marketer.md",
  );
  assert.equal(parsed.personaId, "imported:growth-marketer");
  assert.equal(parsed.name, "Growth Marketer");
  assert.ok(parsed.remit.includes("Full-funnel growth specialist"));
  assert.ok(parsed.mission.includes("Turn positioning into qualified pipeline"));
  assert.ok(parsed.rules.includes("Never launch a channel"));
  assert.ok(parsed.metrics.includes("Qualified leads per week"));
  assert.equal(parsed.voice, "Sharp, energetic, and concrete.");

  assert.throws(
    () =>
      parsePersonaMarkdown(
        "---\nname: Bad\n---\napi_key: sk-1234567890abcdef1234567890",
        "bad.md",
      ),
    /credentials|secrets/i,
  );

  const imported = await importPersonaFromGitHub(
    "https://github.com/alirezarezvani/claude-skills/blob/main/agents/personas/growth-marketer.md",
    async (url, init) => {
      assert.equal(init.credentials, "omit");
      assert.equal(init.redirect, "error");
      assert.ok(url.includes("api.github.com/repos/alirezarezvani/claude-skills/contents/agents/personas/growth-marketer.md"));
      return Response.json({
        type: "file",
        encoding: "base64",
        content: Buffer.from(sampleMd).toString("base64"),
        size: Buffer.byteLength(sampleMd),
      });
    },
  );
  assert.equal(imported.name, "Growth Marketer");
});
