import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Conversations } from "../../../server/conversation/conversations.ts";
import { OfficeService } from "../../../server/operations/officeService.ts";
import { hashText, type Project } from "../../../server/projects/projects.ts";
import {
  pilotApproved,
  type PilotConfig,
} from "../../../server/operations/customerPilot.ts";
import {
  compileMobile,
  startMobileTeam,
} from "../../../server/operations/mobileTeam.ts";
const output = "PILOT USD 8 MIN 10";
const c: PilotConfig = {
  office: "studio",
  manager: "studio-manager",
  project: randomUUID(),
  build: randomUUID(),
  logic: randomUUID(),
  seats: 2,
  digest: hashText(output),
  price: 8,
  minimum: 10,
  sender: "sender@example.org",
};
test("only the accepted, pinned manager offer can authorize the pilot", () => {
  const p = {
    publicResearch: true,
    id: c.project,
    state: "Ready",
    manager: c.manager,
    tickets: [{ accepted: true, output }],
  } as unknown as Project;
  assert.ok(pilotApproved(p, c));
  for (const change of [
    { price: 3 },
    { minimum: 1 },
    { manager: "other" },
    { project: "other" },
    { digest: "other" },
  ])
    assert.ok(!pilotApproved(p, { ...c, ...change }));
  p.tickets[0].accepted = false;
  assert.ok(!pilotApproved(p, c));
});
test("isolated module linking rejects undeclared dependencies", async () => {
  const app =
    "import {View} from 'react-native'; import {plan} from './meals'; export default function App(){return <View>{plan()}</View>}";
  assert.match(
    await compileMobile(app, "export function plan(){return 123}"),
    /123/,
  );
  await assert.rejects(
    compileMobile(app, "import 'node:fs';export function plan(){}"),
  );
  await assert.rejects(compileMobile(app, "export function other(){}"));
});
test("two manager assignments and skill profiles persist without duplicate hires", async () => {
  const developer = (name: string) => ({
    name,
    specialty: "Engineering",
    hire: {
      remit: "Develop features",
      voice: "Clear and direct",
      deliverable: "Mobile module",
      packs: ["Engineering", "Review"],
    },
    task: "Use simple interfaces",
  });
  const lab = new Lab(":memory:");
  const desk = new OfficeService(
    new Conversations(
      new Runner(lab, async () => ({
        status: "ok",
        tokens: 3,
        text: JSON.stringify({
          ui: developer("Rae Smith"),
          logic: developer("Mo Baker"),
        }),
      })),
    ),
  );
  desk.resume = async () => {};
  const before = desk.c.people("studio").length;
  await startMobileTeam(
    desk,
    c,
    () => false,
    "",
    async () => true,
  );
  await startMobileTeam(
    desk,
    c,
    () => true,
    "",
    async () => false,
  );
  assert.equal(desk.c.people("studio").length, before);
  await startMobileTeam(
    desk,
    c,
    () => true,
    "",
    async () => true,
  );
  await startMobileTeam(
    desk,
    c,
    () => true,
    "",
    async () => true,
  );
  assert.equal(desk.c.people("studio").length, before + 2);
  const projects = desk.list("studio");
  assert.equal(projects.length, 2);
  for (const p of projects) assert.equal(p.tickets[0].assignedBy, c.manager);
});

import { customerPilot } from "../../../server/operations/customerPilot.ts";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
test("only explicit parallel approval starts staffing at zero and keeps validation queued", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pilot-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "pantry-week.key"), "a".repeat(64));
  const p = {
    id: c.project,
    publicResearch: true,
    manager: c.manager,
    state: "Ready",
    memory: { stale: false },
    tickets: [{ assignedBy: c.manager, accepted: true, output }],
  };
  const prompts: string[] = [];
  const desk = {
    list: () => [p],
    view: () => ({ projects: [p] }),
    c: {
      r: {
        holds: {
          state: () => ({}),
          employee: () => ({}),
          recovery: { blocked: () => false },
        },
      },
      people: () => [{ id: c.manager, role: "Manager" }],
      infer: async (
        _o: string,
        _m: string,
        _id: string,
        instruction: string,
      ) => {
        prompts.push(instruction);
        return { state: "Waiting" };
      },
    },
  } as unknown as OfficeService;
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ confirmed: 0, pending: 0, requests: 0, invited: 0 }),
  );
  for (const parallelBuild of [undefined, true]) {
    writeFileSync(
      join(dir, "pantry-week.json"),
      JSON.stringify({ ...c, parallelBuild }),
    );
    const poll = customerPilot(desk, dir, () => false);
    assert.ok(poll);
    poll();
    await wait(0);
    assert.equal(prompts.length, parallelBuild ? 1 : 0);
    assert.ok(desk.pilotStatus?.waiting);
    assert.match(desk.pilotStatus.detail, /0\/10 confirmed/);
  }
  assert.match(prompts[0], /Demand is unproven/);
});

import { DELIVERABLE_MAX_CHARS, parse } from "../../../server/runtime/cli.ts";
test("source response allowance stays bounded and excludes research and ordinary drafts", () => {
  const response = (size: number) => ({
    code: 0,
    err: "",
    out: [
      {
        type: "item.completed",
        item: { type: "agent_message", text: "a".repeat(size) },
      },
      {
        type: "turn.completed",
        usage: { input_tokens: 9, output_tokens: 2000 },
      },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n"),
  });
  assert.equal(parse("codex", response(DELIVERABLE_MAX_CHARS + 1)).status, "error");
  assert.equal(parse("codex", response(9000), true, true).status, "error");
  assert.equal(parse("codex", response(9000), false, true).status, "ok");
  assert.equal(parse("codex", response(18001), false, true).status, "error");
});
