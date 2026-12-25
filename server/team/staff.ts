import { temporaryCount } from "./temporary.ts";
import { RunSettings } from "../runtime/runSettings.ts";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { offices } from "../../src/contracts.ts";

type Employee = {
  id: string;
  name: string;
  role: "Manager" | "Researcher" | "Reviewer";
  active: boolean;
  specialty?: string;
  deliverable?: string;
};

type Roster = {
  employees: Employee[];
  allowHiring: boolean;
  limit: number;
};

import { maxTeam, validField } from "../../src/team/specialties.ts";
const seatLimit = 4;

// The local lab exposes owner operations and a simulated manager operation.
// Role, actor, and limits are never taken from caller-supplied metadata.
export class Staff {
  constructor(
    private readonly db: DatabaseSync,
    private readonly settings = new RunSettings(db),
  ) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS staff_rosters (office TEXT PRIMARY KEY, body TEXT NOT NULL)",
    );
    const insert = db.prepare(
      "INSERT OR IGNORE INTO staff_rosters VALUES (?, ?)",
    );
    for (const [office, profile] of Object.entries(offices)) {
      if (!db.prepare("SELECT 1 FROM offices WHERE id=?").get(office)) continue;
      const roster: Roster = {
        allowHiring: false,
        limit: seatLimit,
        employees: [
          {
            id: office + "-manager",
            name: "Office manager",
            role: "Manager",
            active: true,
          },
          {
            id: office + "-researcher",
            name: profile.employee,
            role: "Researcher",
            active: true,
          },
        ],
      };
      insert.run(office, JSON.stringify(roster));
    }
  }

  get(id: string): Roster {
    const row = this.db
      .prepare("SELECT body FROM staff_rosters WHERE office = ?")
      .get(id);
    if (!row) throw new Error("Unknown company");
    return JSON.parse(row.body as string);
  }

  // Retired employees keep their place in the append-only hiring record.
  visibleRoster(id: string) {
    return this.get(id).employees.flatMap((p, slot) =>
      p.active ? [{ ...p, portrait: slot % 12 }] : [],
    );
  }

  authorized(id: string, employee: string): boolean {
    if (!this.db.prepare("SELECT 1 FROM staff_rosters WHERE office=?").get(id))
      return false;
    return this.get(id).employees.some(
      (record) =>
        record.id === employee && record.active && record.role === "Researcher",
    );
  }

  managerHire(id: string, input: unknown) {
    if (
      !input ||
      typeof input !== "object" ||
      !("kind" in input) ||
      input.kind !== "hire"
    )
      throw Error("Manager may only request a bounded hire");
    return this.apply(id, input, "Manager");
  }
  apply(
    id: string,
    input: unknown,
    actor: "Owner" | "Manager" = "Owner",
  ): Roster {
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Error("Missing staffing action");
    const action = input as Record<string, unknown>;

    if (actor === "Manager" && action.kind !== "hire")
      throw Error("Owner required");
    const nested = this.db.isTransaction;
    this.db.exec(nested ? "SAVEPOINT staff_action" : "BEGIN IMMEDIATE");
    try {
      const roster = this.get(id);
      switch (action.kind) {
        case "policy": {
          if (typeof action.allowHiring !== "boolean")
            throw new Error("Choose whether to allow manager hiring");
          roster.allowHiring = action.allowHiring;
          break;
        }
        case "ownerHire":
        case "hire": {
          const owner = action.kind === "ownerHire";
          if (
            (!owner && !roster.allowHiring) ||
            !roster.employees.some(
              (employee) => employee.role === "Manager" && employee.active,
            )
          )
            throw new Error("Manager hiring is disabled");
          if (action.role !== "Researcher" && action.role !== "Reviewer")
            throw new Error("Choose a permitted role");
          const name =
            typeof action.name === "string" ? action.name.trim() : "";
          if (!name || name.length > 80 || /[\p{C}]/u.test(name))
            throw new Error("Enter an employee name of up to 80 characters");
          const active = roster.employees.filter((employee) => employee.active);
          if (
            active.some(
              (employee) => employee.name.toLowerCase() === name.toLowerCase(),
            )
          )
            throw new Error("An active employee already has that name");
          const specialty =
            action.specialty ??
            (action.role === "Reviewer" ? "Review" : "Research");
          if (typeof specialty !== "string" || !validField(specialty))
            throw Error("Choose a specialty of 2–42 characters");
          const occupied = active.length + temporaryCount(this.db, id);
          if (occupied >= (owner ? maxTeam : roster.limit))
            throw new Error("The company has reached its active seat limit");
          if (owner) roster.limit = Math.max(roster.limit, occupied + 1);
          const employeeId = id + "-" + randomUUID();
          if (owner && action.settings !== undefined)
            this.settings.set(id, employeeId, action.settings);
          roster.employees.push({
            specialty: specialty.trim(),
            id: employeeId,
            name,
            role: action.role,
            active: true,
          });
          break;
        }
        case "retire": {
          const employee = roster.employees.find(
            (record) => record.id === action.employee,
          );
          if (!employee || employee.role === "Manager")
            throw new Error("Choose a researcher or reviewer in this company");
          employee.active = false;
          if (
            this.db
              .prepare(
                "SELECT 1 FROM sqlite_master WHERE name='reporting' AND type='table'",
              )
              .get()
          ) {
            this.db
              .prepare("DELETE FROM reporting WHERE office=? AND id=?")
              .run(id, employee.id);
            this.db
              .prepare("UPDATE reporting SET lead=? WHERE office=? AND lead=?")
              .run(
                roster.employees.find((e) => e.active && e.role === "Manager")!
                  .id,
                id,
                employee.id,
              );
          }
          if (
            this.db
              .prepare(
                "SELECT 1 FROM sqlite_master WHERE name='department_keys'",
              )
              .get()
          )
            this.db
              .prepare(
                "DELETE FROM department_keys WHERE office=? AND name NOT IN (SELECT department FROM reporting WHERE office=?)",
              )
              .run(id, id);
          break;
        }
        default:
          throw new Error("Unknown staffing action");
      }
      this.db
        .prepare("UPDATE staff_rosters SET body = ? WHERE office = ?")
        .run(JSON.stringify(roster), id);
      if (
        this.db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE name='journal' AND type='table'",
          )
          .get()
      )
        this.db
          .prepare(
            "INSERT INTO journal(office,at,actor,action,ref) VALUES(?,?,?,?,NULL)",
          )
          .run(id, Date.now(), actor, "Staff " + String(action.kind));
      this.db.exec(nested ? "RELEASE staff_action" : "COMMIT");
      return roster;
    } catch (error) {
      this.db.exec(
        nested ? "ROLLBACK TO staff_action; RELEASE staff_action" : "ROLLBACK",
      );
      throw error;
    }
  }
}
