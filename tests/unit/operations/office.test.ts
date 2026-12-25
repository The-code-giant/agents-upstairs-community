import { test } from "node:test";
import assert from "node:assert/strict";
import {
  route,
  station,
  type Room,
  home,
  layout,
  rooms,
  destination,
} from "../../../sdk/office.ts";
import { presence, type View } from "../../../src/office/presence.ts";
test("the ten spaces have separate actions and valid anchors", () => {
  assert.equal(new Set(rooms.map((r) => r[5])).size, 10);
  assert.equal(home.length, 12);
  for (const r of layout.rooms)
    assert([...r.label, ...r.feet].every((n) => n > 0 && n < 100));
  assert.equal(destination("Configure plugin"), 9);
  assert.equal(destination("Test prototype"), 8);
});
test("all 90 journeys stay on open parquet, including the turns", () => {
  for (let i = 0; i < 10; i++)
    for (let j = 0; j < 10; j++) {
      const a = station(i as Room, 0, 1),
        b = station(j as Room, 0, 1);
      const path = route(a, b);
      assert.deepEqual(path.at(-1), b);
      for (const [n, p] of path.entries()) {
        const q = path[n + 1] ?? p;
        for (let r = 0; r <= 100; r++) {
          const x = p.x + ((q.x - p.x) * r) / 100,
            y = p.y + ((q.y - p.y) * r) / 100;
          assert(
            (y >= 31 && y <= 36.4) ||
              (y >= 65.5 && y <= 72.4) ||
              (y < 66 &&
                (Math.abs(x - 22.8) < 1.8 || Math.abs(x - 77.8) < 1.8)) ||
              (y > 72 && (Math.abs(x - 32.4) < 1.7 || Math.abs(x - 68) < 1.7)),
            [i, j, x, y].join(","),
          );
        }
      }
    }
});
test("an employee tracks active work, review, capacity and pause", () => {
  const v = {
    roster: [{ id: "worker", role: "Researcher" }],
    activities: [
      { employee: "worker", state: "Running", goal: "Research papers" },
    ],
    missions: [],
    paused: false,
  } as unknown as View;
  const current = () => presence(v, "worker", 0);
  assert.equal(current().room, 2);
  v.activities[0].state = "Awaiting review";
  assert.equal(current().room, 1);
  v.activities[0].state = "Accepted";
  assert.equal(current().status, "Available");
  v.missions.push({
    state: "Budget paused",
    grant: { employees: ["worker"] },
    artifacts: [],
  } as unknown as View["missions"][number]);
  assert.equal(current().room, 6);
  v.paused = true;
  assert.equal(current().status, "Office paused");
});

test("older Stopped · error activity does not override a newer completed run on Headquarters", () => {
  const v = {
    roster: [{ id: "leo", role: "Researcher" }],
    activities: [
      { employee: "leo", state: "Answered", goal: "Latest recurring prospect run" },
      { employee: "leo", state: "Stopped · error", goal: "Earlier auto-recovered retry" },
    ],
    missions: [],
    projects: [],
    reviews: {},
    paused: false,
  } as unknown as View;
  assert.equal(presence(v, "leo", 0).status, "Available");

  // When the latest activity itself stopped with an error, Headquarters still flags it.
  v.activities.unshift({
    employee: "leo",
    state: "Stopped · error",
    goal: "Current failed run",
  } as View["activities"][number]);
  assert.equal(presence(v, "leo", 0).status, "Stopped · error");
  assert.equal(presence(v, "leo", 0).room, 6);
});
