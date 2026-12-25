import test from "node:test";
import assert from "node:assert/strict";
import { assignmentCapacity } from "../../../src/projects/assignmentCapacity";
const person = (name: string, role = "Researcher") => ({
  name,
  role,
  id: name,
  availability: { held: false },
});
const seat = (name: string, lead: string) => ({
  name,
  lead,
  specialty: "Design",
  department: "Creative",
});
const seats = [seat("Lead", "Manager"), seat("Writer", "Lead")];
const team = [person("Manager", "Manager"), person("Lead"), person("Writer")];
test("estimates include lead planning, one clarification, every reviewer and a correction", () => {
  assert.deepEqual(assignmentCapacity(seats, team, ""), {
    readers: 0,
    planning: 2,
    reviews: 2,
    firstPass: 5,
    secondPass: 0,
    question: 2,
    correction: 3,
    total: 10,
    cap: 10,
  });
  assert.equal(
    assignmentCapacity(seats, team, "", { planFirst: true })?.total,
    9,
  );
  assert.equal(
    assignmentCapacity(seats, team, "Writer", { readers: 2 })?.total,
    8,
  );
  assert.equal(
    assignmentCapacity(seats, team, "Lead", { followUp: true })?.total,
    10,
  );
  assert.equal(
    assignmentCapacity(seats, team, "Writer", { privateFile: true }),
    undefined,
  );
  assert.equal(
    assignmentCapacity(
      seats,
      team.map((t) => ({ ...t, availability: { held: t.id === "Lead" } })),
      "",
    ),
    undefined,
  );
});
test("estimates keep an over-ceiling forecast visible and reject disconnected teams", () => {
  const chain = Array.from({ length: 7 }, (_, i) =>
    seat("Member" + i, i ? "Member" + (i - 1) : "Manager"),
  );
  const employees = [team[0], ...chain.map((row) => person(row.name))];
  const estimate = assignmentCapacity(chain, employees, "");
  assert.equal(estimate?.total, 25);
  assert.equal(estimate?.cap, 20);
  assert.equal(assignmentCapacity(chain.slice(1), employees, ""), undefined);
});
