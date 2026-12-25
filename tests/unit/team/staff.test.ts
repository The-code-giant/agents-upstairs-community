import assert from "node:assert/strict";
import { test } from "node:test";
import { Lab } from "../../../server/lab.ts";
import { Staff } from "../../../server/team/staff.ts";

test("owner toggles bounded manager hiring without granting broader capabilities", () => {
  const lab = new Lab(":memory:");
  try {
    const staff = new Staff(lab.db);
    const hire = { kind: "hire", name: "Lane Bell", role: "Researcher" };
    assert.equal(staff.get("studio").employees.length, 2);
    assert.throws(() => staff.apply("studio", hire), /disabled/);
    staff.apply("studio", { kind: "policy", allowHiring: true, limit: 100 });
    assert.throws(
      () => staff.apply("studio", { ...hire, role: "Manager" }),
      /permitted/,
    );
    const roster = staff.apply("studio", {
      ...hire,
      active: false,
      id: "chosen",
    });
    const researcher = roster.employees.at(-1)!;
    assert.equal(roster.limit, 4);
    assert.notEqual(researcher.id, "chosen");
    assert(staff.authorized("studio", researcher.id));
    assert.throws(
      () => staff.apply("studio", { ...hire, name: " lane bell " }),
      /already/,
    );
    const reviewer = staff
      .apply("studio", { kind: "hire", name: "Jules Ray", role: "Reviewer" })
      .employees.at(-1)!;
    assert.equal(staff.authorized("studio", reviewer.id), false);
    assert.throws(
      () => staff.apply("studio", { ...hire, name: "Seat Five" }),
      /seat limit/,
    );
    staff.apply("studio", { kind: "policy", allowHiring: false });
    assert.throws(
      () => staff.apply("studio", { ...hire, name: "Another" }),
      /disabled/,
    );
  } finally {
    lab.db.close();
  }
});

test("retirement revokes research only within the company and releases a seat", () => {
  const lab = new Lab(":memory:");
  try {
    const staff = new Staff(lab.db);
    const researcher = "studio-researcher";
    assert.equal(staff.authorized("studio", "studio-manager"), false);
    assert.equal(staff.authorized("cloud", researcher), false);
    assert.throws(() =>
      staff.apply("cloud", { kind: "retire", employee: researcher }),
    );
    assert.throws(() =>
      staff.apply("studio", { kind: "retire", employee: "studio-manager" }),
    );
    assert.throws(() => staff.get("__proto__"), /Unknown company/);
    assert(staff.authorized("studio", researcher));
    staff.apply("studio", { kind: "policy", allowHiring: true });
    for (const name of ["First Hire", "Second Hire"])
      staff.apply("studio", { kind: "hire", name, role: "Researcher" });
    const retired = staff.apply("studio", {
      kind: "retire",
      employee: researcher,
    });
    assert.equal(staff.authorized("studio", researcher), false);
    assert(staff.authorized("cloud", "cloud-researcher"));
    assert.equal(staff.get("cloud").allowHiring, false);
    assert.deepEqual(new Staff(lab.db).get("studio"), retired);
    const replacement = staff
      .apply("studio", {
        kind: "hire",
        name: "Third Hire",
        role: "Researcher",
      })
      .employees.at(-1)!;
    assert(staff.authorized("studio", replacement.id));
  } finally {
    lab.db.close();
  }
});

import { Runner } from "../../../server/runtime/runner.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
test("two manager processes competing for one seat cannot grant a fifth or claim owner rights", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cos-staff-"));
  const path = join(dir, "staff.sqlite");
  const lab = new Lab(path);
  try {
    const r = new Runner(lab);
    r.team.apply("studio", { kind: "policy", allowHiring: true });
    assert.throws(() =>
      r.team.managerHire("studio", {
        kind: "ownerHire",
        name: "Bad",
        role: "Reviewer",
      }),
    );
    r.team.managerHire("studio", {
      kind: "hire",
      name: "First",
      role: "Reviewer",
    });
    const code = `
 import {DatabaseSync} from "node:sqlite";
 import {Staff} from "./server/team/staff.ts";
 const db=new DatabaseSync(process.argv[1]);
 db.exec("PRAGMA busy_timeout=3000");
 const s=new Staff(db);
 try{s.managerHire("studio",{kind:"hire",name:process.argv[2],role:"Researcher"});console.log("hired");}
 catch(e){if(!e.message.includes("seat limit"))throw e; console.log("full");}
 db.close();`;
    const results = await Promise.all(
      ["Left", "Right"].map((name) =>
        promisify(execFile)(process.execPath, [
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          code,
          path,
          name,
        ]),
      ),
    );
    assert.deepEqual(results.map((x) => x.stdout.trim()).sort(), [
      "full",
      "hired",
    ]);
    assert.equal(r.team.get("studio").employees.length, 4);
    assert.equal(
      lab.db
        .prepare(
          "SELECT count(*) n FROM journal WHERE actor='Manager' AND action='Staff hire'",
        )
        .get()?.n,
      2,
    );
  } finally {
    lab.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
