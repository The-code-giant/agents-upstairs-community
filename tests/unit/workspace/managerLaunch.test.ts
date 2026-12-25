import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { serve } from "../../../server/http.ts";
import { Lab } from "../../../server/lab.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import type { Invoke } from "../../../server/runtime/cli.ts";
import type { Choices } from "../../../server/runtime/runSettings.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { createCompany } from "../../../server/team/companies.ts";
import type { Office } from "../../../src/contracts.ts";

async function startServer(
  execute: Invoke,
  options: { examples?: boolean; localChatOnly?: boolean } = {},
) {
  const lab = new Lab(":memory:", options.examples ?? false);
  const token = "owner-test-token";
  const server = serve(
    lab,
    token,
    "dist",
    () => false,
    undefined,
    undefined,
    execute,
    undefined,
    options.localChatOnly ?? false,
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const origin = "http://127.0.0.1:" + port;

  async function post(path: string, body: unknown, auth = true) {
    const response = await fetch(origin + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        ...(auth ? { authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: response.status, text, json };
  }

  async function get(
    path: string,
    auth: boolean | string = true,
  ): Promise<{ status: number; text: string; json: any }> {
    const response = await fetch(origin + path, {
      headers:
        auth === false
          ? {}
          : {
              authorization:
                "Bearer " + (typeof auth === "string" ? auth : token),
            },
    });
    const text = await response.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: response.status, text, json };
  }

  async function close() {
    await server.drain();
    lab.db.close();
  }

  return { lab, post, get, close };
}

async function waitFor<T>(
  fn: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs = 4000,
) {
  const deadline = Date.now() + timeoutMs;
  let last = await fn();
  while (!predicate(last) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    last = await fn();
  }
  return last;
}

test("managerLaunch creates manager-only office, hires 1-3 permanent specialists inheriting settings, launches work, and prevents duplicate resubmit", async () => {
  const calls: { kind: string; settings?: Choices; prompt: string }[] = [];
  const execute: Invoke = async (_engine, prompt, _signal, settings) => {
    if (prompt.includes("Design a team.")) {
      calls.push({ kind: "suggest", settings, prompt });
      return {
        status: "ok",
        tokens: 120,
        text: JSON.stringify([
          {
            name: "Nadia Brooks",
            specialty: "Market operations",
            department: "Operations",
            lead: "Maya Chen",
            hire: {
              remit: "Analyze local retail operations and draft weekly action plans.",
              voice: "Clear, practical, and concise.",
              deliverable: "A prioritized internal operations memo with gaps noted.",
              packs: ["Research"],
            },
          },
          {
            name: "Sam Patel",
            specialty: "Writing",
            department: "Operations",
            lead: "Maya Chen",
            hire: {
              remit: "Turn operational findings into crisp internal updates.",
              voice: "Direct and structured.",
              deliverable: "An internal summary brief with verified evidence.",
              packs: [],
            },
          },
        ]),
      };
    }
    if (prompt.includes("Use assign to select one exact employee name")) {
      calls.push({ kind: "plan", settings, prompt });
      return {
        status: "ok",
        tokens: 110,
        text: JSON.stringify({
          action: "assign",
          employee: "Nadia Brooks",
          task: "Draft the Q3 store launch readiness checklist with gaps highlighted.",
          criteria: "Include concrete launch readiness steps, assumptions, and explicit gaps.",
          reason: "Nadia Brooks owns operational planning and is listed in employees.",
        }),
      };
    }
    if (prompt.includes("Do the current task.")) {
      calls.push({ kind: "draft", settings, prompt });
      return {
        status: "ok",
        tokens: 140,
        text: "Internal Q3 launch checklist draft with staffing assumptions and open supply gaps.",
      };
    }
    calls.push({ kind: "review", settings, prompt });
    return {
      status: "ok",
      tokens: 90,
      text: JSON.stringify({
        action: "finish",
        reason: "Checklist draft satisfies the brief and flags open gaps clearly.",
      }),
    };
  };

  const env = await startServer(execute);
  try {
    const ownerRes = await env.post("/api/setup", {
      kind: "owner",
      data: { name: "Jordan Lee", password: "local-owner-password-1234" },
    });
    assert.equal(ownerRes.status, 200);

    // Unauthenticated request is rejected before reaching setup.
    const unauth = await env.post(
      "/api/setup",
      { kind: "managerLaunch", data: {} },
      false,
    );
    assert.equal(unauth.status, 401);

    const requestId = randomUUID();
    const chosenSettings: Choices = {
      model: "default",
      effort: "medium",
      priority: "high",
    };
    const payload = {
      id: requestId,
      company: "Cedar Goods",
      manager: "Maya Chen",
      brief: "Neighborhood home-goods shop preparing its second retail location.",
      goal: "Create an internal Q3 store launch readiness checklist.",
      remember: true,
      managerSettings: chosenSettings,
      limit: 3,
      disableLimits: true,
      consent: true,
    };

    const launchRes = await env.post("/api/setup", {
      kind: "managerLaunch",
      data: payload,
    });
    assert.equal(launchRes.status, 200, launchRes.text);
    const body = launchRes.json as {
      ok: true;
      id: Office;
      stage: string;
      projectId: string;
      hired: string[];
      limitsOff: boolean;
      reused: boolean;
    };
    assert.equal(body.ok, true);
    assert.equal(body.stage, "started");
    assert.equal(body.reused, false);
    assert.equal(body.limitsOff, true);
    assert.deepEqual(body.hired, ["Nadia Brooks", "Sam Patel"]);

    // Wait for background project execution (plan + draft + review = 3 calls).
    const finalDesk = await waitFor(
      async () => (await env.get("/api/" + body.id + "/desk")).json,
      (view: any) => view.projects?.[0]?.state === "Ready",
    );

    assert.equal(finalDesk.teamLimit, 4);
    assert.equal(finalDesk.people.length, 3);
    assert.equal(
      calls.map((c) => c.kind).join(","),
      "suggest,plan,draft,review",
    );
    const suggestPrompt = calls[0].prompt;
    assert.match(suggestPrompt, /NEW staffing design/i);
    assert.match(suggestPrompt, /between 1 and 3/i);
    assert.match(suggestPrompt, /Never return an empty array \[\]/i);
    assert.match(suggestPrompt, /exact self\.name as direct lead/i);
    assert.match(suggestPrompt, /empty packs \[\] allowed/i);
    assert.match(suggestPrompt, /never use placeholder values/i);
    assert.match(suggestPrompt, /"hire":\{"remit":/);
    for (const person of finalDesk.people) {
      assert.deepEqual(finalDesk.defaults[person.id], chosenSettings);
    }
    const rosterRow = env.lab.db
      .prepare("SELECT body FROM staff_rosters WHERE office=?")
      .get(body.id);
    const roster = JSON.parse(String(rosterRow?.body));
    assert.equal(roster.allowHiring, false);
    assert.equal(roster.limit, 4);
    assert.equal(finalDesk.checklists.length, 0);

    // Resubmitting exact same request ID returns existing result with zero duplicate calls or projects.
    const countBefore = calls.length;
    const resubmit = await env.post("/api/setup", {
      kind: "managerLaunch",
      data: payload,
    });
    assert.equal(resubmit.status, 200);
    const reused = resubmit.json as typeof body;
    assert.equal(reused.reused, true);
    assert.equal(reused.id, body.id);
    assert.equal(reused.projectId, body.projectId);
    assert.equal(calls.length, countBefore);
    const deskAfter = (await env.get("/api/" + body.id + "/desk")).json;
    assert.equal(deskAfter.projects.length, 1);
  } finally {
    await env.close();
  }
});

for (const managerContinuation of [undefined, true] as const)
test(`managerLaunch runs and reuses three reviewed assignments with a ${managerContinuation ? 9 : 5}-run cap`, async () => {
  const calls: { kind: string; settings?: Choices; prompt: string }[] = [];
  const planTasks = [
    {
      employee: "Nadia Brooks",
      task: "Draft the Q3 store launch readiness checklist with gaps highlighted.",
      criteria: "Include concrete launch readiness steps, assumptions, and explicit gaps.",
      reason: "Start with the launch readiness checklist.",
    },
    {
      employee: "Sam Patel",
      task: "Write the first-week store staffing and shift handover guide.",
      criteria: "Cover opening routines, escalation paths, and open gaps.",
      reason: "Advance the ongoing goal with a distinct staffing handover guide.",
    },
    {
      employee: "Nadia Brooks",
      task: "Create the 30-day post-launch store review scorecard.",
      criteria: "Define weekly internal health checks, metrics, and explicit gaps.",
      reason: "Complete the ongoing goal with a distinct 30-day scorecard.",
    },
  ];
  const drafts = [
    "Internal Q3 launch readiness checklist draft with staffing assumptions and open supply gaps.",
    "Internal first-week store staffing and shift handover guide with verified routines and open gaps.",
    "Internal 30-day post-launch store review scorecard with weekly checks and explicit gaps.",
  ];
  const reviewReasons = [
    "Launch readiness checklist draft satisfies the brief and flags open gaps clearly.",
    "Staffing handover guide is clear, internal-only, and highlights remaining gaps.",
    "30-day post-launch scorecard completes the internal launch pack with explicit gaps.",
  ];
  let planIndex = 0;
  let draftIndex = 0;
  let reviewIndex = 0;

  const execute: Invoke = async (_engine, prompt, _signal, settings) => {
    if (prompt.includes("Design a team.")) {
      calls.push({ kind: "suggest", settings, prompt });
      return {
        status: "ok",
        tokens: 120,
        text: JSON.stringify([
          {
            name: "Nadia Brooks",
            specialty: "Market operations",
            department: "Operations",
            lead: "Maya Chen",
            hire: {
              remit: "Analyze local retail operations and draft weekly action plans.",
              voice: "Clear, practical, and concise.",
              deliverable: "A prioritized internal operations memo with gaps noted.",
              packs: ["Research"],
            },
          },
          {
            name: "Sam Patel",
            specialty: "Writing",
            department: "Operations",
            lead: "Maya Chen",
            hire: {
              remit: "Turn operational findings into crisp internal updates.",
              voice: "Direct and structured.",
              deliverable: "An internal summary brief with verified evidence.",
              packs: [],
            },
          },
        ]),
      };
    }
    if (prompt.includes("Use assign to select one exact employee name")) {
      const next = planTasks[planIndex++];
      assert.ok(next, "Unexpected extra plan call " + planIndex);
      calls.push({ kind: "plan", settings, prompt });
      return {
        status: "ok",
        tokens: 110,
        text: JSON.stringify({
          action: "assign",
          ...next,
        }),
      };
    }
    if (prompt.includes("Do the current task.")) {
      const text = drafts[draftIndex++];
      assert.ok(text, "Unexpected extra draft call " + draftIndex);
      calls.push({ kind: "draft", settings, prompt });
      return {
        status: "ok",
        tokens: 140,
        text,
      };
    }
    const reason = reviewReasons[reviewIndex++];
    assert.ok(reason, "Unexpected extra review call " + reviewIndex);
    calls.push({ kind: "review", settings, prompt });
    return {
      status: "ok",
      tokens: 90,
      text: JSON.stringify({
        action: "finish",
        reason,
      }),
    };
  };

  const env = await startServer(execute);
  try {
    const ownerRes = await env.post("/api/setup", {
      kind: "owner",
      data: { name: "Jordan Lee", password: "local-owner-password-1234" },
    });
    assert.equal(ownerRes.status, 200);

    const requestId = randomUUID();
    const chosenSettings: Choices = {
      model: "default",
      effort: "medium",
      priority: "high",
    };
    const payload = {
      id: requestId,
      company: "Cedar Goods Ongoing",
      manager: "Maya Chen",
      brief: "Neighborhood home-goods shop preparing its second retail location.",
      goal: "Build an internal Q3 store launch readiness pack.",
      remember: true,
      managerSettings: chosenSettings,
      specialistSettings: { model: "default", effort: "low", priority: "normal" },
      limit: 3,
      disableLimits: true,
      ongoing: true,
      ...(managerContinuation ? { managerContinuation } : {}),
      consent: true,
    };

    const launchRes = await env.post("/api/setup", {
      kind: "managerLaunch",
      data: payload,
    });
    assert.equal(launchRes.status, 200, launchRes.text);
    const body = launchRes.json as {
      ok: true;
      id: Office;
      stage: string;
      projectId: string;
      hired: string[];
      limitsOff: boolean;
      reused: boolean;
    };
    assert.equal(body.ok, true);
    assert.equal(body.stage, "started");
    assert.equal(body.reused, false);
    assert.equal(body.limitsOff, true);
    assert.deepEqual(body.hired, ["Nadia Brooks", "Sam Patel"]);

    const finalDesk = await waitFor(
      async () => (await env.get("/api/" + body.id + "/desk")).json,
      (view: any) =>
        view.ongoingGoal?.status === "Completed" &&
        view.projects?.length === 3 &&
        view.projects.every((p: any) => p.state === "Ready"),
    );

    assert.equal(finalDesk.teamLimit, 4);
    assert.equal(finalDesk.people.length, 3);
    assert.equal(
      calls.map((c) => c.kind).join(","),
      "suggest,plan,draft,review,plan,draft,review,plan,draft,review",
    );
    assert.equal(calls.filter((c) => c.kind === "suggest").length, 1);
    for (const person of finalDesk.people) {
      assert.deepEqual(
        finalDesk.defaults[person.id],
        person.role === "Manager" ? chosenSettings : payload.specialistSettings,
      );
    }

    assert.equal(finalDesk.ongoingGoal?.status, "Completed");
    assert.equal(finalDesk.ongoingGoal?.maxAssignments, 3);
    assert.equal(finalDesk.ongoingGoal?.runCap, managerContinuation ? 9 : 5);
    assert.equal(finalDesk.ongoingGoal?.assignedCount, 3);
    assert.equal(finalDesk.ongoingGoal?.projects.length, 3);
    assert.equal(finalDesk.ongoingGoal?.projects[0], body.projectId);

    const ordered = [...finalDesk.projects].sort(
      (a: any, b: any) => (a.ongoing?.slot ?? 0) - (b.ongoing?.slot ?? 0),
    );
    assert.equal(ordered.length, 3);
    assert.deepEqual(
      ordered.map((p: any) => p.ongoing?.slot),
      [1, 2, 3],
    );
    assert.equal(new Set(ordered.map((p: any) => p.id)).size, 3);
    assert.equal(ordered[0].id, body.projectId);
    const tasks = ordered.map((p: any) => p.tickets[0]?.task);
    assert.equal(new Set(tasks).size, 3);
    assert.deepEqual(
      tasks,
      planTasks.map((t) => t.task),
    );
    for (let i = 0; i < ordered.length; i++) {
      const project = ordered[i];
      assert.equal(project.state, "Ready");
      assert.equal(project.ongoing?.maxAssignments, 3);
      assert.equal(project.limit, managerContinuation ? 9 : 5);
      assert.equal(project.tickets.length, 1);
      assert.equal(project.tickets[0].accepted, true);
      assert.equal(project.tickets[0].output, drafts[i]);
      assert.equal(project.summary, reviewReasons[i]);
      assert.ok(project.reviewDigest);
    }

    // Resubmitting exact same request ID returns existing result with zero duplicate hires or calls.
    const countBefore = calls.length;
    const resubmit = await env.post("/api/setup", {
      kind: "managerLaunch",
      data: payload,
    });
    assert.equal(resubmit.status, 200);
    const reused = resubmit.json as typeof body;
    assert.equal(reused.reused, true);
    assert.equal(reused.id, body.id);
    assert.equal(reused.projectId, body.projectId);
    assert.equal(calls.length, countBefore);
    const deskAfter = (await env.get("/api/" + body.id + "/desk")).json;
    assert.equal(deskAfter.projects.length, 3);
    const changedAllowance = await env.post("/api/setup", {
      kind: "managerLaunch",
      data: { ...payload, managerContinuation: managerContinuation ? undefined : true },
    });
    assert.match(changedAllowance.text, /already used with different details/);
    assert.equal(calls.length, countBefore);
  } finally {
    await env.close();
  }
});

test("managerLaunch fails closed on invalid proposal (>3 specialists), returns recoverable partial-office status, and recovers without duplicate office", async () => {
  let attempt = 0;
  const execute: Invoke = async (_engine, prompt) => {
    if (prompt.includes("Design a team.")) {
      attempt++;
      if (attempt === 1) {
        // Invalid: 4 specialists exceeds the 4-seat cap including manager.
        return {
          status: "ok",
          tokens: 100,
          text: JSON.stringify([
            { name: "Alex One", specialty: "Research", department: "", lead: "Maya Chen" },
            { name: "Blair Two", specialty: "Writing", department: "", lead: "Maya Chen" },
            { name: "Casey Three", specialty: "Design", department: "", lead: "Maya Chen" },
            { name: "Devon Four", specialty: "Sales", department: "", lead: "Maya Chen" },
          ]),
        };
      }
      return {
        status: "ok",
        tokens: 100,
        text: JSON.stringify([
          {
            name: "Alex One",
            specialty: "Research",
            department: "Strategy",
            lead: "Maya Chen",
          },
        ]),
      };
    }
    if (prompt.includes("Use assign to select one exact employee name")) {
      return {
        status: "ok",
        tokens: 100,
        text: JSON.stringify({
          action: "assign",
          employee: "Alex One",
          task: "Audit onboarding steps and list top friction points.",
          criteria: "Evidence-backed list with explicit gaps.",
          reason: "Alex One is the active listed specialist.",
        }),
      };
    }
    if (prompt.includes("Do the current task.")) {
      return { status: "ok", tokens: 100, text: "Internal onboarding audit draft." };
    }
    return {
      status: "ok",
      tokens: 80,
      text: JSON.stringify({ action: "finish", reason: "Draft meets criteria." }),
    };
  };

  const env = await startServer(execute);
  try {
    await env.post("/api/setup", {
      kind: "owner",
      data: { name: "Taylor Reed", password: "local-owner-password-1234" },
    });

    // Missing consent fails closed before creating any office.
    const noConsent = await env.post("/api/setup", {
      kind: "managerLaunch",
      data: {
        id: randomUUID(),
        company: "Birch Studio",
        manager: "Maya Chen",
        brief: "Independent design consultancy focusing on product onboarding.",
        goal: "Audit onboarding steps and summarize top friction points.",
        consent: false,
      },
    });
    assert.equal(noConsent.status, 400);
    assert.equal(
      env.lab.db.prepare("SELECT count(*) n FROM companies").get()?.n,
      0,
    );

    const firstRes = await env.post("/api/setup", {
      kind: "managerLaunch",
      data: {
        id: randomUUID(),
        company: "Birch Studio",
        manager: "Maya Chen",
        brief: "Independent design consultancy focusing on product onboarding.",
        goal: "Audit onboarding steps and summarize top friction points.",
        disableLimits: false,
        consent: true,
      },
    });
    assert.equal(firstRes.status, 409, firstRes.text);
    const partial = firstRes.json as {
      ok: false;
      id: Office;
      stage: "created";
      recoverable: true;
      error: string;
      hired: string[];
    };
    assert.equal(partial.ok, false);
    assert.equal(partial.stage, "created");
    assert.equal(partial.recoverable, true);
    assert.deepEqual(partial.hired, []);

    // Partial office is manager-only with 0 specialists and 0 projects, and local limits stay enforced.
    const partialDesk = (await env.get("/api/" + partial.id + "/desk")).json;
    assert.equal(partialDesk.people.length, 1);
    assert.equal(partialDesk.people[0].role, "Manager");
    assert.equal(partialDesk.projects.length, 0);

    // Recover on the same office with a new request ID and disableLimits: true.
    const recoverRes = await env.post("/api/setup", {
      kind: "managerLaunch",
      data: {
        id: randomUUID(),
        office: partial.id,
        company: "Birch Studio",
        manager: "Maya Chen",
        brief: "Independent design consultancy focusing on onboarding audits.",
        goal: "Audit onboarding steps and summarize top friction points.",
        disableLimits: true,
        consent: true,
      },
    });
    assert.equal(recoverRes.status, 200, recoverRes.text);
    const recovered = recoverRes.json as {
      ok: true;
      id: Office;
      stage: string;
      hired: string[];
    };
    assert.equal(recovered.ok, true);
    assert.equal(recovered.id, partial.id);
    assert.deepEqual(recovered.hired, ["Alex One"]);
    assert.equal(
      env.lab.db.prepare("SELECT count(*) n FROM companies").get()?.n,
      1,
    );
  } finally {
    await env.close();
  }
});

test("managerLaunch is rejected in sample/localChatOnly mode", async () => {
  const execute: Invoke = async () => ({ status: "ok", text: "[]" });
  const env = await startServer(execute, { examples: true, localChatOnly: true });
  try {
    await env.post("/api/setup", {
      kind: "owner",
      data: { name: "Sample Owner", password: "local-owner-password-1234" },
    });
    const res = await env.post("/api/setup", {
      kind: "managerLaunch",
      data: {
        id: randomUUID(),
        company: "Sample Test Co",
        manager: "Maya Chen",
        brief: "Sample company description for offline preview rejection check.",
        goal: "Draft an internal launch plan for our store.",
        consent: true,
      },
    });
    assert.equal(res.status, 400);
  } finally {
    await env.close();
  }
});

test("Supervisor planning prompt requires employees list only, ignores absent staffing recommendations, and validation rejects self or placeholder assignments", async () => {
  const prompts: string[] = [];
  const lab = new Lab(":memory:", false);
  const runner = new Runner(lab, async (_engine, prompt) => {
    prompts.push(prompt);
    return {
      status: "ok",
      tokens: 80,
      text: JSON.stringify({
        action: "assign",
        employee: "Maya Chen",
        task: "Do the plan myself",
        criteria: "Complete",
        reason: "Self-assign attempt",
      }),
    };
  });
  try {
    const desk = new OfficeService(new Conversations(runner));
    lab.db.exec(
      "CREATE TABLE IF NOT EXISTS profiles(office TEXT PRIMARY KEY,name TEXT,objective TEXT)",
    );
    const office = createCompany(
      runner,
      {
        name: "Maple Works",
        type: "Independent workspace",
        job: "Prepare Q4 packaging supplier checklist.",
        employee: "Maya Chen",
        role: "Manager",
        signal: "reviewed evidence",
        contact: "confirmed identity",
      },
      {
        manager: "Maya Chen",
        staff: [{ name: "Rina Sato", specialty: "Operations" }],
        limit: 3,
        remember: false,
        hiring: false,
      },
    );
    const manager = desk.c.people(office).find((p) => p.role === "Manager")!;

    await desk.act(office, {
      kind: "start",
      inline: "draft",
      teamRevision: desk.teamRevision(office),
      origin: { person: manager.id },
      goal: "Prepare Q4 packaging supplier checklist.",
      success: "Clear internal supplier checklist with open questions.",
      employee: "",
      id: randomUUID(),
      due: "",
      limit: 5,
      recall: false,
    });

    await waitFor(
      async () => desk.list(office)[0],
      (project) => project.state === "Needs input",
    );

    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /exact employee name from the employees list/i);
    assert.match(prompts[0], /Never select yourself or invent a placeholder name/i);
    assert.match(prompts[0], /ignore staffing and still assign from employees instead of using ask/i);

    // Self-assignment must still be rejected by Supervisor.decide validation (project blocked, 0 tickets).
    const project = desk.list(office)[0];
    assert.equal(project.state, "Needs input");
    assert.equal(project.tickets.length, 0);
  } finally {
    lab.db.close();
  }
});

test("managerLaunch status lookup enforces auth, method, UUID validation, and reports pending/partial/started/stale without inference or writes", async () => {
  let suggestCalls = 0;
  let releasePending!: () => void;
  const pendingSuggest = new Promise<void>((resolve) => {
    releasePending = resolve;
  });
  let suggestStarted!: () => void;
  const waitedForSuggest = new Promise<void>((resolve) => {
    suggestStarted = resolve;
  });

  const execute: Invoke = async (_engine, prompt) => {
    if (prompt.includes("Design a team.")) {
      suggestCalls++;
      if (suggestCalls === 1) {
        suggestStarted();
        await pendingSuggest;
        return { status: "ok", tokens: 60, text: "[]" };
      }
      return {
        status: "ok",
        tokens: 90,
        text: JSON.stringify([
          {
            name: "Nadia Brooks",
            specialty: "Operations",
            department: "Ops",
            lead: "Maya Chen",
          },
        ]),
      };
    }
    if (prompt.includes("Use assign to select one exact employee name")) {
      return {
        status: "ok",
        tokens: 80,
        text: JSON.stringify({
          action: "assign",
          employee: "Nadia Brooks",
          task: "Draft the internal launch checklist.",
          criteria: "Include concrete steps and explicit gaps.",
          reason: "Nadia Brooks is the listed specialist.",
        }),
      };
    }
    if (prompt.includes("Do the current task.")) {
      return { status: "ok", tokens: 80, text: "Internal checklist draft." };
    }
    return {
      status: "ok",
      tokens: 60,
      text: JSON.stringify({ action: "finish", reason: "Checklist ready." }),
    };
  };

  const env = await startServer(execute);
  try {
    await env.post("/api/setup", {
      kind: "owner",
      data: { name: "Jordan Lee", password: "local-owner-password-1234" },
    });

    const unlockRes = await env.post(
      "/api/unlock",
      { password: "local-owner-password-1234" },
      false,
    );
    assert.equal(unlockRes.status, 200);
    const sessionToken = (unlockRes.json as { session: string }).session;

    // Unauthenticated lookup is rejected before exposing anything.
    const unauth = await env.get(
      "/api/setup/manager-launch/" + randomUUID(),
      false,
    );
    assert.equal(unauth.status, 401);

    // Non-GET is rejected (strictly read-only).
    const postAttempt = await env.post(
      "/api/setup/manager-launch/" + randomUUID(),
      {},
    );
    assert.equal(postAttempt.status, 405);

    // Invalid UUID returns 400.
    const badId = await env.get("/api/setup/manager-launch/not-a-uuid");
    assert.equal(badId.status, 400);

    // Unknown valid UUID returns found:false with zero inference or writes.
    const unknown = await env.get(
      "/api/setup/manager-launch/" + randomUUID(),
      sessionToken,
    );
    assert.equal(unknown.status, 200);
    assert.deepEqual(unknown.json, { found: false });
    assert.equal(suggestCalls, 0);
    assert.equal(
      env.lab.db.prepare("SELECT count(*) n FROM manager_launches").get()?.n,
      0,
    );

    const firstId = randomUUID();
    const inFlight = env.post("/api/setup", {
      kind: "managerLaunch",
      data: {
        id: firstId,
        company: "Linden Craft",
        manager: "Maya Chen",
        brief: "Small ceramics studio launching an online wholesale catalog.",
        goal: "Draft an internal Q4 wholesale launch readiness plan.",
        disableLimits: true,
        consent: true,
      },
    });

    await waitedForSuggest;

    // While in-flight, authenticated lookup reports busy:true and office identity without extra inference.
    const pendingView = await env.get(
      "/api/setup/manager-launch/" + firstId,
      sessionToken,
    );
    assert.equal(pendingView.status, 200);
    assert.equal(pendingView.json.found, true);
    assert.equal(pendingView.json.requestId, firstId);
    assert.equal(pendingView.json.busy, true);
    assert.equal(pendingView.json.stage, "created");
    assert.equal(pendingView.json.company, "Linden Craft");
    assert.equal(pendingView.json.manager, "Maya Chen");
    assert.deepEqual(pendingView.json.hired, []);
    assert.equal(pendingView.json.projectId, null);
    assert.equal(pendingView.json.error, null);
    assert.equal(pendingView.json.recoverable, false);
    assert.equal(suggestCalls, 1);

    releasePending();
    const firstResult = await inFlight;
    assert.equal(firstResult.status, 409);
    const officeId = (firstResult.json as { id: Office }).id;

    const updatedBefore = env.lab.db
      .prepare("SELECT updated_at FROM manager_launches WHERE office=?")
      .get(officeId)?.updated_at;

    // After failure, lookup reports recoverable partial office with error and zero writes/inference.
    const partialView = await env.get("/api/setup/manager-launch/" + firstId);
    assert.equal(partialView.status, 200);
    assert.equal(partialView.json.found, true);
    assert.equal(partialView.json.busy, false);
    assert.equal(partialView.json.stage, "created");
    assert.equal(partialView.json.recoverable, true);
    assert.equal(partialView.json.id, officeId);
    assert.equal(partialView.json.company, "Linden Craft");
    assert.equal(partialView.json.manager, "Maya Chen");
    assert.deepEqual(partialView.json.hired, []);
    assert.equal(partialView.json.projectId, null);
    assert.match(partialView.json.error, /did not propose any specialists/i);
    assert.equal(suggestCalls, 1);
    assert.equal(
      env.lab.db
        .prepare("SELECT updated_at FROM manager_launches WHERE office=?")
        .get(officeId)?.updated_at,
      updatedBefore,
    );

    // Retry with a new request ID on the same office succeeds without duplicate office.
    const retryId = randomUUID();
    const retryRes = await env.post("/api/setup", {
      kind: "managerLaunch",
      data: {
        id: retryId,
        office: officeId,
        company: "Linden Craft",
        manager: "Maya Chen",
        brief: "Small ceramics studio launching a B2B wholesale catalog.",
        goal: "Draft an internal Q4 wholesale launch readiness plan.",
        disableLimits: true,
        consent: true,
      },
    });
    assert.equal(retryRes.status, 200, retryRes.text);
    const completed = retryRes.json as { id: Office; projectId: string };
    assert.equal(completed.id, officeId);

    // Superseded request ID is now stale (found:false).
    const staleOld = await env.get("/api/setup/manager-launch/" + firstId);
    assert.equal(staleOld.status, 200);
    assert.deepEqual(staleOld.json, { found: false });

    // Current request ID reports stage:"started", hires, and projectId.
    const startedView = await env.get("/api/setup/manager-launch/" + retryId);
    assert.equal(startedView.status, 200);
    assert.equal(startedView.json.found, true);
    assert.equal(startedView.json.busy, false);
    assert.equal(startedView.json.stage, "started");
    assert.equal(startedView.json.recoverable, false);
    assert.equal(startedView.json.id, officeId);
    assert.equal(startedView.json.projectId, completed.projectId);
    assert.deepEqual(startedView.json.hired, ["Nadia Brooks"]);
    assert.equal(startedView.json.error, null);
    assert.equal(
      env.lab.db.prepare("SELECT count(*) n FROM companies").get()?.n,
      1,
    );
  } finally {
    await env.close();
  }
});

test("managerLaunch status lookup reports interrupted hired row without mutating DB and returns found:false in sample mode", async () => {
  let calls = 0;
  const execute: Invoke = async () => {
    calls++;
    return { status: "ok", text: "[]" };
  };
  const env = await startServer(execute);
  try {
    await env.post("/api/setup", {
      kind: "owner",
      data: { name: "Alex Park", password: "local-owner-password-1234" },
    });
    // Seed a manager-only + specialist office and an interrupted manager_launches row with error=NULL.
    const teamRes = await env.post("/api/setup", {
      kind: "team",
      data: {
        company: "Rowan Press",
        manager: "Maya Chen",
        staff: [{ name: "Owen Cho", specialty: "Writing" }],
        goal: "Prepare an internal fall catalog review checklist.",
        remember: false,
        hiring: false,
        limit: 3,
      },
    });
    assert.equal(teamRes.status, 200);
    const officeId = (teamRes.json as { id: Office }).id;
    const interruptedId = randomUUID();
    const uncreatedProjectId = randomUUID();
    env.lab.db
      .prepare(
        "INSERT INTO manager_launches(office,request_id,stage,payload_hash,project_id,error,updated_at) VALUES(?,?,?,?,?,NULL,?)",
      )
      .run(
        officeId,
        interruptedId,
        "hired",
        "hash",
        uncreatedProjectId,
        Date.now(),
      );

    const statusRes = await env.get(
      "/api/setup/manager-launch/" + interruptedId,
    );
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.found, true);
    assert.equal(statusRes.json.stage, "hired");
    assert.equal(statusRes.json.busy, false);
    assert.equal(statusRes.json.recoverable, true);
    assert.equal(statusRes.json.id, officeId);
    assert.equal(statusRes.json.company, "Rowan Press");
    assert.equal(statusRes.json.manager, "Maya Chen");
    assert.deepEqual(statusRes.json.hired, ["Owen Cho"]);
    assert.equal(statusRes.json.projectId, null);
    assert.match(statusRes.json.error, /interrupted before work started/i);
    // DB row remains unmodified (strictly read-only).
    const rowAfter = env.lab.db
      .prepare("SELECT error FROM manager_launches WHERE request_id=?")
      .get(interruptedId);
    assert.equal(rowAfter?.error, null);
    assert.equal(calls, 0);
  } finally {
    await env.close();
  }

  const sampleEnv = await startServer(execute, {
    examples: true,
    localChatOnly: true,
  });
  try {
    const sampleLookup = await sampleEnv.get(
      "/api/setup/manager-launch/" + randomUUID(),
    );
    assert.equal(sampleLookup.status, 200);
    assert.deepEqual(sampleLookup.json, { found: false });
  } finally {
    await sampleEnv.close();
  }
});

test("department launch allows working leads, binds consent and supplies CEO skills", async t => {
  const prompts: string[] = [];
  const env = await startServer(async (_, prompt) => {
    prompts.push(prompt);
    const reply = prompt.includes("Design a team.")
      ? Array.from({length:12}, (_, i) => ({
          name: "Member " + i, department: i < 6 ? "Production" : "Growth",
          specialty: "Design", lead: i % 6 ? "Member " + (i < 6 ? 0 : 6) : "June"
        }))
      : prompt.includes("Use assign to select")
        ? { action: "assign", employee: "Member 0", task: "Draft the plan", criteria: "Include staffing", reason: "Leads design" }
        : prompt.includes("Do the current task.") ? "Staffing plan" : {action: "finish", reason: "Reviewed staffing"};
    return { status: "ok", tokens: 50, text: typeof reply === "string" ? reply : JSON.stringify(reply) };
  });
  t.after(env.close);
  await env.post("/api/setup", { kind:"owner", data:{name:"Pat Jones", password:"local-owner-password-1234"} });
  const data = { id:randomUUID(), company:"River Studio", manager:"June", goal:"Plan service delivery", brief:"Design and research agency", departments:true, consent:true, disableLimits:true };
  const result = await env.post("/api/setup", {kind:"managerLaunch",data});
  assert.equal(result.status,200,result.text);
  const body = result.json as {id:Office; hired:string[]};
  assert.equal(body.hired.length,12);
  assert.match(prompts[0],/CEO operations/);
  assert.match(prompts[0],/between 1 and 12/);
  const view = await waitFor(async () => (await env.get("/api/"+body.id+"/desk")).json, v => v.projects?.[0]?.state === "Ready");
  assert.equal(view.teamLimit, 13);
  assert.equal(view.projects[0].state,"Ready");
  assert.equal((await env.post("/api/setup",{kind:"managerLaunch",data:{...data,departments:undefined}})).status,400);
});
