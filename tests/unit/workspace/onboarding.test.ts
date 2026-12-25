import { buildPlan } from "../../../server/operations/objectives.ts";
import { Lab } from "../../../server/lab.ts";
import { Runner } from "../../../server/runtime/runner.ts";
import { Setup } from "../../../server/workspace/setup.ts";
import { Vault } from "../../../server/workspace/vault.ts";
import { serve } from "../../../server/http.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
test("local setup creates only approved staff and memory with no job or CRM access", async () => {
  const lab = new Lab(":memory:", false),
    server = serve(lab, "fixture"),
    r = new Runner(lab),
    s = new Setup(r);
  try {
    const profile = { name: "Test owner", password: "test-only-password" };
    await s.act("owner", profile);
    await assert.rejects(s.act("owner", profile));
    await assert.rejects(s.login("wrong-test-password"));
    const bearer = "Bearer " + (await s.login(profile.password)).session;
    assert(s.valid(bearer));
    assert(new Setup(r).valid(bearer));
    assert(!s.valid(bearer + "x"));
    lab.db.exec("UPDATE local_signins SET expires=0");
    assert(!s.valid(bearer));
    const team = {
      company: "Test org",
      manager: "Kim",
      goal: "Assess the stock policy".padEnd(180, "x"),
      remember: true,
      hiring: false,
      limit: 1,
      staff: [
        { name: "Ian", specialty: "Research" },
        { name: "Jo", specialty: "Editing" },
      ],
    };
    await assert.rejects(
      s.act("team", { ...team, manager: " ian " }),
      /same name/,
    );
    await assert.rejects(
      s.act("team", { ...team, goal: "password=not-allowed" }),
    );
    assert.equal(Object.keys(lab.templates()).length, 0);
    const data = await s.act("team", team);
    if (!("id" in data)) throw Error();
    const o = data.id;
    assert(o);
    assert.deepEqual(
      r.team.get(o).employees.map((p) => p.name),
      ["Kim", "Ian", "Jo"],
    );
    assert.equal(r.team.get(o).allowHiring, false);
    assert.equal(r.capacity(o).limit, 1);
    assert.equal(new Vault(lab).read(o)[0].text, team.goal);
    const hire = {
      kind: "ownerHire",
      name: "Ali",
      specialty: "Sales",
      role: "Researcher",
    };
    const seat = r.team.apply(o, hire).employees.at(-1)!;
    assert.match(
      buildPlan(r, o, {
        employee: seat.id,
        goal: team.goal,
        recall: false,
        approved: false,
        skills: false,
      }).prompt,
      /Qualify leads/,
    );
    for (let i = 4; i < 50; i++)
      r.team.apply(o, { ...hire, name: "Agent " + i });
    assert.equal(r.team.get(o).employees.length, 50);
    assert.throws(
      () => r.team.apply(o, { ...hire, name: "Extra" }),
      /seat limit/,
    );
    assert.equal(r.team.get(o).allowHiring, false);
    assert.equal(r.list(o).jobs.length, 0);
    assert.equal(lab.db.prepare("select count(*) n from duty").get()?.n, 0);
  } finally {
    server.close();
    lab.db.close();
  }
});

test("manual setup respects the displayed limits choice and zero pause",async t=>{
 const lab=new Lab(":memory:",false), r=new Runner(lab), s=new Setup(r);
 t.after(()=>lab.db.close());
 lab.db.exec("CREATE TABLE IF NOT EXISTS profiles(office TEXT PRIMARY KEY,name TEXT,objective TEXT)");
 await s.act("owner",{name:"Test owner",password:"test-only-password"});
 for(const [limit,disableLimits] of [[3,true],[1,false],[0,true]] as const){
  const result=await s.act("team",{company:"Fixture "+limit,manager:"Kim",goal:"Assess the stock policy",remember:false,hiring:false,limit,disableLimits,staff:[{name:"Jo",specialty:"Editing"}]});
  assert("id" in result && result.id);
  assert.equal(r.capacity(result.id).enforced,!disableLimits || !limit);
 }
});

test("browser registration check avoids 403 on fresh setup and reports needsSetup/availability accurately", async (t) => {
  for (const withRegistration of [false, true] as const) {
    const lab = new Lab(":memory:", false);
    const token = "fresh-owner-token";
    const registration = withRegistration
      ? {
          available: () => true,
          clear: () => {},
          consume: () => false,
        }
      : undefined;
    const server = serve(
      lab,
      token,
      "dist",
      () => false,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      registration,
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    t.after(async () => {
      await server.drain();
      lab.db.close();
    });
    const { port } = server.address() as AddressInfo;
    const origin = "http://127.0.0.1:" + port;

    const checkBefore = await fetch(origin + "/api/browser/register", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ check: true }),
    });
    assert.equal(checkBefore.status, 200);
    assert.deepEqual(await checkBefore.json(), {
      available: false,
      needsSetup: true,
    });

    const registerBefore = await fetch(origin + "/api/browser/register", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ proof: "invalid", spki: "invalid" }),
    });
    assert.equal(registerBefore.status, 403);

    const lockedBefore = await fetch(origin + "/api/setup");
    assert.equal(lockedBefore.status, 401);
    assert.equal(lockedBefore.headers.get("x-office-locked"), "1");
    assert.equal(lockedBefore.headers.get("x-office-setup"), "1");

    const createOwner = await fetch(origin + "/api/setup", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        authorization: "Bearer " + token,
      },
      body: JSON.stringify({
        kind: "owner",
        data: { name: "Test owner", password: "test-only-password" },
      }),
    });
    assert.equal(createOwner.status, 200);

    const checkAfter = await fetch(origin + "/api/browser/register", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ check: true }),
    });
    assert.equal(checkAfter.status, 200);
    assert.deepEqual(await checkAfter.json(), {
      available: withRegistration,
      needsSetup: false,
    });

    const lockedAfter = await fetch(origin + "/api/setup");
    assert.equal(lockedAfter.status, 401);
    assert.equal(lockedAfter.headers.get("x-office-locked"), "1");
    assert.equal(lockedAfter.headers.get("x-office-setup"), null);
  }
});

test("setup team accepts a 400-character goal and rejects a 601-character goal", async (t) => {
  const lab = new Lab(":memory:", false);
  const r = new Runner(lab);
  const s = new Setup(r);
  t.after(() => lab.db.close());
  await s.act("owner", { name: "Test owner", password: "test-only-password" });

  const baseTeam = {
    company: "Long Goal Org",
    manager: "Kim",
    remember: true,
    hiring: false,
    limit: 1,
    staff: [{ name: "Jo", specialty: "Editing" }],
  };

  const goal400 = "Assess the stock policy ".padEnd(400, "x");
  const okResult = await s.act("team", { ...baseTeam, goal: goal400 });
  assert("id" in okResult && okResult.id);
  assert.equal(new Vault(lab).read(okResult.id)[0].text, goal400);

  const goal601 = "Assess the stock policy ".padEnd(601, "x");
  await assert.rejects(
    s.act("team", { ...baseTeam, company: "Too Long Goal Org", goal: goal601 }),
    /8–600/,
  );
});

test("setup status reports codex, antigravity, and claude CLI booleans", (t) => {
  const lab = new Lab(":memory:", false);
  const r = new Runner(lab);
  const s = new Setup(r);
  t.after(() => lab.db.close());

  const initial = s.status();
  assert.equal(typeof initial.clis.codex, "boolean");
  assert.equal(typeof initial.clis.antigravity, "boolean");
  assert.equal(typeof initial.clis.claude, "boolean");
  assert.equal(initial.clis.codex, initial.codex);

  const dir = mkdtempSync(join(tmpdir(), "os-setup-cli-"));
  const originalPath = process.env.PATH;
  t.after(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  });
  for (const bin of ["codex", "agy", "claude"]) {
    writeFileSync(join(dir, bin), "#!/bin/sh\nexit 0", { mode: 0o700 });
  }
  process.env.PATH = [dir, originalPath ?? ""].filter(Boolean).join(delimiter);

  const detected = s.status();
  assert.equal(detected.codex, true);
  assert.deepEqual(detected.clis, {
    codex: true,
    antigravity: true,
    claude: true,
  });
});
