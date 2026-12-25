import test from "node:test";
import assert from "node:assert/strict";
import { isDepartmentManager, roleDisplayTitle } from "../../../src/team/roleLabels.ts";

test("roleDisplayTitle shows CEO for top manager, Department Manager for leads/supervisors, and specialty for specialists", () => {
  const ceo = { id: "org-manager", name: "Astrid", role: "Manager" };
  const lead = {
    id: "org-maya",
    name: "Maya Chen",
    role: "Researcher",
    specialty: "Software delivery",
  };
  const engineer = {
    id: "org-owen",
    name: "Owen Patel",
    role: "Researcher",
    specialty: "Full-stack web engineering",
  };
  const qaLead = {
    id: "org-imani",
    name: "Imani Foster",
    role: "Researcher",
    specialty: "Independent quality assurance",
  };

  const seats = [
    { name: "Maya Chen", department: "Software Delivery", lead: "Astrid", specialty: "Software delivery" },
    { name: "Owen Patel", department: "Software Delivery", lead: "Maya Chen", specialty: "Full-stack web engineering" },
    { name: "Imani Foster", department: "Quality Assurance", lead: "Astrid", specialty: "Independent quality assurance" },
  ];
  const departmentLeads = {
    "Software Delivery": { person: "org-maya", revision: 1 },
    "Quality Assurance": { person: "org-imani", revision: 1 },
  };

  assert.equal(roleDisplayTitle(ceo, { seats, departmentLeads }), "CEO");
  assert.equal(isDepartmentManager(ceo, { seats, departmentLeads }), false);

  assert.equal(isDepartmentManager(lead, { seats }), true);
  assert.equal(roleDisplayTitle(lead, { seats }), "Software Delivery Manager");

  assert.equal(isDepartmentManager(qaLead, { seats, departmentLeads }), true);
  assert.equal(
    roleDisplayTitle(qaLead, { seats, departmentLeads, includeSpecialty: true }),
    "Quality Assurance Manager · Independent quality assurance",
  );

  assert.equal(isDepartmentManager(engineer, { seats, departmentLeads }), false);
  assert.equal(
    roleDisplayTitle(engineer, { seats, departmentLeads }),
    "Full-stack web engineering",
  );
});
