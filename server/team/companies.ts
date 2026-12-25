import type { Choices } from "../runtime/runSettings.ts";
import { Vault } from "../workspace/vault.ts";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Runner } from "../runtime/runner.ts";
import { offices, type Office } from "../../src/contracts.ts";
const field = z.string().trim().min(2).max(80);
const template = z
  .object({
    name: field.max(42),
    type: field,
    job: z.string().trim().min(2).max(600),
    employee: field,
    role: field,
    signal: field,
    contact: field,
  })
  .strict();
export function createCompany(
  r: Runner,
  input: unknown,
  setup?: {
    manager: string;
    managerSettings?: Choices;
    staff: { name: string; specialty: string; settings?: Choices; reviewer?: boolean }[];
    limit: number;
    remember: boolean;
    hiring: boolean;
    departments?: true;
    defaultHeartbeat?: boolean;
  },
  beforeCommit?: (id: Office) => void,
) {
  const t = template.parse(input);
  const id = ("org" + randomBytes(12).toString("hex")) as Office;
  const db = r.db;
  db.exec(`CREATE TABLE IF NOT EXISTS profiles(office TEXT PRIMARY KEY,name TEXT,objective TEXT);
 CREATE TABLE IF NOT EXISTS manager_check_starts(office TEXT,person TEXT,since INTEGER,PRIMARY KEY(office,person));
 CREATE TABLE IF NOT EXISTS employee_checks(office TEXT,person TEXT,revision INTEGER,minutes INTEGER,due INTEGER,checked INTEGER,report TEXT,PRIMARY KEY(office,person))`);
  db.exec("BEGIN IMMEDIATE");
  try {
    const key=(name:string)=>name.normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();
    if (
      db.prepare("SELECT name FROM profiles").all().some(x=>key(String(x.name))===key(t.name)) ||
      Object.values(r.lab.templates()).some(
        (x) => key(x.name) === key(t.name),
      )
    )
      throw Error("Name already exists");
    r.lab.create(id, t);
    db.prepare("INSERT INTO profiles VALUES(?,?,?)").run(id, t.name, t.job);
    db.prepare("INSERT INTO staff_rosters VALUES(?,?)").run(
      id,
      JSON.stringify({
        limit: Math.max(setup?.departments ? 13 : 4, 1 + (setup?.staff.length ?? 1)),
        allowHiring: setup?.hiring ?? false,
        employees: [
          {
            id: id + "-manager",
            name: setup?.manager ?? "Office manager",
            role: "Manager",
            active: true,
          },
          ...(setup
            ? setup.staff.map((member, i) => ({
                name: member.name,
                specialty: member.specialty,
                id: id + "-researcher" + (i || ""),
                role: member.reviewer ? "Reviewer" : "Researcher",
                active: true,
              }))
            : [
                {
                  id: id + "-researcher",
                  name: t.employee,
                  role: "Researcher",
                  active: true,
                },
              ]),
        ],
      }),
    );
    if (setup?.defaultHeartbeat !== false) {
      const now = Date.now();
      db.prepare(
        "INSERT OR IGNORE INTO employee_checks(office,person,revision,minutes,due,checked,report) VALUES(?,?,1,5,?,0,'')",
      ).run(id, id + "-manager", now + 300000);
      db.prepare(
        "INSERT OR IGNORE INTO manager_check_starts(office,person,since) VALUES(?,?,?)",
      ).run(id, id + "-manager", now);
    }
    if (setup) {
      if (setup.managerSettings)
        r.settings.set(id, id + "-manager", setup.managerSettings);
      setup.staff.forEach((p, i) => {
        if (p.settings)
          r.settings.set(id, id + "-researcher" + (i || ""), p.settings);
      });
      db.prepare("INSERT INTO office_caps VALUES(?,?)").run(id, setup.limit);
      if (setup.remember)
        new Vault(r.lab).handle(id, {
          kind: "save",
          draft: { source: "Founding goal", text: t.job },
        });
    }
    beforeCommit?.(id);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  if (setup && setup.defaultHeartbeat !== false && !r.holds.state(id).held) {
    r.companyTools.grantLocalCrm(id, id + "-manager", true);
  }
  return id;
}
